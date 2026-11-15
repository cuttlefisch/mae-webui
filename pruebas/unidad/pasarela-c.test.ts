// SPDX-License-Identifier: GPL-3.0-or-later
// La pasarela de C del servidor de Vite (desarrollo/pasarela-c.ts), contra un demonio de mentira por
// HTTPS con su certificado: lo que pasa al demonio (y lo que no), el certificado fijado, el token de
// desarrollo y quién lo puede pedir, y los cortes de las pruebas. Contra el demonio de verdad:
// pruebas/entorno/cliente-c.test.ts.
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as pedirHttp } from "node:http";
import { createServer, type Server } from "node:https";
import type { IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { IncomingMessage as PeticionHttp, type ServerResponse } from "node:http";
import { Socket } from "node:net";
import { PassThrough } from "node:stream";
import {
  arrancarPasarela,
  crearPasarela,
  deBucleLocal,
  etiquetaDe,
  RUTA_TICKET,
  RUTA_TOKEN,
  RUTA_WS,
} from "../../desarrollo/pasarela-c.ts";
import { crearCertificadoTls } from "../../desarrollo/tls-ws.ts";
import type { Editor } from "../../desarrollo/entorno.ts";
import { tokenDePrueba } from "../comun/token-de-prueba.ts";

const TOKEN = tokenDePrueba("x", "firma");
const TLS = crearCertificadoTls();
const OTRO_TLS = crearCertificadoTls();
const RAIZ_TMP = join(process.cwd(), ".cache", "tmp");

/** Lo que vio el demonio de mentira. */
interface Visto {
  metodo: string | undefined;
  ruta: string | undefined;
  cabeceras: IncomingMessage["headers"];
}

let demonio: Server;
let puertoDemonio = 0;
const vistos: Visto[] = [];
const wss = new WebSocketServer({ noServer: true, handleProtocols: () => "mae.v1" });

beforeAll(async () => {
  demonio = createServer({ key: TLS.clave, cert: TLS.certificado }, (req, res) => {
    vistos.push({ metodo: req.method, ruta: req.url, cabeceras: req.headers });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { "Content-Type": "application/json", "WWW-Authenticate": "Bearer" });
      res.end(JSON.stringify({ error: "invalid_token" }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": "x=1" });
    res.end(JSON.stringify({ ticket: "T".repeat(43), expires_in: 30 }));
  });
  demonio.on("upgrade", (req: IncomingMessage, socket: Duplex, cabeza: Buffer) => {
    vistos.push({ metodo: req.method, ruta: req.url, cabeceras: req.headers });
    if (req.headers.origin !== "http://127.0.0.1:5179") {
      const cuerpo = JSON.stringify({ error: "forbidden", kind: "origin_not_allowed" });
      socket.end(
        `HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nContent-Length: ${String(cuerpo.length)}\r\n\r\n${cuerpo}`,
      );
      return;
    }
    wss.handleUpgrade(req, socket, cabeza, (ws) => {
      ws.send(JSON.stringify({ jsonrpc: "2.0", method: "session/hello" }));
      ws.on("message", (m: Buffer) => {
        ws.send(`eco ${m.toString("utf8")}`);
      });
    });
  });
  demonio.listen(0, "127.0.0.1");
  await once(demonio, "listening");
  puertoDemonio = (demonio.address() as AddressInfo).port;
});

afterAll(() => {
  demonio.closeAllConnections();
  demonio.close();
});

const cerrar: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const f of cerrar.splice(0)) await f();
  vistos.length = 0;
  vi.restoreAllMocks();
});

async function pasarela(
  extra: {
    ca?: string;
    token?: (e: Editor) => Promise<string>;
    dirControl?: string;
    plazoMs?: number;
  } = {},
) {
  const p = await arrancarPasarela({
    destino: () => ({ puerto: puertoDemonio, ca: extra.ca ?? TLS.certificado }),
    token: extra.token ?? (() => Promise.resolve(TOKEN)),
    ...(extra.dirControl === undefined ? {} : { dirControl: extra.dirControl }),
    ...(extra.plazoMs === undefined ? {} : { plazoMs: extra.plazoMs }),
  });
  cerrar.push(() => p.cerrar());
  return p;
}

interface Respuesta {
  estado: number;
  cabeceras: IncomingMessage["headers"];
  cuerpo: string;
}

