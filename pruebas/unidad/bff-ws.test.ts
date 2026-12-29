// SPDX-License-Identifier: GPL-3.0-or-later
// El WebSocket del editor a través del servidor (src/servicio/bff/ws.ts; ADR-0005, enmienda del
// 2026-11-21), contra un demonio de prueba que da tickets de
// un solo uso y apunta lo que le llega: el ticket (lo que llega al demonio y lo que vuelve al navegador),
// lo que se rechaza antes de subir sin preguntar al demonio, los bytes que pasan tal cual, el fin de la
// sesión y los topes.
import { randomBytes } from "node:crypto";
import {
  createServer,
  request,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { createServer as createServerTls } from "node:https";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { crearCertificadoTls } from "../../desarrollo/tls-ws.ts";
import { conexionesHasta, subidaMedioAbierta } from "../comun/subida-medio-abierta.ts";
import type { Evento, Registro } from "../../src/servicio/bff/registro.ts";
import type { SesionViva } from "../../src/servicio/sesion/sesiones.ts";
import {
  CIERRE_SESION,
  CIERRE_TOPE,
  crearWs,
  type FuenteDeSesiones,
} from "../../src/servicio/bff/ws.ts";

const ORIGEN = "https://editor.example";

/** El demonio de prueba: /ws/ticket da tickets de un solo uso; /ws solo sube con uno de ellos. */
interface Demonio {
  servidor: Server;
  wss: WebSocketServer;
  url: URL;
  pedidosTicket: IncomingMessage[];
  subidas: IncomingMessage[];
  recibidos: string[];
  sockets: WebSocket[];
  tickets: Set<string>;
  /** Lo que contesta /ws/ticket: por omisión, 200 con un ticket nuevo. */
  contestarTicket: () => { estado: number; cuerpo: string; cortar?: boolean };
  /** Lo que pasa antes de contestar 101 a una subida (por omisión, nada). */
  antesDeSubir: () => void;
}

async function demonioDePrueba(): Promise<Demonio> {
  const d = {
    url: new URL("http://127.0.0.1"),
    pedidosTicket: [],
    subidas: [],
    recibidos: [],
    sockets: [],
    tickets: new Set<string>(),
    antesDeSubir: () => undefined,
    contestarTicket: () => {
      const t = randomBytes(32).toString("base64url");
      d.tickets.add(t);
      return { estado: 200, cuerpo: JSON.stringify({ ticket: t, expires_in: 30, otro: "x" }) };
    },
  } as unknown as Demonio;
  d.servidor = createServer((req, res) => {
    if (req.method === "POST" && req.url === "/ws/ticket") {
      d.pedidosTicket.push(req);
      const c = d.contestarTicket();
      if (c.cortar === true) {
        // Las cabeceras y parte del cuerpo prometido, y corta.
        res.writeHead(c.estado, { "Content-Type": "application/json", "Content-Length": "1000" });
        res.write(c.cuerpo, () => {
          res.socket?.destroy();
        });
        return;
      }
      res.writeHead(c.estado, { "Content-Type": "application/json" }).end(c.cuerpo);
      return;
    }
    res.writeHead(404).end();
  });
  d.wss = new WebSocketServer({
    noServer: true,
    handleProtocols: (p) => (p.has("mae.v1") ? "mae.v1" : false),
  });
  d.servidor.on("upgrade", (req: IncomingMessage, socket: Duplex, cabeza: Buffer) => {
    const t = (req.headers["sec-websocket-protocol"] ?? "")
      .split(",")
      .map((p) => p.trim())
      .find((p) => p.startsWith("mae.ticket."))
      ?.slice("mae.ticket.".length);
    // Un ticket se gasta al usarlo; uno que no está, 401 (como el demonio).
    if (t === undefined || !d.tickets.delete(t)) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    d.antesDeSubir();
    d.wss.handleUpgrade(req, socket, cabeza, (s) => {
      d.subidas.push(req);
      d.sockets.push(s);
      s.on("message", (m) => {
        d.recibidos.push((m as Buffer).toString("utf8"));
        s.send(`eco:${(m as Buffer).toString("utf8")}`);
      });
    });
  });
  await new Promise<void>((ok) => d.servidor.listen(0, "127.0.0.1", ok));
  d.url = new URL(`http://127.0.0.1:${String((d.servidor.address() as AddressInfo).port)}`);
  return d;
}

/** Sesiones de mentira: id → persona y token; terminar(id) avisa como sesiones.ts. */
class SesionesDePrueba implements FuenteDeSesiones {
  readonly vivas = new Map<string, { sub: string; token: string | null }>();
  /** Si va, sesion.token() no contesta hasta que se cumpla lo que devuelve. */
  alPedirToken: (() => Promise<void>) | null = null;
  private readonly oyentes = new Set<(id: string) => void>();
  de(id: string | null): SesionViva | null {
    const v = id === null ? undefined : this.vivas.get(id);
    if (v === undefined) return null;
    return {
      quien: { sub: v.sub } as SesionViva["quien"],
      csrf: "x",
      token: () => (this.alPedirToken?.() ?? Promise.resolve()).then(() => v.token),
    };
  }
  alTerminar(f: (id: string) => void): () => void {
    this.oyentes.add(f);
    return () => {
      this.oyentes.delete(f);
    };
  }
  terminar(id: string): void {
    this.vivas.delete(id);
    for (const f of this.oyentes) f(id);
  }
}

let demonio: Demonio;
let sesiones: SesionesDePrueba;
let bff: Server;
let puertoBff = 0;
let ws: ReturnType<typeof crearWs>;
let opciones: Partial<{
  maxPorPersona: number;
  ticketsPorMinuto: number;
  bytesPorSegundo: number;
  rafagaBytes: number;
  plazoCierreMs: number;
  registro: Registro;
}> = {};

async function montar(): Promise<void> {
  ws = crearWs({
    demonio: demonio.url,
    origenes: [ORIGEN],
    sesiones,
    idDeSesion: (req) => /(?:^|;\s*)s=([^;]+)/.exec(req.headers.cookie ?? "")?.[1] ?? null,
    ...opciones,
  });
  bff = createServer((req, res) => {
    if (!ws.ticket(req, res)) res.writeHead(404).end();
  });
  bff.on("upgrade", (req: IncomingMessage, socket: Duplex, cabeza: Buffer) => {
    ws.subida(req, socket, cabeza);
  });
  await new Promise<void>((ok) => bff.listen(0, "127.0.0.1", ok));
  puertoBff = (bff.address() as AddressInfo).port;
}
async function remontar(o: typeof opciones): Promise<void> {
  ws.cerrarTodo();
  await new Promise<void>((ok) =>
    bff.close(() => {
      ok();
    }),
  );
  opciones = o;
  await montar();
}

beforeEach(async () => {
  demonio = await demonioDePrueba();
  sesiones = new SesionesDePrueba();
  sesiones.vivas.set("s1", { sub: "persona-1", token: "token-1" });
  opciones = {};
  await montar();
});
afterEach(async () => {
  ws.cerrarTodo();
  for (const s of demonio.sockets) s.terminate();
  await new Promise<void>((ok) =>
    bff.close(() => {
      ok();
    }),
  );
  demonio.wss.close();
  await new Promise<void>((ok) =>
    demonio.servidor.close(() => {
      ok();
    }),
  );
});

/** POST /_/ws/ticket como lo pide el editor (o con lo que se cambie). */
function pedirTicket(
  o: { metodo?: string; cabeceras?: Record<string, string | null> } = {},
): Promise<{ estado: number; cuerpo: string; cabeceras: IncomingMessage["headers"] }> {
  const cabeceras: Record<string, string> = {};
  const base: Record<string, string | null> = {
    Origin: ORIGEN,
    Cookie: "s=s1",
    "X-Mae-Web": "1",
    ...o.cabeceras,
  };
  for (const [k, v] of Object.entries(base)) if (v !== null) cabeceras[k] = v;
  return new Promise((ok, mal) => {
    const q = request(
      {
        host: "127.0.0.1",
        port: puertoBff,
        path: "/_/ws/ticket",
        method: o.metodo ?? "POST",
        headers: cabeceras,
      },
      (r) => {
        const t: Buffer[] = [];
        r.on("data", (b: Buffer) => t.push(b));
        r.on("end", () => {
          ok({
            estado: r.statusCode ?? 0,
            cuerpo: Buffer.concat(t).toString(),
            cabeceras: r.headers,
          });
        });
      },
    );
    q.on("error", mal);
    q.end();
  });
}

async function ticketDe(): Promise<string> {
  const r = await pedirTicket();
  expect(r.estado).toBe(200);
  return (JSON.parse(r.cuerpo) as { ticket: string }).ticket;
}

type Subida = { abierto: WebSocket; mensajes: string[] } | { estado: number };

/** Sube a /ws del servidor: abierto (con lo que llega apuntado) o el estado HTTP con que se rechazó. */
function subir(
  o: {
    ruta?: string;
    origen?: string | null;
    protocolos?: readonly string[];
    cookie?: string | null;
  } = {},
): Promise<Subida> {
  const cabeceras: Record<string, string> = {};
  if (o.origen !== null) cabeceras["Origin"] = o.origen ?? ORIGEN;
  if (o.cookie !== null) cabeceras["Cookie"] = o.cookie ?? "s=s1";
  const s = new WebSocket(
    `ws://127.0.0.1:${String(puertoBff)}${o.ruta ?? "/ws"}`,
    [...(o.protocolos ?? ["mae.v1"])],
    { headers: cabeceras },
  );
  const mensajes: string[] = [];
  s.on("message", (m) => {
    mensajes.push((m as Buffer).toString("utf8"));
  });
  return new Promise((ok) => {
    s.once("open", () => {
      ok({ abierto: s, mensajes });
    });
    s.once("unexpected-response", (_req, res) => {
      ok({ estado: res.statusCode ?? 0 });
      s.terminate();
    });
    s.once("error", () => {
      ok({ estado: -1 });
    });
  });
}
const conTicket = async (o: Parameters<typeof subir>[0] = {}) =>
  subir({ protocolos: ["mae.v1", `mae.ticket.${await ticketDe()}`], ...o });
const estadoDe = (s: Subida) => ("estado" in s ? s.estado : "abierto");
const abierto = (s: Subida) => {
  if (!("abierto" in s)) throw new Error(`no subió: ${String(s.estado)}`);
  return s;
};
const hasta = async (cond: () => boolean, ms = 2000) => {
  const fin = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > fin) throw new Error("no llegó a tiempo");
    await new Promise((r) => setTimeout(r, 10));
  }
};
const cierre = (s: WebSocket) =>
  new Promise<number>((ok) => {
    s.once("close", (c) => {
      ok(c);
    });
  });

