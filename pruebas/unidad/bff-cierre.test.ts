// SPDX-License-Identifier: GPL-3.0-or-later
// Parar el servidor (crearServidor().cerrar, lo que hace src/servicio/bff/principal.ts con SIGTERM):
// con un WebSocket del editor abierto, servidor.close() solo no acaba nunca (Node cuenta el socket
// subido como conexión del servidor). cerrar() deja de aceptar, manda el cierre 1001 al navegador y el
// servidor acaba. También con una subida a /ws esperando al demonio (el navegador, 503) y con una
// petición a medias en una conexión keep-alive (acaba, con «Connection: close»: no se espera a que la
// conexión caduque). Contra un proveedor OIDC de mentira y un demonio de prueba con /ws/ticket, /ws y
// páginas que se pueden retener.
import { randomBytes } from "node:crypto";
import { Agent, createServer, request, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { afterEach, beforeEach, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { crearServidor } from "../../src/servicio/bff/servidor.ts";
import { COOKIE_ENTRADA, COOKIE_SESION } from "../../src/servicio/sesion/rutas.ts";
import { CONFIG, Proveedor } from "../comun/proveedor-oidc.ts";

const SECRETO = "un-secreto-de-prueba-bastante-largo";
const ORIGEN = "https://servidor.example";

let demonio: Server;
let wss: WebSocketServer;
let servidor: Server;
let cerrar: () => void;
let p: Proveedor;
let puerto = 0;
let cerrado: Promise<void>;
/** Si está, el demonio no contesta a una subida a /ws: la guarda y avisa. */
let retenerSubida: (() => void) | null = null;
const subidasRetenidas: Duplex[] = [];
/** Si está, el demonio avisa al llegarle una página y no contesta hasta `soltar`. */
let retenerPagina: { llegada: () => void; soltar: Promise<void> } | null = null;
/** Las líneas del registro de actividad del servidor. */
let lineasRegistro: Record<string, unknown>[] = [];

beforeEach(async () => {
  lineasRegistro = [];
  p = new Proveedor();
  p.secreto = SECRETO;
  p.vuelta = `${ORIGEN}/_/vuelta`;
  const tickets = new Set<string>();
  demonio = createServer((req, res) => {
    if (req.method === "POST" && req.url === "/ws/ticket") {
      const t = randomBytes(32).toString("base64url");
      tickets.add(t);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ticket: t, expires_in: 30 }));
      return;
    }
    const r = retenerPagina;
    if (r === null) {
      res.writeHead(404).end();
      return;
    }
    r.llegada();
    void r.soltar.then(() => {
      res.writeHead(404).end();
    });
  });
  wss = new WebSocketServer({
    noServer: true,
    handleProtocols: (ps) => (ps.has("mae.v1") ? "mae.v1" : false),
  });
  demonio.on("upgrade", (req: IncomingMessage, socket: Duplex, cabeza: Buffer) => {
    const t = (req.headers["sec-websocket-protocol"] ?? "")
      .split(",")
      .map((x) => x.trim())
      .find((x) => x.startsWith("mae.ticket."))
      ?.slice("mae.ticket.".length);
    if (t === undefined || !tickets.delete(t)) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    if (retenerSubida !== null) {
      subidasRetenidas.push(socket);
      retenerSubida();
      return;
    }
    wss.handleUpgrade(req, socket, cabeza, () => undefined);
  });
  await new Promise<void>((ok) => demonio.listen(0, "127.0.0.1", ok));
  const pd = (demonio.address() as AddressInfo).port;
  const s = crearServidor({
    demonio: new URL(`http://127.0.0.1:${String(pd)}`),
    origen: ORIGEN,
    sesiones: {
      oidc: { ...CONFIG, vuelta: `${ORIGEN}/_/vuelta`, secreto: SECRETO },
      dependencias: { pedir: p.pedir, ahora: () => p.ahora },
    },
    editor: { origenes: [ORIGEN] },
    registro: {
      version: "v",
      proxies: 0,
      escribir: (l: string) => {
        lineasRegistro.push(JSON.parse(l) as Record<string, unknown>);
        return true;
      },
    },
  });
  servidor = s.servidor;
  cerrar = s.cerrar;
  cerrado = new Promise((ok) => {
    servidor.once("close", () => {
      ok();
    });
  });
  await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
  puerto = (servidor.address() as AddressInfo).port;
});
afterEach(async () => {
  retenerSubida = null;
  retenerPagina = null;
  for (const s of subidasRetenidas.splice(0)) s.destroy();
  for (const c of wss.clients) c.terminate();
  wss.close();
  if (servidor.listening) servidor.close();
  servidor.closeAllConnections();
  await new Promise((ok) => demonio.close(ok));
});