function pedir(
  puerto: number,
  metodo: string,
  ruta: string,
  cabeceras: Record<string, string>,
): Promise<Respuesta> {
  return new Promise((bien, mal) => {
    const r = pedirHttp(
      {
        host: "127.0.0.1",
        port: puerto,
        method: metodo,
        path: ruta,
        headers: cabeceras,
        agent: false,
      },
      (res) => {
        const trozos: Buffer[] = [];
        res.on("data", (t: Buffer) => trozos.push(t));
        res.on("end", () => {
          bien({
            estado: res.statusCode ?? 0,
            cabeceras: res.headers,
            cuerpo: Buffer.concat(trozos).toString("utf8"),
          });
        });
      },
    );
    r.on("error", mal);
    r.end();
  });
}

type Apertura = { ws: WebSocket } | { estado: number; cuerpo: string };

function abrir(puerto: number, ruta: string, cabeceras: Record<string, string>): Promise<Apertura> {
  const { Origin: origen, ...otras } = cabeceras;
  return new Promise((bien, mal) => {
    const ws = new WebSocket(
      `ws://127.0.0.1:${String(puerto)}${ruta}`,
      ["mae.v1", "mae.ticket.T"],
      {
        ...(origen === undefined ? {} : { origin: origen }),
        headers: otras,
      },
    );
    ws.once("open", () => {
      bien({ ws });
    });
    ws.on("unexpected-response", (_req, r) => {
      const trozos: Buffer[] = [];
      r.on("data", (t: Buffer) => trozos.push(t));
      r.on("end", () => {
        bien({ estado: r.statusCode ?? 0, cuerpo: Buffer.concat(trozos).toString("utf8") });
      });
    });
    ws.on("error", (e) => {
      mal(e);
    });
  });
}

const ORIGEN = "http://127.0.0.1:5179";