describe("POST /_/ws/ticket", () => {
  it("con la sesión: el servidor lo pide al demonio con el token de la persona y el Origin, y al navegador le da solo {ticket, expires_in}", async () => {
    const r = await pedirTicket();
    expect(r.estado).toBe(200);
    expect(Object.keys(JSON.parse(r.cuerpo) as object).sort()).toEqual(["expires_in", "ticket"]);
    expect(r.cabeceras["cache-control"]).toBe("private, no-store");
    expect(r.cuerpo).not.toContain("token-1");
    const p = demonio.pedidosTicket[0];
    expect(p?.headers.authorization).toBe("Bearer token-1");
    expect(p?.headers.origin).toBe(ORIGEN);
    expect(p?.headers.cookie).toBeUndefined();
  });

  it.each([
    ["sin sesión", { cabeceras: { Cookie: null } }, 401],
    ["con una sesión que no existe", { cabeceras: { Cookie: "s=otra" } }, 401],
    ["sin Origin", { cabeceras: { Origin: null } }, 403],
    ["con Origin null", { cabeceras: { Origin: "null" } }, 403],
    ["desde otro origen", { cabeceras: { Origin: "https://otro.example" } }, 403],
    ["sin la cabecera propia", { cabeceras: { "X-Mae-Web": null } }, 403],
    ["con Sec-Fetch-Site de otro sitio", { cabeceras: { "Sec-Fetch-Site": "cross-site" } }, 403],
    ["con GET", { metodo: "GET" }, 405],
  ] as const)("%s (%o): %i, sin preguntar al demonio", async (_n, o, estado) => {
    expect((await pedirTicket(o)).estado).toBe(estado);
    expect(demonio.pedidosTicket).toHaveLength(0);
  });

  it("una sesión sin token (su renovación ya no vale): 401", async () => {
    sesiones.vivas.set("s1", { sub: "persona-1", token: null });
    expect((await pedirTicket()).estado).toBe(401);
  });

  it.each([
    [401, "", 401],
    [403, "", 403],
    [500, "", 502],
    [200, "no es json", 502],
    [200, JSON.stringify({ ticket: "corto", expires_in: 30 }), 502],
    [200, JSON.stringify({ ticket: "a".repeat(43) }), 502],
  ])("el demonio contesta %i «%s»: %i", async (estado, cuerpo, esperado) => {
    demonio.contestarTicket = () => ({ estado, cuerpo });
    expect((await pedirTicket()).estado).toBe(esperado);
  });

  it("una negativa del demonio (401, 403): su estado y solo su tipo, si es un identificador", async () => {
    const casos: [number, unknown, string][] = [
      [
        403,
        { kind: "identity_not_bound", error_description: "texto <b>libre</b>" },
        '{"kind":"identity_not_bound"}',
      ],
      [401, { error: "invalid_token", error_description: "x" }, '{"kind":"invalid_token"}'],
      [403, { kind: "Con Mayúsculas\ny más" }, ""],
      [403, { kind: "a".repeat(65) }, ""],
      // Con cifras (como e2e_unsupported de MAE): pasa; empezando por una cifra, no.
      [403, { kind: "e2e_unsupported" }, '{"kind":"e2e_unsupported"}'],
      [403, { kind: "2fa_required" }, ""],
      [403, ["identity_not_bound"], ""],
    ];
    for (const [estado, cuerpo, esperado] of casos) {
      demonio.contestarTicket = () => ({ estado, cuerpo: JSON.stringify(cuerpo) });
      const r = await pedirTicket();
      expect(r.estado).toBe(estado);
      expect(r.cuerpo).toBe(esperado);
    }
  });

  it("el demonio corta a media respuesta (con un ticket ya dentro): 502, no el ticket", async () => {
    demonio.contestarTicket = () => ({
      estado: 200,
      cuerpo: JSON.stringify({ ticket: "a".repeat(43), expires_in: 30 }),
      cortar: true,
    });
    const r = await pedirTicket();
    expect(r.estado).toBe(502);
    expect(r.cuerpo).toBe("");
  });

  it("como mucho ticketsPorMinuto por persona: el siguiente, 429", async () => {
    await remontar({ ticketsPorMinuto: 2 });
    expect((await pedirTicket()).estado).toBe(200);
    expect((await pedirTicket()).estado).toBe(200);
    expect((await pedirTicket()).estado).toBe(429);
    expect(demonio.pedidosTicket).toHaveLength(2);
  });
});