function pedir(
  ruta: string,
  o: { metodo?: string; headers?: Record<string, string>; agente?: Agent } = {},
): Promise<{ estado: number; headers: IncomingMessage["headers"]; cuerpo: string }> {
  return new Promise((ok, mal) => {
    const q = request(
      // Cada petición, su conexión (sin el agente de Node, que guardaría una abierta), salvo otro agente.
      {
        host: "127.0.0.1",
        port: puerto,
        path: ruta,
        method: o.metodo ?? "GET",
        headers: o.headers,
        agent: o.agente ?? false,
      },
      (res) => {
        const partes: Buffer[] = [];
        res.on("data", (b: Buffer) => partes.push(b));
        res.on("end", () => {
          ok({
            estado: res.statusCode ?? 0,
            headers: res.headers,
            cuerpo: Buffer.concat(partes).toString(),
          });
        });
      },
    );
    q.on("error", mal);
    q.end();
  });
}

const valorDe = (lineas: string[] | undefined, nombre: string) =>
  (lineas ?? []).find((l) => l.startsWith(`${nombre}=`))?.split(";")[0] ?? "";

/** Un ticket de /ws para la sesión. */
async function ticketDe(sesion: string): Promise<string> {
  const t = await pedir("/_/ws/ticket", {
    metodo: "POST",
    headers: { Origin: ORIGEN, "X-Mae-Web": "1", Cookie: sesion, "Content-Length": "0" },
  });
  expect(t.estado).toBe(200);
  return (JSON.parse(t.cuerpo) as { ticket: string }).ticket;
}

/** Entra de punta a punta; devuelve la cookie de sesión («nombre=valor»). */
async function entrar(): Promise<string> {
  const e = await pedir("/_/entrar");
  const { code, state } = p.autorizar(e.headers.location ?? "");
  const v = await pedir(`/_/vuelta?code=${code}&state=${state}`, {
    headers: { Cookie: valorDe(e.headers["set-cookie"], COOKIE_ENTRADA) },
  });
  expect(v.estado).toBe(200);
  return valorDe(v.headers["set-cookie"], COOKIE_SESION);
}

it("cerrar(): deja de aceptar, cierra el WebSocket del editor con 1001 y el servidor acaba", async () => {
  const sesion = await entrar();
  const t = await pedir("/_/ws/ticket", {
    metodo: "POST",
    headers: { Origin: ORIGEN, "X-Mae-Web": "1", Cookie: sesion, "Content-Length": "0" },
  });
  expect(t.estado).toBe(200);
  const ticket = (JSON.parse(t.cuerpo) as { ticket: string }).ticket;
  const ws = new WebSocket(
    `ws://127.0.0.1:${String(puerto)}/ws`,
    ["mae.v1", `mae.ticket.${ticket}`],
    {
      headers: { Origin: ORIGEN, Cookie: sesion },
    },
  );
  await new Promise<void>((ok, mal) => {
    ws.once("open", () => {
      ok();
    });
    ws.once("error", mal);
  });
  const codigo = new Promise<number>((ok) => {
    ws.once("close", (c) => {
      ok(c);
    });
  });

  cerrar();
  // Ya no acepta: una conexión nueva se rechaza.
  await expect(pedir("/_/")).rejects.toMatchObject({ code: "ECONNREFUSED" });
  // El navegador recibe el cierre de «se va» (1001), y el servidor acaba.
  expect(await codigo).toBe(1001);
  await cerrado;
  expect(servidor.listening).toBe(false);
});

