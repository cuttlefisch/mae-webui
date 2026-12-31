// SPDX-License-Identifier: GPL-3.0-or-later
// El transporte C en el SharedWorker (src/editor/transporte-c.ts), con un WebSocket y un fetch de
// mentira: el token, el ticket y los subprotocolos; session/hello; la renovación; el tope de la trama;
// los cierres. Y que los tokens y los tickets no salen de ahí: ni en una URL, ni en un error, ni en la
// consola, ni al proveedor. Contra el demonio de verdad: pruebas/entorno/cliente-c.test.ts.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SesionRechazada,
  TramaDemasiadoGrande,
  type WebSocketMinimo,
} from "../../src/editor/conexion.ts";
import { reclamaciones } from "../../src/editor/oidc.ts";
import { ProveedorMae } from "../../src/editor/proveedor.ts";
import {
  conexionC,
  type FuenteDeToken,
  fuenteDeTokenDesarrollo,
  leerSaludo,
  NEGATIVAS_TERMINALES,
  type PedirHttp,
  MENSAJE_SIN_SESION,
  ticketsConToken,
  ticketsDelServidor,
  urlTicket,
  avisandoAlAcabar,
} from "../../src/editor/transporte-c.ts";
import { CerradaAntesDelSaludo, TicketThrottled } from "../../src/editor/conexion.ts";
import { Proveedor } from "../comun/proveedor-oidc.ts";
import { tokenDePrueba } from "../comun/token-de-prueba.ts";

const TOKEN = tokenDePrueba("x", "firma");
const TOKEN_2 = tokenDePrueba("y", "otra");
const TICKET = "T".repeat(43);
const URL_WS = "ws://127.0.0.1:5179/mae/ws?editor=editor-a&kb=demo";

const SALUDO = {
  jsonrpc: "2.0",
  method: "session/hello",
  params: {
    protocol: "mae.v1",
    principal: "SHA256:principal",
    auth_deadline: "2026-11-14T12:00:00Z",
    limits: { max_frame_bytes: 1000, max_open_docs: 64 },
  },
};

class WsFalso implements WebSocketMinimo {
  readyState = 0;
  protocol = "mae.v1";
  readonly enviados: string[] = [];
  cerradoCon: { codigo: number | undefined; motivo: string | undefined } | undefined;
  private readonly oyentes = new Map<string, ((e: never) => void)[]>();
  readonly url: string;
  readonly protocolos: string[];
  constructor(url: string, protocolos: string[]) {
    this.url = url;
    this.protocolos = protocolos;
  }
  addEventListener(tipo: string, f: (e: never) => void): void {
    this.oyentes.set(tipo, [...(this.oyentes.get(tipo) ?? []), f]);
  }
  private emitir(tipo: string, e: unknown): void {
    for (const f of this.oyentes.get(tipo) ?? []) f(e as never);
  }
  send(datos: string): void {
    this.enviados.push(datos);
  }
  close(codigo?: number, motivo?: string): void {
    this.cerradoCon = { codigo, motivo };
    this.cerrar(codigo ?? 1005, motivo ?? "");
  }
  abrir(): void {
    this.readyState = 1;
    this.emitir("open", undefined);
  }
  llega(m: unknown): void {
    this.emitir("message", { data: JSON.stringify(m) });
  }
  cerrar(code: number, reason: string): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emitir("close", { code, reason });
  }
}

interface Montaje {
  sockets: WsFalso[];
  peticiones: { url: string; init: Parameters<PedirHttp>[1] }[];
  fuente: FuenteDeToken & { veces: number };
}

/** El fetch del ticket, la fuente y la fábrica de sockets de mentira. */
function montar(
  respuesta: { status: number; cuerpo: string } = {
    status: 200,
    cuerpo: JSON.stringify({ ticket: TICKET, expires_in: 30 }),
  },
  tokens: (string | Error)[] = [TOKEN, TOKEN_2],
) {
  const m: Montaje = {
    sockets: [],
    peticiones: [],
    fuente: {
      veces: 0,
      token() {
        const t = tokens[m.fuente.veces++] ?? TOKEN;
        return t instanceof Error ? Promise.reject(t) : Promise.resolve(t);
      },
    },
  };
  const pedir: PedirHttp = (url, init) => {
    m.peticiones.push({ url, init });
    return Promise.resolve({
      status: respuesta.status,
      text: () => Promise.resolve(respuesta.cuerpo),
    });
  };
  const crearWebSocket = (url: string, protocolos: string[]) => {
    const ws = new WsFalso(url, protocolos);
    m.sockets.push(ws);
    return ws;
  };
  return {
    m,
    pedir,
    op: {
      url: URL_WS,
      tickets: ticketsConToken(m.fuente, urlTicket(URL_WS), pedir),
      crearWebSocket,
      plazoSaludoMs: 200,
    },
  };
}