describe("la subida a /ws: lo que se rechaza sin preguntar al demonio", () => {
  const ticketBueno = `mae.ticket.${"A".repeat(43)}`;
  it.each([
    ["sin sesión", { cookie: null, protocolos: ["mae.v1", ticketBueno] }, 401],
    ["sin Origin", { origen: null, protocolos: ["mae.v1", ticketBueno] }, 403],
    ["con Origin null", { origen: "null", protocolos: ["mae.v1", ticketBueno] }, 403],
    [
      "desde otro origen",
      { origen: "https://otro.example", protocolos: ["mae.v1", ticketBueno] },
      403,
    ],
    ["sin ticket", { protocolos: ["mae.v1"] }, 400],
    ["con un ticket mal formado", { protocolos: ["mae.v1", "mae.ticket.corto"] }, 400],
    ["con otro subprotocolo", { protocolos: ["mae.v2", ticketBueno] }, 400],
    ["con un subprotocolo de más", { protocolos: ["mae.v1", ticketBueno, "otro"] }, 400],
    ["en otra ruta", { ruta: "/ws/otra", protocolos: ["mae.v1", ticketBueno] }, 404],
    ["con consulta", { ruta: "/ws?kb=x", protocolos: ["mae.v1", ticketBueno] }, 404],
  ] as const)("%s (%o): %i", async (_n, o, estado) => {
    expect(estadoDe(await subir(o))).toBe(estado);
    expect(demonio.subidas).toHaveLength(0);
  });
});