it("cerrar() con una subida a /ws esperando al demonio: el navegador, 503; el servidor acaba", async () => {
  const sesion = await entrar();
  const ticket = await ticketDe(sesion);
  const llegada = new Promise<void>((ok) => {
    retenerSubida = ok;
  });
  const ws = new WebSocket(
    `ws://127.0.0.1:${String(puerto)}/ws`,
    ["mae.v1", `mae.ticket.${ticket}`],
    { headers: { Origin: ORIGEN, Cookie: sesion } },
  );
  const estado = new Promise<number>((ok) => {
    ws.once("unexpected-response", (_q, r) => {
      ok(r.statusCode ?? 0);
    });
    ws.once("open", () => {
      ok(101);
    });
    ws.once("error", () => {
      ok(-1);
    });
  });
  await llegada;
  cerrar();
  expect(await estado).toBe(503);
  await cerrado;
});

it("cerrar() con una petición a medias en una conexión keep-alive: acaba, con Connection: close", async () => {
  const sesion = await entrar();
  const agente = new Agent({ keepAlive: true });
  let soltar: () => void = () => undefined;
  const llegada = new Promise<void>((ok) => {
    retenerPagina = {
      llegada: ok,
      soltar: new Promise<void>((s) => {
        soltar = s;
      }),
    };
  });
  try {
    const respuesta = pedir("/kb/demo/una-pagina", { headers: { Cookie: sesion }, agente });
    await llegada;
    cerrar();
    soltar();
    const r = await respuesta;
    // La respuesta llega (la del demonio de prueba, un 404 sin las cabeceras de una página: un 502).
    expect(r.estado).toBe(502);
    // Sin esto, la conexión seguiría abierta hasta su plazo de keep-alive, y el servidor con ella.
    expect(r.headers.connection).toBe("close");
    await cerrado;
  } finally {
    agente.destroy();
  }
});

// Un acto que se pasó al demonio y no acabó cuando la parada corta las conexiones: su línea se escribe
// al cerrarse el servidor, antes de salir, como pasado y sin saber qué hizo. Un acto
// en el demonio sin su línea no puede quedar.
it("cerrar() con un acto pasado al demonio que no acaba: su línea, antes de salir", async () => {
  const sesion = await entrar();
  let soltar: () => void = () => undefined;
  const llegada = new Promise<void>((ok) => {
    retenerPagina = {
      llegada: ok,
      soltar: new Promise<void>((s) => {
        soltar = s;
      }),
    };
  });
  const cuerpo = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "kb/review.approve",
    params: { kb_id: "demo", revision_id: "rv-1" },
  });
  const q = request({
    host: "127.0.0.1",
    port: puerto,
    path: "/_/kb/review",
    method: "POST",
    agent: false,
    headers: {
      Origin: ORIGEN,
      "X-Mae-Web": "1",
      "Content-Type": "application/json",
      "Content-Length": String(Buffer.byteLength(cuerpo)),
      Cookie: sesion,
    },
  });
  q.on("error", () => undefined);
  q.end(cuerpo);
  try {
    await llegada;
    cerrar();
    // El fin de la gracia de la parada: se cortan las conexiones con el navegador.
    servidor.closeAllConnections();
    await cerrado;
    const actos = lineasRegistro.filter((l) => l["evento"] === "acto");
    expect(actos.map((l) => [l["acto"], l["resultado"], l["estado"], l["demonio"]])).toEqual([
      ["approve", "error", null, "sin_respuesta"],
    ]);
  } finally {
    soltar();
  }
});

it("cerrar() dos veces: la segunda no hace nada", async () => {
  cerrar();
  cerrar();
  await cerrado;
  expect(servidor.listening).toBe(false);
});