describe("la pasarela de C del servidor de Vite", () => {
  it("POST /mae/ws/ticket llega al demonio como POST /ws/ticket, sin consulta, con Origin y Authorization tal cual, y sin las cookies de la página", async () => {
    const p = await pasarela();
    const r = await pedir(p.puerto, "POST", "/mae/ws/ticket?editor=editor-a&kb=k1", {
      Host: `127.0.0.1:${String(p.puerto)}`,
      Origin: "http://otro.example",
      Authorization: `Bearer ${TOKEN}`,
      Cookie: "sesion=de-otra-app",
    });
    expect(r.estado).toBe(200);
    expect(JSON.parse(r.cuerpo)).toEqual({ ticket: "T".repeat(43), expires_in: 30 });
    expect(r.cabeceras["set-cookie"]).toBeUndefined();
    expect(vistos).toHaveLength(1);
    const v = vistos[0] as Visto;
    expect(v.metodo).toBe("POST");
    expect(v.ruta).toBe("/ws/ticket");
    expect(v.cabeceras.origin).toBe("http://otro.example");
    expect(v.cabeceras.authorization).toBe(`Bearer ${TOKEN}`);
    expect(v.cabeceras.cookie).toBeUndefined();
    expect(v.cabeceras.host).toBe(`127.0.0.1:${String(puertoDemonio)}`);
  });

  it("una negativa del demonio llega tal cual (estado, WWW-Authenticate y cuerpo)", async () => {
    const p = await pasarela();
    const r = await pedir(p.puerto, "POST", "/mae/ws/ticket", {
      Host: `localhost:${String(p.puerto)}`,
      Origin: ORIGEN,
      Authorization: "Bearer otro",
    });
    expect(r.estado).toBe(401);
    expect(r.cabeceras["www-authenticate"]).toBe("Bearer");
    expect(JSON.parse(r.cuerpo)).toEqual({ error: "invalid_token" });
  });

  it("/mae/ws/ticket: sin Origin, con otro Host o con otro método no llega al demonio", async () => {
    const p = await pasarela();
    const host = `127.0.0.1:${String(p.puerto)}`;
    const casos: [string, Record<string, string>, number][] = [
      ["POST", { Host: host, Authorization: `Bearer ${TOKEN}` }, 403],
      ["POST", { Host: `malo.example:${String(p.puerto)}`, Origin: ORIGEN }, 403],
      ["POST", { Host: "127.0.0.1:1", Origin: ORIGEN }, 403],
      ["GET", { Host: host, Origin: ORIGEN }, 405],
    ];
    for (const [metodo, cabeceras, estado] of casos) {
      expect((await pedir(p.puerto, metodo, "/mae/ws/ticket", cabeceras)).estado).toBe(estado);
    }
    expect(vistos).toEqual([]);
  });

  it("la subida a /mae/ws llega como /ws, sin consulta, con Origin y los subprotocolos tal cual; el WebSocket pasa en los dos sentidos", async () => {
    const p = await pasarela();
    const a = await abrir(p.puerto, "/mae/ws?editor=editor-a&kb=k1", {
      Origin: ORIGEN,
      Host: `127.0.0.1:${String(p.puerto)}`,
      Cookie: "sesion=de-otra-app",
    });
    if (!("ws" in a)) throw new Error(`no se abrió: ${String(a.estado)}`);
    cerrar.push(() => {
      a.ws.terminate();
    });
    expect(a.ws.protocol).toBe("mae.v1");
    const v = vistos[0] as Visto;
    expect(v.ruta).toBe("/ws");
    expect(v.cabeceras.origin).toBe(ORIGEN);
    // Tal cual los manda el cliente (`ws` los junta sin espacio).
    expect(v.cabeceras["sec-websocket-protocol"]).toBe("mae.v1,mae.ticket.T");
    expect(v.cabeceras.cookie).toBeUndefined();
    const llegan: string[] = [];
    a.ws.on("message", (m: Buffer) => llegan.push(m.toString("utf8")));
    a.ws.send("hola");
    await vi.waitFor(() => {
      // «hola» llega al demonio y su eco vuelve (el saludo del demonio puede llegar antes del oyente).
      expect(llegan).toContain("eco hola");
    });
  });

  it("un WebSocket quieto no se corta con el plazo de la subida", async () => {
    const p = await pasarela({ plazoMs: 100 });
    const a = await abrir(p.puerto, "/mae/ws", { Origin: ORIGEN });
    if (!("ws" in a)) throw new Error("no se abrió");
    cerrar.push(() => {
      a.ws.terminate();
    });
    await new Promise((r) => setTimeout(r, 400));
    expect(a.ws.readyState).toBe(WebSocket.OPEN);
    const llegan: string[] = [];
    a.ws.on("message", (m: Buffer) => llegan.push(m.toString("utf8")));
    a.ws.send("sigue");
    await vi.waitFor(() => {
      expect(llegan).toContain("eco sigue");
    });
  });

  it("un origen que el demonio no admite: su negativa llega a quien abre (la pasarela no la cambia)", async () => {
    const p = await pasarela();
    const a = await abrir(p.puerto, "/mae/ws", { Origin: "http://otro.example" });
    expect(a).toEqual({ estado: 403, cuerpo: '{"error":"forbidden","kind":"origin_not_allowed"}' });
    expect((vistos[0] as Visto).cabeceras.origin).toBe("http://otro.example");
  });

  it("la subida sin Origin o con otro Host no llega al demonio", async () => {
    const p = await pasarela();
    expect(await abrir(p.puerto, "/mae/ws", {})).toMatchObject({ estado: 403 });
    expect(
      await abrir(p.puerto, "/mae/ws", {
        Origin: ORIGEN,
        Host: `malo.example:${String(p.puerto)}`,
      }),
    ).toMatchObject({ estado: 403 });
    expect(vistos).toEqual([]);
  });

  it("solo con el certificado fijado: un demonio con otro no recibe nada (ni la petición ni el token)", async () => {
    const p = await pasarela({ ca: OTRO_TLS.certificado });
    const r = await pedir(p.puerto, "POST", "/mae/ws/ticket", {
      Host: `127.0.0.1:${String(p.puerto)}`,
      Origin: ORIGEN,
      Authorization: `Bearer ${TOKEN}`,
    });
    expect(r.estado).toBe(502);
    expect(r.cuerpo).toMatch(/DEPTH_ZERO_SELF_SIGNED_CERT/);
    expect(await abrir(p.puerto, "/mae/ws", { Origin: ORIGEN })).toMatchObject({ estado: 502 });
    expect(vistos).toEqual([]);
  });

  it("el certificado fijado no se apaga desde el entorno: con NODE_TLS_REJECT_UNAUTHORIZED=0, un demonio con otro tampoco recibe nada", async () => {
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
    try {
      const p = await pasarela({ ca: OTRO_TLS.certificado });
      const r = await pedir(p.puerto, "POST", "/mae/ws/ticket", {
        Host: `127.0.0.1:${String(p.puerto)}`,
        Origin: ORIGEN,
        Authorization: `Bearer ${TOKEN}`,
      });
      expect(r.estado).toBe(502);
      expect(await abrir(p.puerto, "/mae/ws", { Origin: ORIGEN })).toMatchObject({ estado: 502 });
      expect(vistos).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("el token de desarrollo: solo por POST, a una página de este servidor (Origin y Host), para un editor del entorno; sin guardarlo en un registro", async () => {
    const consola = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "info"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "error"),
    ];
    const pedidos: Editor[] = [];
    const p = await pasarela({
      token: (e) => {
        pedidos.push(e);
        return Promise.resolve(TOKEN);
      },
    });
    const propio = `http://127.0.0.1:${String(p.puerto)}`;
    const host = `127.0.0.1:${String(p.puerto)}`;
    const bien = await pedir(p.puerto, "POST", "/__desarrollo/token?editor=editor-b", {
      Host: host,
      Origin: propio,
    });
    expect(bien.estado).toBe(200);
    expect(bien.cuerpo).toBe(TOKEN);
    expect(bien.cabeceras["cache-control"]).toBe("no-store");
    expect(
      (
        await pedir(p.puerto, "POST", "/__desarrollo/token?editor=editor-a", {
          Host: `localhost:${String(p.puerto)}`,
          Origin: `http://localhost:${String(p.puerto)}`,
        })
      ).estado,
    ).toBe(200);
    const casos: [string, string, Record<string, string>, number][] = [
      ["GET", "?editor=editor-a", { Host: host, Origin: propio }, 405],
      ["POST", "?editor=editor-a", { Host: host }, 403],
      ["POST", "?editor=editor-a", { Host: host, Origin: "http://otro.example" }, 403],
      ["POST", "?editor=editor-a", { Host: host, Origin: "http://127.0.0.1:1" }, 403],
      [
        "POST",
        "?editor=editor-a",
        { Host: `malo.example:${String(p.puerto)}`, Origin: propio },
        403,
      ],
      ["POST", "?editor=lector", { Host: host, Origin: propio }, 404],
      ["POST", "?editor=nadie", { Host: host, Origin: propio }, 404],
      ["POST", "", { Host: host, Origin: propio }, 404],
    ];
    for (const [metodo, consulta, cabeceras, estado] of casos) {
      const r = await pedir(p.puerto, metodo, `/__desarrollo/token${consulta}`, cabeceras);
      expect(r.estado, `${metodo} ${consulta} ${JSON.stringify(cabeceras)}`).toBe(estado);
      expect(r.cuerpo).not.toContain(TOKEN);
    }
    expect(pedidos).toEqual(["editor-b", "editor-a"]);
    for (const espia of consola) {
      for (const llamada of espia.mock.calls) expect(JSON.stringify(llamada)).not.toContain(TOKEN);
    }
  });

  it("si no hay token, 503 sin más detalle a la página", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const p = await pasarela({ token: () => Promise.reject(new Error("token mint falló: x")) });
    const r = await pedir(p.puerto, "POST", "/__desarrollo/token?editor=editor-a", {
      Host: `127.0.0.1:${String(p.puerto)}`,
      Origin: `http://127.0.0.1:${String(p.puerto)}`,
    });
    expect(r.estado).toBe(503);
    expect(r.cuerpo).not.toMatch(/mint/);
  });

  it("los cortes de las pruebas: un fichero corta las conexiones de su KB y no deja abrir otras; las de otra KB siguen; y cuenta las sesiones", async () => {
    mkdirSync(RAIZ_TMP, { recursive: true });
    const dir = mkdtempSync(join(RAIZ_TMP, "pasarela-"));
    cerrar.push(() => {
      rmSync(dir, { recursive: true, force: true });
    });
    const p = await pasarela({ dirControl: dir });
    const abrirKb = async (kb: string) => {
      const a = await abrir(p.puerto, `/mae/ws?editor=editor-a&kb=${kb}`, { Origin: ORIGEN });
      if (!("ws" in a)) throw new Error("no se abrió");
      cerrar.push(() => {
        a.ws.terminate();
      });
      return a.ws;
    };
    const uno = await abrirKb("k1");
    const dos = await abrirKb("k2");
    expect(readFileSync(join(dir, "sesiones", "k1@editor-a"), "utf8")).toBe("1");
    mkdirSync(join(dir, "cortes"));
    writeFileSync(join(dir, "cortes", "k1"), "");
    await once(uno, "close");
    expect(dos.readyState).toBe(WebSocket.OPEN);
    expect(
      await abrir(p.puerto, "/mae/ws?editor=editor-a&kb=k1", { Origin: ORIGEN }),
    ).toMatchObject({
      estado: 503,
    });
    const ticket = () =>
      pedir(p.puerto, "POST", "/mae/ws/ticket?editor=editor-a&kb=k1", {
        Host: `127.0.0.1:${String(p.puerto)}`,
        Origin: ORIGEN,
        Authorization: `Bearer ${TOKEN}`,
      });
    expect((await ticket()).estado).toBe(503);
    rmSync(join(dir, "cortes", "k1"));
    expect((await ticket()).estado).toBe(200);
    await abrirKb("k1");
    expect(readFileSync(join(dir, "sesiones", "k1@editor-a"), "utf8")).toBe("2");
    expect(existsSync(join(dir, "sesiones", "k2@editor-a"))).toBe(true);
  });

  it("el bucle local: 127.0.0.1 y ::1 (también como IPv4 en IPv6); nada más", () => {
    for (const d of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) expect(deBucleLocal(d), d).toBe(true);
    for (const d of ["10.0.0.1", "127.0.0.2", "::ffff:10.0.0.1", "", undefined]) {
      expect(deBucleLocal(d), String(d)).toBe(false);
    }
  });

  it("la etiqueta de las pruebas: solo nombres que caben en un fichero, sin subir de directorio", () => {
    const e = (q: string) => etiquetaDe(new URL(`http://x/mae/ws${q}`));
    expect(e("?editor=editor-a&kb=pagina-1.x_y")).toEqual({
      editor: "editor-a",
      kb: "pagina-1.x_y",
    });
    for (const malo of [
      "",
      "?kb=k",
      "?editor=a",
      "?editor=a&kb=..",
      "?editor=a&kb=a/b",
      "?editor=..&kb=k",
      "?editor=a&kb=.oculto",
    ]) {
      expect(e(malo), malo).toBeUndefined();
    }
  });
});