describe("la subida a /ws: al demonio, y los bytes tal cual", () => {
  it("con un ticket del servidor: el demonio ve el Origin y el ticket, sin cookie ni token; lo de los dos lados pasa tal cual", async () => {
    const s = abierto(await conTicket());
    const req = demonio.subidas[0];
    expect(req?.headers.origin).toBe(ORIGEN);
    expect(req?.headers.cookie).toBeUndefined();
    expect(req?.headers.authorization).toBeUndefined();
    expect(s.abierto.protocol).toBe("mae.v1");
    s.abierto.send('{"jsonrpc":"2.0","id":1,"method":"kb/join"}');
    await hasta(() => s.mensajes.length === 1);
    expect(demonio.recibidos).toEqual(['{"jsonrpc":"2.0","id":1,"method":"kb/join"}']);
    expect(s.mensajes).toEqual(['eco:{"jsonrpc":"2.0","id":1,"method":"kb/join"}']);
  });

  it("un ticket que el demonio no acepta (ya gastado): su 401, para que el editor pida otro", async () => {
    const t = await ticketDe();
    abierto(await subir({ protocolos: ["mae.v1", `mae.ticket.${t}`] }));
    expect(estadoDe(await subir({ protocolos: ["mae.v1", `mae.ticket.${t}`] }))).toBe(401);
  });

  it("el cierre del demonio llega tal cual: con 4401 (el token caducó), el navegador ve 4401", async () => {
    const s = abierto(await conTicket());
    const c = cierre(s.abierto);
    demonio.sockets[0]?.close(4401, "token_expired");
    expect(await c).toBe(4401);
  });

  it("un demonio que no contesta: 502", async () => {
    const t = `mae.ticket.${"B".repeat(43)}`;
    demonio.wss.close();
    await new Promise<void>((ok) =>
      demonio.servidor.close(() => {
        ok();
      }),
    );
    expect(estadoDe(await subir({ protocolos: ["mae.v1", t] }))).toBe(502);
  });
});