/** Espera a que haya socket, lo abre y le manda el saludo. */
async function abrirConSaludo(m: Montaje, saludo: unknown = SALUDO): Promise<WsFalso> {
  await vi.waitFor(() => {
    expect(m.sockets).toHaveLength(1);
  });
  const ws = m.sockets[0] as WsFalso;
  ws.abrir();
  // La primera trama puede llegar en la misma vuelta que la apertura.
  ws.llega(saludo);
  return ws;
}

describe("el transporte C", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("token de la fuente, POST /ws/ticket con Bearer, y el WebSocket con mae.v1 y el ticket en el subprotocolo: nunca en una URL", async () => {
    const { m, op } = montar();
    const abriendo = conexionC(op);
    const ws = await abrirConSaludo(m);
    const c = await abriendo;
    expect(m.peticiones).toHaveLength(1);
    const p = m.peticiones[0];
    expect(p?.url).toBe("http://127.0.0.1:5179/mae/ws/ticket?editor=editor-a&kb=demo");
    expect(p?.init).toMatchObject({
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}` },
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
    });
    expect(ws.url).toBe(URL_WS);
    expect(ws.protocolos).toEqual(["mae.v1", `mae.ticket.${TICKET}`]);
    for (const u of [p?.url ?? "", ws.url]) {
      expect(u).not.toContain(TOKEN);
      expect(u).not.toContain(TICKET);
    }
    expect(c.principal).toBe("SHA256:principal");
    expect(c.limites).toEqual({ maxBytesTrama: 1000, maxDocs: 64 });
    expect(c.plazo).toBe(Date.parse("2026-11-14T12:00:00Z"));
    // Un demonio que no dice content_ops: no exige firmar (se firma según el servidor).
    expect(c.firmaRequerida).toBe(false);
  });

  it("la conexión lleva lo que dijo el saludo de la firma (content_ops.signed: required)", async () => {
    const { m, op } = montar();
    const abriendo = conexionC(op);
    await abrirConSaludo(m, {
      ...SALUDO,
      params: { ...SALUDO.params, content_ops: { signed: "required" } },
    });
    expect((await abriendo).firmaRequerida).toBe(true);
  });

  it.each([
    ["required", { signed: "required" }, true],
    ["optional", { signed: "optional" }, false],
    ["sin el campo", undefined, false],
    ["otro valor", { signed: "REQUIRED" }, false],
    ["un booleano", { signed: true }, false],
    ["un texto en vez del objeto", "required", false],
    ["null", null, false],
  ] as const)("leerSaludo, content_ops %s: firmaRequerida %s", (_n, ops, quiere) => {
    const params = { ...SALUDO.params, ...(ops === undefined ? {} : { content_ops: ops }) };
    const s = leerSaludo({ ...SALUDO, params });
    // Un content_ops raro no tumba el saludo: solo no exige firmar.
    expect(s?.principal).toBe("SHA256:principal");
    expect(s?.firmaRequerida).toBe(quiere);
  });

  it("lo que llega tras el saludo pasa al proveedor en orden, también lo de antes de que ponga su oyente", async () => {
    const { m, op } = montar();
    const abriendo = conexionC(op);
    const ws = await abrirConSaludo(m);
    ws.llega({ jsonrpc: "2.0", method: "uno" });
    const c = await abriendo;
    ws.llega({ jsonrpc: "2.0", method: "dos" });
    const llegados: unknown[] = [];
    c.alRecibir((x) => llegados.push(x["method"]));
    ws.llega({ jsonrpc: "2.0", method: "tres" });
    expect(llegados).toEqual(["uno", "dos", "tres"]);
  });

  it("si el demonio no eligió mae.v1, no hay conexión", async () => {
    const { m, op } = montar();
    const abriendo = conexionC(op);
    await vi.waitFor(() => {
      expect(m.sockets).toHaveLength(1);
    });
    const ws = m.sockets[0] as WsFalso;
    ws.protocol = "";
    ws.abrir();
    await expect(abriendo).rejects.toThrow(/mae\.v1/);
    expect(ws.readyState).toBe(3);
  });

  it("si la primera trama no es un session/hello bien formado, o no llega, o se cierra antes, no hay conexión", async () => {
    const malos: unknown[] = [
      { jsonrpc: "2.0", method: "otra" },
      { ...SALUDO, id: 1 },
      { ...SALUDO, params: { ...SALUDO.params, protocol: "mae.v2" } },
      { ...SALUDO, params: { ...SALUDO.params, principal: "" } },
      { ...SALUDO, params: { ...SALUDO.params, auth_deadline: "mañana" } },
      { ...SALUDO, params: { ...SALUDO.params, limits: { max_frame_bytes: 0, max_open_docs: 1 } } },
      {
        ...SALUDO,
        params: { ...SALUDO.params, limits: { max_frame_bytes: 10, max_open_docs: -1 } },
      },
    ];
    for (const malo of malos) {
      const { m, op } = montar();
      const abriendo = conexionC(op);
      const ws = await abrirConSaludo(m, malo);
      await expect(abriendo, JSON.stringify(malo)).rejects.toThrow(/session\/hello/);
      expect(ws.readyState).toBe(3);
    }
    const sinSaludo = montar();
    const abriendo = conexionC(sinSaludo.op);
    await vi.waitFor(() => {
      expect(sinSaludo.m.sockets).toHaveLength(1);
    });
    sinSaludo.m.sockets[0]?.abrir();
    await expect(abriendo).rejects.toThrow(/a tiempo/);
    const cerrado = montar();
    const abriendo2 = conexionC(cerrado.op);
    await vi.waitFor(() => {
      expect(cerrado.m.sockets).toHaveLength(1);
    });
    cerrado.m.sockets[0]?.abrir();
    cerrado.m.sockets[0]?.cerrar(4401, "token_expired");
    await expect(abriendo2).rejects.toThrow(/antes de session\/hello/);
  });

  it("un /ws/ticket que no da ticket: el error dice el kind, nunca el cuerpo, el token ni el ticket", async () => {
    const casos = [
      {
        status: 403,
        cuerpo: JSON.stringify({ error: "forbidden", kind: "origin_not_allowed", x: TOKEN }),
        quiere: /403 origin_not_allowed/,
      },
      {
        status: 401,
        cuerpo: JSON.stringify({ error: "invalid_token" }),
        quiere: /401 invalid_token/,
      },
      { status: 500, cuerpo: `no es JSON ${TOKEN}`, quiere: /500$/ },
      { status: 200, cuerpo: JSON.stringify({ ticket: "con espacios y más" }), quiere: /no dio/ },
    ];
    for (const caso of casos) {
      const { m, op } = montar(caso);
      const e = (await conexionC(op).catch((x: unknown) => x)) as Error;
      expect(e.message).toMatch(caso.quiere);
      expect(e.message).not.toContain(TOKEN);
      expect(e.message).not.toContain("con espacios");
      expect(m.sockets).toHaveLength(0);
    }
  });

  it("session/renew_needed: un token nuevo de la fuente, en session/renew; ni el aviso ni la respuesta llegan al proveedor, y el plazo se mueve", async () => {
    const { m, op } = montar();
    const abriendo = conexionC(op);
    const ws = await abrirConSaludo(m);
    const c = await abriendo;
    const llegados: unknown[] = [];
    c.alRecibir((x) => llegados.push(x));
    ws.llega({ jsonrpc: "2.0", method: "session/renew_needed", params: { auth_deadline: "x" } });
    await vi.waitFor(() => {
      expect(ws.enviados).toHaveLength(1);
    });
    const renovar = JSON.parse(ws.enviados[0] ?? "") as Record<string, unknown>;
    expect(renovar).toEqual({
      jsonrpc: "2.0",
      id: "r-1",
      method: "session/renew",
      params: { token: TOKEN_2 },
    });
    ws.llega({ jsonrpc: "2.0", id: "r-1", result: { auth_deadline: "2026-11-14T13:00:00Z" } });
    expect(c.plazo).toBe(Date.parse("2026-11-14T13:00:00Z"));
    // Una respuesta a otra cosa con el mismo id que una del proveedor sí llega (los suyos son números).
    ws.llega({ jsonrpc: "2.0", id: 1, result: null });
    expect(llegados).toEqual([{ jsonrpc: "2.0", id: 1, result: null }]);
  });

  it("una renovación rechazada no llega al proveedor ni mueve el plazo; sin token, no sale nada y la consola no lo lleva", async () => {
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { m, op } = montar(undefined, [TOKEN, TOKEN_2, new Error("la fuente falló")]);
    const abriendo = conexionC(op);
    const ws = await abrirConSaludo(m);
    const c = await abriendo;
    const llegados: unknown[] = [];
    c.alRecibir((x) => llegados.push(x));
    ws.llega({ jsonrpc: "2.0", method: "session/renew_needed", params: {} });
    await vi.waitFor(() => {
      expect(ws.enviados).toHaveLength(1);
    });
    ws.llega({
      jsonrpc: "2.0",
      id: "r-1",
      error: { code: -32001, message: "Expired", data: { kind: "invalid_token" } },
    });
    expect(c.plazo).toBe(Date.parse("2026-11-14T12:00:00Z"));
    ws.llega({ jsonrpc: "2.0", method: "session/renew_needed", params: {} });
    await vi.waitFor(() => {
      expect(aviso).toHaveBeenCalledTimes(2);
    });
    expect(ws.enviados).toHaveLength(1);
    expect(llegados).toEqual([]);
    for (const llamada of aviso.mock.calls) {
      expect(String(llamada[0])).not.toContain(TOKEN);
      expect(String(llamada[0])).not.toContain(TOKEN_2);
    }
  });

  it("un mensaje que no cabe en la trama no sale (TramaDemasiadoGrande); uno que cabe justo, sí; cuentan bytes de UTF-8", async () => {
    const { m, op } = montar();
    const abriendo = conexionC(op);
    const ws = await abrirConSaludo(m);
    const c = await abriendo;
    const sobre = JSON.stringify({ x: "" }).length;
    c.enviar({ x: "a".repeat(1000 - sobre) });
    expect(ws.enviados).toHaveLength(1);
    expect(() => {
      c.enviar({ x: "a".repeat(1001 - sobre) });
    }).toThrow(TramaDemasiadoGrande);
    // 400 «ñ»: 400 unidades, 800 bytes; 500, 1000 bytes más el sobre.
    c.enviar({ x: "ñ".repeat(400) });
    expect(() => {
      c.enviar({ x: "ñ".repeat(500) });
    }).toThrow(/no cabe en una trama/);
    expect(ws.enviados).toHaveLength(2);
  });

  it("un cierre antes de session/hello lleva su código (4410: la clave se revocó al abrir; Firefox)", async () => {
    const m0 = montar();
    const abriendo = conexionC(m0.op);
    await vi.waitFor(() => {
      expect(m0.m.sockets).toHaveLength(1);
    });
    m0.m.sockets[0]?.abrir();
    m0.m.sockets[0]?.cerrar(4410, "key_revoked");
    const e = await abriendo.then(
      () => undefined,
      (x: unknown) => x,
    );
    expect(e).toBeInstanceOf(CerradaAntesDelSaludo);
    expect((e as CerradaAntesDelSaludo).codigo).toBe(4410);
    expect((e as Error).message).toMatch(/antes de session\/hello/);
  });

  it("el cierre llega al proveedor con su código", async () => {
    const { m, op } = montar();
    const abriendo = conexionC(op);
    const ws = await abrirConSaludo(m);
    const c = await abriendo;
    const cierres: [string, number | undefined][] = [];
    c.alCerrar((motivo, codigo) => cierres.push([motivo, codigo]));
    ws.cerrar(4403, "principal_changed");
    expect(cierres).toEqual([["4403 principal_changed", 4403]]);
  });
});

describe("piezas del transporte C", () => {
  it("urlTicket: la misma URL por HTTP(S), con /ticket en la ruta y la consulta tal cual", () => {
    expect(urlTicket("ws://h:1/mae/ws")).toBe("http://h:1/mae/ws/ticket");
    expect(urlTicket("wss://h/ws/")).toBe("https://h/ws/ticket");
    expect(urlTicket("ws://h/mae/ws?kb=a%20b")).toBe("http://h/mae/ws/ticket?kb=a%20b");
    expect(() => urlTicket("http://h/ws")).toThrow(/ws: ni wss:/);
  });

  it("leerSaludo: el de ejemplo del guion de tramas", () => {
    expect(leerSaludo(SALUDO)).toEqual({
      principal: "SHA256:principal",
      plazo: Date.parse("2026-11-14T12:00:00Z"),
      limites: { maxBytesTrama: 1000, maxDocs: 64 },
      firmaRequerida: false,
    });
    // max_open_docs 0: sin tope (MAE).
    expect(
      leerSaludo({
        ...SALUDO,
        params: { ...SALUDO.params, limits: { max_frame_bytes: 1, max_open_docs: 0 } },
      })?.limites.maxDocs,
    ).toBe(0);
  });

  it("la fuente de desarrollo: POST al mismo origen con el editor en la consulta; lo que no es un JWT no vale, y un error no lleva el cuerpo", async () => {
    const peticiones: { url: string; init: Parameters<PedirHttp>[1] }[] = [];
    let respuesta = { status: 200, cuerpo: `${TOKEN}\n` };
    const pedir: PedirHttp = (url, init) => {
      peticiones.push({ url, init });
      return Promise.resolve({
        status: respuesta.status,
        text: () => Promise.resolve(respuesta.cuerpo),
      });
    };
    const f = fuenteDeTokenDesarrollo(
      "editor-a/../x",
      "http://127.0.0.1:5179/src/editor/x.ts",
      pedir,
    );
    expect(await f.token()).toBe(TOKEN);
    expect(peticiones[0]?.url).toBe(
      "http://127.0.0.1:5179/__desarrollo/token?editor=editor-a%2F..%2Fx",
    );
    expect(peticiones[0]?.init).toMatchObject({
      method: "POST",
      cache: "no-store",
      redirect: "error",
    });
    respuesta = { status: 200, cuerpo: "no es un jwt" };
    await expect(f.token()).rejects.toThrow(/no dio un JWT/);
    respuesta = { status: 403, cuerpo: "secreto del cuerpo" };
    const e = (await f.token().catch((x: unknown) => x)) as Error;
    expect(e.message).toMatch(/403/);
    expect(e.message).not.toContain("secreto");
  });
});

// Con un token del proveedor de identidad (ADR-099 enmienda 2 de MAE, 0.14.156): lo que no se arregla
// reconectando termina la sesión con un mensaje claro, y cada session/renew lleva un token recién
// renovado (una sesión /ws de un token del proveedor dura como mucho 15 min). En el navegador no hay
// token del proveedor (el editor entra por el servidor); las negativas son las mismas por el servidor
// (abajo), y la renovación, la de ticketsConToken con una fuente que renueva.
describe("C con un token del proveedor", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const negativa = (estado: number, kind: string) => ({
    status: estado,
    cuerpo: JSON.stringify({ error: "x", error_description: "y", kind }),
  });

  it.each([
    [403, "identity_not_bound", /Tu cuenta no está vinculada a una clave de MAE/],
    [403, "group_required", /no está en el grupo/],
    [401, "issuer_not_supported", /todavía no admite entrar con la cuenta del proveedor/],
  ])(
    "/ws/ticket %i %s: SesionRechazada, con el mensaje para quien edita",
    async (estado, kind, texto) => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { op } = montar(negativa(estado, kind));
      const e: unknown = await conexionC(op).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(SesionRechazada);
      expect((e as SesionRechazada).tipo).toBe(kind);
      expect((e as Error).message).toMatch(texto);
      expect((e as Error).message).toContain(`(/ws/ticket: ${String(estado)} ${kind})`);
      expect((e as Error).message).not.toContain(TOKEN);
    },
  );

  it("otras negativas (un token caducado, un ticket que ya no vale) no son terminales: se reconecta", async () => {
    for (const [estado, kind] of [
      [401, "invalid_token"],
      [403, "origin_not_allowed"],
      [500, "identity_not_bound"],
    ] as const) {
      const { op } = montar(negativa(estado, kind));
      const e: unknown = await conexionC(op).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(Error);
      expect(e).not.toBeInstanceOf(SesionRechazada);
    }
  });

  it.each(["constructor", "toString", "__proto__"])(
    "/ws/ticket 403 %s: un nombre del prototipo no es una negativa terminal (se reconecta)",
    async (kind) => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { op } = montar(negativa(403, kind));
      const e: unknown = await conexionC(op).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(Error);
      expect(e).not.toBeInstanceOf(SesionRechazada);
    },
  );

  it("los mensajes, en español y sin decir nada del token", () => {
    expect(Object.keys(NEGATIVAS_TERMINALES).sort()).toEqual([
      "group_required",
      "identity_not_bound",
      "issuer_not_supported",
    ]);
  });

  it.each(["identity_not_bound", "group_required"])(
    "session/renew rechazado con %s: se cierra el socket (al reconectar, /ws/ticket lo dirá y el proveedor termina)",
    async (kind) => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { m, op } = montar();
      const abriendo = conexionC(op);
      const ws = await abrirConSaludo(m);
      await abriendo;
      ws.llega({ jsonrpc: "2.0", method: "session/renew_needed", params: {} });
      await vi.waitFor(() => {
        expect(ws.enviados).toHaveLength(1);
      });
      ws.llega({
        jsonrpc: "2.0",
        id: "r-1",
        error: { code: -32001, message: "no", data: { kind } },
      });
      expect(ws.cerradoCon).toBeDefined();
    },
  );

  it("una renovación rechazada por otra cosa (p. ej. un token caducado) no cierra: el demonio decide al vencer el plazo", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { m, op } = montar();
    const abriendo = conexionC(op);
    const ws = await abrirConSaludo(m);
    await abriendo;
    ws.llega({ jsonrpc: "2.0", method: "session/renew_needed", params: {} });
    await vi.waitFor(() => {
      expect(ws.enviados).toHaveLength(1);
    });
    ws.llega({
      jsonrpc: "2.0",
      id: "r-1",
      error: { code: -32001, data: { kind: "token_expired" } },
    });
    expect(ws.cerradoCon).toBeUndefined();
  });

  it.each(["constructor", "toString", "__proto__"])(
    "session/renew rechazado con %s (un nombre del prototipo): no cierra",
    async (kind) => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { m, op } = montar();
      const abriendo = conexionC(op);
      const ws = await abrirConSaludo(m);
      await abriendo;
      ws.llega({ jsonrpc: "2.0", method: "session/renew_needed", params: {} });
      await vi.waitFor(() => {
        expect(ws.enviados).toHaveLength(1);
      });
      ws.llega({ jsonrpc: "2.0", id: "r-1", error: { code: -32001, data: { kind } } });
      expect(ws.cerradoCon).toBeUndefined();
    },
  );

  it("session/renew rechazado: a la consola, el kind solo con su forma (ni saltos de línea ni más de 64)", async () => {
    const aviso = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const [kind, visto] of [
      ["linea\nfalsa", false],
      ["a".repeat(65), false],
      ["Mayusculas", false],
      ["a".repeat(64), true],
    ] as const) {
      aviso.mockClear();
      const { m, op } = montar();
      const abriendo = conexionC(op);
      const ws = await abrirConSaludo(m);
      await abriendo;
      ws.llega({ jsonrpc: "2.0", method: "session/renew_needed", params: {} });
      await vi.waitFor(() => {
        expect(ws.enviados).toHaveLength(1);
      });
      ws.llega({ jsonrpc: "2.0", id: "r-1", error: { code: -32001, data: { kind } } });
      await vi.waitFor(() => {
        expect(aviso).toHaveBeenCalled();
      });
      const texto = aviso.mock.calls.map((l) => String(l[0])).join("|");
      expect(texto.includes(kind)).toBe(visto);
      expect(texto).toContain("-32001");
    }
  });

  it("session/renew_needed con una fuente que renueva (una SesionOidc): cada renovación lleva un token recién renovado, sin caducar, distinto del de la conexión", async () => {
    const p = new Proveedor();
    const s = p.sesion();
    await s.completar(p.autorizar(await s.iniciar()));
    const { m, op, pedir } = montar();
    const abriendo = conexionC({ ...op, tickets: ticketsConToken(s, urlTicket(URL_WS), pedir) });
    const ws = await abrirConSaludo(m);
    await abriendo;
    const conexion = m.peticiones[0]?.init.headers?.["Authorization"];
    expect(conexion).toBe(`Bearer ${String(p.dados[0])}`);
    const renovados: string[] = [];
    for (let i = 1; i <= 2; i++) {
      p.ahora += 240_000;
      ws.llega({ jsonrpc: "2.0", method: "session/renew_needed", params: {} });
      await vi.waitFor(() => {
        expect(ws.enviados).toHaveLength(i);
      });
      const r = JSON.parse(ws.enviados[i - 1] ?? "") as { params: { token: string } };
      renovados.push(r.params.token);
      // El que se manda es el último que emitió el proveedor, con la renovación, y aún vale.
      expect(r.params.token).toBe(p.dados[i]);
      expect(reclamaciones(r.params.token)["exp"]).toBeGreaterThan(p.ahora / 1000);
    }
    expect(new Set([p.dados[0], ...renovados]).size).toBe(3);
    const renovaciones = p.peticiones.filter((q) => q.campos["grant_type"] === "refresh_token");
    expect(renovaciones).toHaveLength(2);
  });

  it("el proveedor termina (bloqueado, con el mensaje) con una SesionRechazada, y no reconecta", async () => {
    let intentos = 0;
    const prov = new ProveedorMae({
      kb: "kb1",
      conectar: () => {
        intentos++;
        return Promise.reject(
          new SesionRechazada(
            "identity_not_bound",
            `${NEGATIVAS_TERMINALES["identity_not_bound"] ?? ""} (x)`,
          ),
        );
      },
      espera: () => 1,
    });
    const estados: { estado: string; detalle?: string }[] = [];
    prov.alCambiarEstado((estado, detalle) => {
      estados.push({ estado, ...(detalle === undefined ? {} : { detalle }) });
    });
    await vi.waitFor(() => {
      expect(prov.estado).toBe("bloqueado");
    });
    await new Promise((r) => setTimeout(r, 30));
    expect(intentos).toBe(1);
    expect(estados.at(-1)?.detalle).toMatch(/Tu cuenta no está vinculada a una clave de MAE/);
    prov.cerrar();
  });
});

describe("C con la sesión del servidor (ticketsDelServidor)", () => {
  const ORIGEN = "https://editor.example";
  /** Un servidor de mentira: cada POST /_/ws/ticket, un ticket nuevo (o lo que diga `respuesta`). */
  function servidor(respuesta?: { status: number; cuerpo: string }) {
    const pedidos: { url: string; init: Parameters<PedirHttp>[1] }[] = [];
    const pedir: PedirHttp = (url, init) => {
      pedidos.push({ url, init });
      const r = respuesta ?? {
        status: 200,
        cuerpo: JSON.stringify({ ticket: String(pedidos.length).repeat(43), expires_in: 30 }),
      };
      return Promise.resolve({ status: r.status, text: () => Promise.resolve(r.cuerpo) });
    };
    return { pedidos, tickets: ticketsDelServidor(ORIGEN, pedir) };
  }

  it("avisandoAlAcabar: un 401 sin sesión o una negativa terminal avisan (para olvidar la clave); otro fallo o un ticket, no", async () => {
    let avisos = 0;
    const con = (r?: { status: number; cuerpo: string }) =>
      avisandoAlAcabar(servidor(r).tickets, () => {
        avisos++;
      });
    expect(await con().ticket()).toBe("1".repeat(43));
    await con().renovacion();
    expect(avisos).toBe(0);
    await expect(con({ status: 502, cuerpo: "" }).ticket()).rejects.toThrow();
    expect(avisos).toBe(0);
    await expect(con({ status: 401, cuerpo: "" }).ticket()).rejects.toThrow(MENSAJE_SIN_SESION);
    expect(avisos).toBe(1);
    await expect(con({ status: 401, cuerpo: "" }).renovacion()).rejects.toThrow();
    expect(avisos).toBe(2);
    await expect(
      con({ status: 403, cuerpo: JSON.stringify({ kind: "identity_not_bound" }) }).ticket(),
    ).rejects.toThrow();
    expect(avisos).toBe(3);
  });

  it("el ticket: POST /_/ws/ticket del mismo origen, con la cookie y la cabecera propia, sin token", async () => {
    const { pedidos, tickets } = servidor();
    expect(await tickets.ticket()).toBe("1".repeat(43));
    expect(pedidos).toEqual([
      {
        url: `${ORIGEN}/_/ws/ticket`,
        init: {
          method: "POST",
          // De fondo: los pide el SharedWorker solo, y no alargan la sesión.
          headers: { "X-Mae-Web": "1", "X-Mae-Web-Fondo": "1" },
          cache: "no-store",
          credentials: "same-origin",
          redirect: "error",
        },
      },
    ]);
  });

  it("sin sesión (401): un error que se reconecta, con el mensaje para entrar; con una negativa terminal, SesionRechazada", async () => {
    const sin = servidor({ status: 401, cuerpo: "" });
    const e = await sin.tickets.ticket().catch((x: unknown) => x);
    expect(e).not.toBeInstanceOf(SesionRechazada);
    expect((e as Error).message).toBe(MENSAJE_SIN_SESION);
    const atada = servidor({ status: 403, cuerpo: '{"kind":"identity_not_bound"}' });
    const t = await atada.tickets.ticket().catch((x: unknown) => x);
    expect(t).toBeInstanceOf(SesionRechazada);
    expect((t as SesionRechazada).tipo).toBe("identity_not_bound");
    // Otro estado del servidor (502: el demonio no contestó), un error que se reconecta.
    const caido = servidor({ status: 502, cuerpo: "" });
    const c = await caido.tickets.ticket().catch((x: unknown) => x);
    expect(c).not.toBeInstanceOf(SesionRechazada);
    expect((c as Error).message).toBe("/ws/ticket: 502");
  });

  it("429 al pedir el ticket (el tope por persona): TicketThrottled, que se reintenta; otro estado, no (#28)", async () => {
    const lleno = servidor({ status: 429, cuerpo: '{"error":"rate_limited"}' });
    const e = await lleno.tickets.ticket().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(TicketThrottled);
    expect(e).not.toBeInstanceOf(SesionRechazada);
    expect((e as Error).message).toBe("/ws/ticket: 429 rate_limited");
    for (const status of [401, 403, 502, 503]) {
      const otro = servidor({ status, cuerpo: "" });
      expect(await otro.tickets.ticket().catch((x: unknown) => x)).not.toBeInstanceOf(
        TicketThrottled,
      );
    }
  });

  it("session/renew_needed: session/renew con un ticket nuevo del servidor, nunca un token", async () => {
    const { pedidos, tickets } = servidor();
    const sockets: WsFalso[] = [];
    const abriendo = conexionC({
      url: "wss://editor.example/ws",
      tickets,
      crearWebSocket: (u, p) => {
        const ws = new WsFalso(u, p);
        sockets.push(ws);
        return ws;
      },
      plazoSaludoMs: 200,
    });
    await vi.waitFor(() => {
      expect(sockets).toHaveLength(1);
    });
    const ws = sockets[0] as WsFalso;
    expect(ws.url).toBe("wss://editor.example/ws");
    expect(ws.protocolos).toEqual(["mae.v1", `mae.ticket.${"1".repeat(43)}`]);
    ws.abrir();
    ws.llega(SALUDO);
    await abriendo;
    ws.llega({ jsonrpc: "2.0", method: "session/renew_needed", params: {} });
    await vi.waitFor(() => {
      expect(ws.enviados).toHaveLength(1);
    });
    expect(JSON.parse(ws.enviados[0] ?? "")).toEqual({
      jsonrpc: "2.0",
      id: "r-1",
      method: "session/renew",
      params: { ticket: "2".repeat(43) },
    });
    expect(pedidos).toHaveLength(2);
  });
});