describe("la pasarela, desde otra máquina (Vite con --host)", () => {
  const PUERTO = 5179;
  const HOST = `127.0.0.1:${String(PUERTO)}`;

  /** Una petición como la que llega por la red, con la dirección de quien la manda. */
  function peticion(
    direccion: string,
    metodo: string,
    ruta: string,
    cabeceras: Record<string, string>,
  ) {
    const s = new Socket();
    Object.defineProperty(s, "remoteAddress", { value: direccion });
    const req = new PeticionHttp(s);
    req.method = metodo;
    req.url = ruta;
    req.headers = Object.fromEntries(
      Object.entries(cabeceras).map(([k, v]) => [k.toLowerCase(), v]),
    );
    req.push(null);
    return req;
  }

  /** La respuesta HTTP: el estado, en cuanto se escribe. */
  function respuesta(): { res: ServerResponse; estado: Promise<number> } {
    let escribir: (n: number) => void = () => undefined;
    const estado = new Promise<number>((r) => (escribir = r));
    const res = {
      writeHead(n: number) {
        escribir(n);
        return res;
      },
      end() {
        return res;
      },
      setHeader() {
        return res;
      },
    } as unknown as ServerResponse;
    return { res, estado };
  }

  it("ni el token, ni el ticket, ni la subida: aunque Host y Origin sean los de este servidor, nada llega al demonio", async () => {
    const p = crearPasarela({
      puerto: () => PUERTO,
      destino: () => ({ puerto: puertoDemonio, ca: TLS.certificado }),
      token: () => Promise.resolve(TOKEN),
    });
    cerrar.push(() => {
      p.cerrar();
    });
    const buenas = { Host: HOST, Origin: ORIGEN, Authorization: `Bearer ${TOKEN}` };
    for (const direccion of ["10.0.0.7", "::ffff:192.168.1.20"]) {
      for (const ruta of [`${RUTA_TOKEN}?editor=editor-a`, RUTA_TICKET]) {
        const { res, estado } = respuesta();
        p.http(peticion(direccion, "POST", ruta, buenas), res, () => undefined);
        expect(await estado, `${direccion} ${ruta}`).toBe(403);
      }
      const socket = new PassThrough();
      const trozos: Buffer[] = [];
      socket.on("data", (t: Buffer) => trozos.push(t));
      const fin = once(socket, "finish");
      const req = peticion(direccion, "GET", RUTA_WS, {
        ...buenas,
        Connection: "Upgrade",
        Upgrade: "websocket",
        // El nonce de ejemplo de la RFC 6455.
        "Sec-WebSocket-Key": Buffer.from("the sample nonce").toString("base64"),
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Protocol": "mae.v1",
      });
      expect(p.subida(req, socket, Buffer.alloc(0)), direccion).toBe(true);
      await fin;
      expect(Buffer.concat(trozos).toString("utf8"), direccion).toMatch(/^HTTP\/1\.1 403 /);
    }
    // Y desde el bucle local, con lo mismo, sí: la prueba no pasa por otra razón (el token, que
    // contesta sin pasar por el demonio).
    const { res, estado } = respuesta();
    p.http(
      peticion("127.0.0.1", "POST", `${RUTA_TOKEN}?editor=editor-a`, buenas),
      res,
      () => undefined,
    );
    expect(await estado).toBe(200);
    expect(vistos).toEqual([]);
  });
});