describe("el fin de la sesión", () => {
  it("salir (o caducar) cierra el socket del navegador con CIERRE_SESION (4401), y el del demonio", async () => {
    const s = abierto(await conTicket());
    await hasta(() => demonio.sockets.length === 1);
    const c = cierre(s.abierto);
    const cd = new Promise<void>((ok) =>
      demonio.sockets[0]?.once("close", () => {
        ok();
      }),
    );
    sesiones.terminar("s1");
    expect(await c).toBe(CIERRE_SESION);
    await cd;
  });
});

describe("el fin de la sesión mientras el demonio contesta", () => {
  it("si la sesión acaba entre la comprobación y el 101 del demonio: 401, y su socket se cierra; ninguna tubería sin sesión", async () => {
    const t = await ticketDe();
    demonio.antesDeSubir = () => {
      sesiones.terminar("s1");
    };
    const r = await subir({ protocolos: ["mae.v1", `mae.ticket.${t}`] });
    expect(estadoDe(r)).toBe(401);
    await hasta(() => demonio.sockets.length === 1);
    await hasta(() => demonio.sockets[0]?.readyState === WebSocket.CLOSED);
  });
});

describe("al parar (cerrarTodo)", () => {
  it("una subida nueva: 503, sin preguntar al demonio", async () => {
    const t = await ticketDe();
    ws.cerrarTodo();
    expect(estadoDe(await subir({ protocolos: ["mae.v1", `mae.ticket.${t}`] }))).toBe(503);
    expect(demonio.subidas).toHaveLength(0);
  });

  it("una subida que espera al demonio se corta: 503, aunque el demonio conteste 101 después", async () => {
    const t = await ticketDe();
    demonio.antesDeSubir = () => {
      ws.cerrarTodo();
    };
    const r = await subir({ protocolos: ["mae.v1", `mae.ticket.${t}`] });
    expect(estadoDe(r)).toBe(503);
  });
});

describe("los topes", () => {
  it("como mucho maxPorPersona sockets por persona: el siguiente, 429, sin preguntar al demonio", async () => {
    await remontar({ maxPorPersona: 2 });
    abierto(await conTicket());
    abierto(await conTicket());
    expect(estadoDe(await conTicket())).toBe(429);
    expect(demonio.subidas).toHaveLength(2);
  });

  it("dos subidas a la vez no pasan las dos del tope", async () => {
    await remontar({ maxPorPersona: 1 });
    const [t1, t2] = [await ticketDe(), await ticketDe()];
    const r = await Promise.all([
      subir({ protocolos: ["mae.v1", `mae.ticket.${t1}`] }),
      subir({ protocolos: ["mae.v1", `mae.ticket.${t2}`] }),
    ]);
    expect(r.map(estadoDe).sort()).toEqual([429, "abierto"].sort());
  });

  it("un navegador que no contesta a la trama de cierre no se queda con su sitio: pasado el plazo, se destruye", async () => {
    await remontar({ bytesPorSegundo: 1, rafagaBytes: 200, maxPorPersona: 1, plazoCierreMs: 50 });
    const s = abierto(await conTicket());
    // El cliente deja de leer: no ve la trama de cierre ni contesta.
    (s.abierto as unknown as { _socket: { pause(): void } })._socket.pause();
    s.abierto.send("y".repeat(500));
    // Pasado el plazo, con el sitio libre, otra subida pasa (sin el plazo, 429 para siempre).
    await new Promise((r) => setTimeout(r, 300));
    expect(estadoDe(await conTicket())).toBe("abierto");
  });

  it("una subida rechazada a un cliente que no cierra su lado: pasado el plazo, el servidor suelta el socket", async () => {
    await remontar({ plazoCierreMs: 50 });
    // Una ruta que no es /ws (404) y una subida sin Origin (403): las dos por la misma negativa.
    for (const [ruta, estado] of [
      ["/otra", 404],
      ["/ws", 403],
    ] as const) {
      const { respuesta, cliente } = await subidaMedioAbierta(puertoBff, ruta);
      try {
        expect(respuesta).toMatch(new RegExp(`^HTTP/1\\.1 ${String(estado)} `));
        // Sin el plazo, el servidor tendría el socket medio abierto mientras el cliente quisiera.
        expect(await conexionesHasta(bff, 0, 2_000)).toBe(0);
      } finally {
        cliente.destroy();
      }
    }
  });

  it("el cubo de la persona se quita ya lleno, y dos conexiones siguen compartiendo uno", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await remontar({ bytesPorSegundo: 100, rafagaBytes: 200 });
      const a = abierto(await conTicket());
      // Pasa de sobra lo que tarda en llenarse (2 s): la siguiente conexión barre el cubo de `a`.
      vi.setSystemTime(Date.now() + 10_000);
      const b = abierto(await conTicket());
      const c = cierre(a.abierto);
      b.abierto.send("x".repeat(150));
      await vi.waitFor(() => {
        expect(demonio.recibidos.join("")).toContain("x");
      });
      a.abierto.send("y".repeat(150));
      expect(await c).toBe(CIERRE_TOPE);
    } finally {
      vi.useRealTimers();
    }
  });
  it("más bytes de los que caben a la persona: 1008, y lo de más no llega al demonio", async () => {
    await remontar({ bytesPorSegundo: 1, rafagaBytes: 200 });
    const s = abierto(await conTicket());
    const c = cierre(s.abierto);
    s.abierto.send("x".repeat(50));
    s.abierto.send("y".repeat(500));
    expect(await c).toBe(CIERRE_TOPE);
    expect(demonio.recibidos.join("")).not.toContain("y");
  });
});

describe("el certificado del demonio", () => {
  it("se comprueba siempre: con NODE_TLS_REJECT_UNAUTHORIZED=0, un demonio con un certificado en el que nadie confía no da ticket (502)", async () => {
    const tls = crearCertificadoTls();
    const vistos: string[] = [];
    const servidor = createServerTls({ key: tls.clave, cert: tls.certificado }, (req, res) => {
      vistos.push(req.headers.authorization ?? "");
      res.writeHead(200).end("{}");
    });
    await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
    try {
      demonio.url = new URL(
        `https://127.0.0.1:${String((servidor.address() as AddressInfo).port)}`,
      );
      await remontar({});
      expect((await pedirTicket()).estado).toBe(502);
      expect(vistos).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      await new Promise<void>((ok) =>
        servidor.close(() => {
          ok();
        }),
      );
    }
  });
});

describe("el navegador que se va mientras se renueva el token", () => {
  it("/_/ws/ticket: no se pide ticket al demonio, y la línea dice error, sin estado ni demonio", async () => {
    const lineas: Evento[] = [];
    await remontar({ registro: { anotar: (e) => lineas.push(e) } });
    let soltar = (): void => undefined;
    const retenida = new Promise<void>((ok) => {
      soltar = ok;
    });
    let llego = (): void => undefined;
    const enEspera = new Promise<void>((ok) => {
      llego = ok;
    });
    sesiones.alPedirToken = () => {
      llego();
      return retenida;
    };
    const cerradaEnElServidor = new Promise<void>((ok) => {
      bff.once("request", (_, res: ServerResponse) => res.once("close", ok));
    });
    const q = request({
      host: "127.0.0.1",
      port: puertoBff,
      path: "/_/ws/ticket",
      method: "POST",
      headers: { Origin: ORIGEN, Cookie: "s=s1", "X-Mae-Web": "1" },
    });
    q.on("error", () => undefined);
    q.end();
    await enEspera;
    q.destroy();
    await cerradaEnElServidor;
    sesiones.alPedirToken = null;
    soltar();
    // El control: otro ticket, entero, después: ese sí se pide.
    expect((await pedirTicket()).estado).toBe(200);
    expect(demonio.pedidosTicket).toHaveLength(1);
    expect(lineas.map((l) => [l.resultado, l.estado, l.demonio !== null])).toEqual([
      ["error", null, false],
      ["ok", 200, true],
    ]);
  });
});
