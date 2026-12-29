// SPDX-License-Identifier: GPL-3.0-or-later
// El registro de actividad del servidor (src/servicio/bff/registro.ts;
// docs/despliegue.org): cada evento con sus campos exactos para lo que lo provoca, una línea JSON por
// evento y de una sola escritura, X-Forwarded-For solo con la opción, y que ninguna línea lleva nunca
// la cookie, el id de la sesión, un token, un ticket ni una consulta. Contra el proveedor de mentira y
// un demonio de prueba (páginas, /identity/bind, /ws/ticket y /ws). Y que el registro no tumba ni para
// al servidor (la salida que falla o no lee) ni se deja llenar sin entrar (el tope por dirección).
import { createHash, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  createServer,
  request,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
} from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { DE_PAGINA } from "../../src/servicio/bff/cabeceras.ts";
import {
  ANONIMAS_POR_VENTANA,
  crearRegistro,
  dichoDemonio,
  huellaSesion,
  ipDe,
  MAX_DIRECCIONES,
  MAX_NOMBRE,
  salidaAcotada,
  SIN_RESPUESTA,
  TOPE_COLA_BYTES,
  VENTANA_ANONIMAS_MS,
  type DichoDemonio,
  type Evento,
  type TipoDeActo,
} from "../../src/servicio/bff/registro.ts";
import { MAX_POR_PERSONA as MAX_WS_POR_PERSONA } from "../../src/servicio/bff/ws.ts";
import { crearServidor } from "../../src/servicio/bff/servidor.ts";
import type { Quien } from "../../src/editor/oidc.ts";
import { COOKIE_ENTRADA, COOKIE_SESION } from "../../src/servicio/sesion/rutas.ts";
import {
  ENTRADA_MS,
  INACTIVA_MS,
  MAX_POR_PERSONA,
  MAXIMA_MS,
  type Sesiones,
} from "../../src/servicio/sesion/sesiones.ts";
import { veces } from "../comun/casos.ts";
import { CONFIG, Proveedor } from "../comun/proveedor-oidc.ts";

const SECRETO = randomBytes(24).toString("base64url");
const ORIGEN = "https://servidor.example";
const VERSION = "v-prueba";
/** Los campos de toda línea, en su orden. */
const CAMPOS = [
  "ts",
  "servicio",
  "version",
  "evento",
  "iss",
  "sub",
  "nombre",
  "sesion",
  "kb",
  "objeto",
  "resultado",
  "estado",
  "ip",
  "demonio",
  "sesion_demonio",
];

/** El id de sesión que dice el demonio de prueba (ADR-120 de MAE), y el de una conexión /ws. */
const ID_DEMONIO = "abcdefghijklmnopqrstuvwx23";
const ID_CONEXION = "zyxwvutsrqponmlkjihgfedc76";
/** Lo que dice una línea de algo que el demonio contestó con su id. */
const CONTESTO = { demonio: "contesto", sesion_demonio: ID_DEMONIO };

/** Una petición de mentira: solo lo que mira ipDe. */
const peticion = (remota: string, xff?: string | string[]): IncomingMessage =>
  ({
    socket: { remoteAddress: remota },
    headers: xff === undefined ? {} : { "x-forwarded-for": xff },
  }) as unknown as IncomingMessage;

const PERSONA: Quien = { sub: "sujeto-1", usuario: "usuario1", nombre: "Usuario 1", grupos: ["g"] };

describe("el registro (registro.ts)", () => {
  function registro(proxies = 0) {
    const escritas: string[] = [];
    const r = crearRegistro({
      version: VERSION,
      proxies,
      emisor: "https://idp.example/",
      escribir: (l) => escritas.push(l),
      ahora: () => Date.UTC(2026, 11, 3, 10, 15, 2, 123),
    });
    return { r, escritas };
  }

  it("una escritura por evento: una línea entera, JSON, con los campos en su orden", () => {
    const { r, escritas } = registro();
    r.anotar({
      evento: "entrada",
      req: peticion("10.0.0.9"),
      sesion: "id-de-la-sesion",
      quien: PERSONA,
      resultado: "ok",
      estado: 200,
    });
    expect(escritas).toHaveLength(1);
    const l = escritas[0] ?? "";
    expect(l.endsWith("\n")).toBe(true);
    expect(l.indexOf("\n")).toBe(l.length - 1);
    const o = JSON.parse(l) as Record<string, unknown>;
    expect(Object.keys(o)).toEqual(CAMPOS);
    expect(o).toStrictEqual({
      ts: "2026-12-03T10:15:02.123Z",
      servicio: "mae-web",
      version: VERSION,
      evento: "entrada",
      iss: "https://idp.example/",
      sub: "sujeto-1",
      nombre: "usuario1",
      sesion: createHash("sha256").update("id-de-la-sesion").digest("hex").slice(0, 16),
      kb: null,
      objeto: null,
      resultado: "ok",
      estado: 200,
      ip: "10.0.0.9",
      demonio: null,
      sesion_demonio: null,
    });
  });

  it("la sesión, solo por su huella (16 cifras de SHA-256): nunca el id", () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 64 }), (id) => {
        const { r, escritas } = registro();
        r.anotar({ evento: "salida", sesion: id, quien: PERSONA });
        const o = JSON.parse(escritas[0] ?? "") as Record<string, unknown>;
        expect(o["sesion"]).toBe(huellaSesion(id));
        expect(o["sesion"]).toMatch(/^[0-9a-f]{16}$/);
      }),
    );
    const id = randomBytes(32).toString("base64url");
    const { r, escritas } = registro();
    r.anotar({ evento: "salida", sesion: id, quien: PERSONA });
    expect(escritas[0]).not.toContain(id);
  });

  it("lo que traiga el evento además de sus campos no pasa", () => {
    const { r, escritas } = registro();
    const token = `token-${randomBytes(8).toString("hex")}`;
    r.anotar({
      evento: "lectura",
      kb: "k",
      objeto: "n",
      pagina: "nodo",
      quien: { ...PERSONA, token } as Quien,
      token,
      cookie: token,
      url: `/kb/k/n?${token}`,
    } as unknown as Evento);
    expect(escritas[0]).not.toContain(token);
    expect(Object.keys(JSON.parse(escritas[0] ?? "") as object)).toEqual([...CAMPOS, "pagina"]);
  });

  it("cada evento, con sus campos de más: y nada más", () => {
    const { r, escritas } = registro();
    const casos: [Evento, Record<string, unknown>][] = [
      [{ evento: "entrada_fallida", motivo: "token" }, { motivo: "token" }],
      [{ evento: "sesion_caducada", motivo: "maximo" }, { motivo: "maximo" }],
      [{ evento: "lectura", kb: "k", objeto: null, pagina: "portada" }, { pagina: "portada" }],
      [{ evento: "edicion_conexion", fase: "abierta" }, { fase: "abierta" }],
      [
        { evento: "edicion_conexion", fase: "cerrada", duracionMs: 1234.4 },
        { fase: "cerrada", duracion_ms: 1234 },
      ],
      [
        { evento: "acto", acto: "approve", kb: "k", objeto: "r1", idActo: "a-1" },
        { acto: "approve", id_acto: "a-1", tipo: null },
      ],
      [
        {
          evento: "acto",
          acto: "approve",
          kb: "k",
          objeto: "r1",
          idActo: null,
          tipo: "mfa_required" as TipoDeActo,
        },
        { acto: "approve", id_acto: null, tipo: "mfa_required" },
      ],
      [{ evento: "vinculacion" }, {}],
      [{ evento: "edicion_ticket" }, {}],
      [{ evento: "edicion_conexion", fase: "rechazada" }, { fase: "rechazada" }],
      [{ evento: "renovacion_fallida", motivo: "error" }, { motivo: "error" }],
    ];
    for (const [e, extra] of casos) {
      escritas.length = 0;
      r.anotar(e);
      const o = JSON.parse(escritas[0] ?? "") as Record<string, unknown>;
      expect(Object.keys(o)).toEqual([...CAMPOS, ...Object.keys(extra)]);
      for (const [k, v] of Object.entries(extra)) expect(o[k]).toBe(v);
      // Sin quién: ni emisor, ni sujeto, ni nombre.
      expect([o["iss"], o["sub"], o["nombre"]]).toEqual([null, null, null]);
    }
  });

  it("una línea es una línea: ni \\n, ni \\r, ni U+2028/U+2029 sin escapar; el nombre, con tope", () => {
    fc.assert(
      fc.property(fc.string({ unit: "binary", maxLength: 300 }), (usuario) => {
        const { r, escritas } = registro();
        r.anotar({ evento: "entrada", quien: { ...PERSONA, usuario } });
        const l = escritas[0] ?? "";
        expect(l.slice(0, -1)).not.toMatch(/[\n\r\u2028\u2029]/);
        const o = JSON.parse(l) as Record<string, unknown>;
        expect(o["nombre"]).toBe(usuario.slice(0, MAX_NOMBRE));
      }),
    );
  });

  it("por omisión, a la salida estándar: una sola llamada a write por línea", () => {
    const w = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      const r = crearRegistro({ version: VERSION, proxies: 0, emisor: "https://idp.example/" });
      r.anotar({ evento: "salida", quien: PERSONA, sesion: "s" });
      r.anotar({ evento: "entrada", quien: PERSONA, sesion: "s" });
      expect(w).toHaveBeenCalledTimes(2);
      for (const [arg] of w.mock.calls) {
        expect(typeof arg).toBe("string");
        expect((arg as string).endsWith("}\n")).toBe(true);
      }
    } finally {
      w.mockRestore();
    }
  });

  it("si no se puede escribir, la petición sigue (y se dice al de errores, sin el evento)", () => {
    const e = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const r = crearRegistro({
        version: VERSION,
        proxies: 0,
        emisor: "https://idp.example/",
        escribir: () => {
          throw new Error("EPIPE");
        },
      });
      expect(() => {
        r.anotar({ evento: "salida", quien: PERSONA, sesion: "id-secreto" });
      }).not.toThrow();
      expect(e).toHaveBeenCalledWith("registro: no se pudo escribir: Error");
      expect(JSON.stringify(e.mock.calls)).not.toContain("id-secreto");
    } finally {
      e.mockRestore();
    }
  });
});

describe("el registro no tumba ni para al servidor (salidaAcotada)", () => {
  const OPC = { version: VERSION, proxies: 0, emisor: "https://idp.example/", ahora: () => 0 };
  const LECTURA: Evento = {
    evento: "lectura",
    kb: "k",
    objeto: "n",
    pagina: "nodo",
    quien: PERSONA,
    sesion: "id-secreto",
    req: peticion("10.0.0.9"),
    resultado: "ok",
    estado: 200,
  };
  /** Un flujo de mentira: lo que mira salidaAcotada. */
  class Flujo extends EventEmitter {
    escrito: string[] = [];
    writableLength = 0;
    destroyed = false;
    /** Si quien lee no lee: lo escrito se queda en la cola. */
    atascado = false;
    write(l: string): boolean {
      this.escrito.push(l);
      if (this.atascado) this.writableLength += Buffer.byteLength(l);
      return !this.atascado;
    }
  }

  it("una escritura que lanza: la línea se pierde y se cuenta, la petición sigue; un aviso por racha, sin el evento", () => {
    const avisos: string[] = [];
    let lanzar = true;
    const r = crearRegistro({
      ...OPC,
      escribir: () => {
        if (lanzar) throw new Error("EPIPE");
        return true;
      },
      avisar: (l) => avisos.push(l),
    });
    for (let i = 0; i < 3; i++)
      expect(() => {
        r.anotar(LECTURA);
      }).not.toThrow();
    expect(r.perdidas).toBe(3);
    expect(avisos).toEqual(["registro: no se pudo escribir: Error"]);
    r.repasar();
    expect(avisos.at(-1)).toBe("registro: líneas perdidas: 3 (3 desde el arranque)");
    r.repasar();
    expect(avisos).toHaveLength(2);
    lanzar = false;
    r.anotar(LECTURA);
    expect(r.perdidas).toBe(3);
    expect(JSON.stringify(avisos)).not.toContain("id-secreto");
  });

  it("la salida emite «error» (EPIPE: quien leía se fue): no tumba el proceso, y desde entonces todo se pierde y se cuenta", () => {
    const d = new Flujo();
    const avisos: string[] = [];
    const avisar = (l: string) => avisos.push(l);
    const r = crearRegistro({
      ...OPC,
      escribir: salidaAcotada(d, TOPE_COLA_BYTES, avisar),
      avisar,
    });
    r.anotar(LECTURA);
    expect(d.escrito).toHaveLength(1);
    // Sin oyente, un «error» de un EventEmitter se lanza: el proceso caería.
    expect(() =>
      d.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" })),
    ).not.toThrow();
    expect(avisos).toEqual(["registro: la salida falló (EPIPE): las líneas se pierden"]);
    r.anotar(LECTURA);
    r.anotar(LECTURA);
    expect(d.escrito).toHaveLength(1);
    expect(r.perdidas).toBe(2);
    // Un flujo ya destruido, igual.
    const d2 = new Flujo();
    d2.destroyed = true;
    expect(salidaAcotada(d2)("x\n")).toBe(false);
    expect(d2.escrito).toEqual([]);
  });

  it("quien lee no lee (write devuelve false): la cola no pasa de TOPE_COLA_BYTES, que aguanta un golpe de 2000 líneas; lo de más se pierde y se dice; al vaciarse, sigue", () => {
    const d = new Flujo();
    d.atascado = true;
    const avisos: string[] = [];
    const r = crearRegistro({ ...OPC, escribir: salidaAcotada(d), avisar: (l) => avisos.push(l) });
    const N = 6000;
    for (let i = 0; i < N; i++) r.anotar(LECTURA);
    expect(d.writableLength).toBeLessThanOrEqual(TOPE_COLA_BYTES);
    // El tope es para un recogedor parado, no para uno que se retrasa: un golpe de líneas cabe.
    expect(d.escrito.length).toBeGreaterThanOrEqual(2000);
    expect(d.escrito.length).toBeLessThan(N);
    const perdidas = N - d.escrito.length;
    expect(r.perdidas).toBe(perdidas);
    r.repasar();
    expect(avisos).toEqual([
      `registro: líneas perdidas: ${String(perdidas)} (${String(perdidas)} desde el arranque)`,
    ]);
    // Se vacía: las líneas vuelven a salir.
    d.writableLength = 0;
    const antes = d.escrito.length;
    r.anotar(LECTURA);
    expect(d.escrito).toHaveLength(antes + 1);
    expect(r.perdidas).toBe(perdidas);
  });

  it("por omisión, la salida estándar, con la misma cola acotada", () => {
    const w = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    Object.defineProperty(process.stdout, "writableLength", {
      configurable: true,
      get: () => TOPE_COLA_BYTES,
    });
    try {
      const r = crearRegistro({ version: VERSION, proxies: 0, emisor: "https://idp.example/" });
      r.anotar(LECTURA);
      expect(w).not.toHaveBeenCalled();
      expect(r.perdidas).toBe(1);
    } finally {
      delete (process.stdout as unknown as Record<string, unknown>)["writableLength"];
      w.mockRestore();
    }
  });
});

describe("las líneas sin persona, con tope por dirección", () => {
  const sinPersona = (ip: string): Evento => ({
    evento: "entrada_fallida",
    motivo: "sin_entrada",
    req: peticion(ip),
    resultado: "denegado",
    estado: 400,
  });
  function registro() {
    const reloj = { t: Date.UTC(2026, 11, 3) };
    const escritas: string[] = [];
    const r = crearRegistro({
      version: VERSION,
      proxies: 0,
      emisor: "https://idp.example/",
      escribir: (l) => escritas.push(l),
      ahora: () => reloj.t,
    });
    const leidasR = () => escritas.map((l) => JSON.parse(l) as Record<string, unknown>);
    const omitidas = () => leidasR().filter((o) => o["evento"] === "lineas_omitidas");
    return { r, escritas, reloj, leidasR, omitidas };
  }

  it("como mucho ANONIMAS_POR_VENTANA por dirección y ventana; las de más, en una sola línea con la cuenta", () => {
    const { r, escritas, reloj, leidasR, omitidas } = registro();
    const A = "198.51.100.1";
    for (let i = 0; i < ANONIMAS_POR_VENTANA + 10; i++) r.anotar(sinPersona(A));
    expect(escritas).toHaveLength(ANONIMAS_POR_VENTANA);
    // Otra dirección, la suya; con persona, sin tope.
    r.anotar(sinPersona("198.51.100.2"));
    r.anotar({ evento: "entrada", quien: PERSONA, req: peticion(A), resultado: "ok", estado: 200 });
    expect(escritas).toHaveLength(ANONIMAS_POR_VENTANA + 2);
    reloj.t += VENTANA_ANONIMAS_MS - 1;
    r.anotar(sinPersona(A));
    expect(escritas).toHaveLength(ANONIMAS_POR_VENTANA + 2);
    // Acaba la ventana: primero el resumen, después la línea.
    reloj.t += 1;
    r.anotar(sinPersona(A));
    const [resumen, siguiente] = leidasR().slice(-2);
    expect(Object.keys(resumen ?? {})).toEqual([...CAMPOS, "omitidas", "eventos"]);
    expect(resumen).toStrictEqual({
      ts: new Date(reloj.t).toISOString(),
      servicio: "mae-web",
      version: VERSION,
      evento: "lineas_omitidas",
      iss: null,
      sub: null,
      nombre: null,
      sesion: null,
      kb: null,
      objeto: null,
      resultado: null,
      estado: null,
      ip: A,
      demonio: null,
      sesion_demonio: null,
      omitidas: 11,
      // Cuáles: aquí, todas intentos de entrar.
      eventos: { entrada_fallida: 11 },
    });
    expect(siguiente?.["evento"]).toBe("entrada_fallida");
    // Una ventana que acaba sin más líneas: su resumen, al repasar (cada minuto).
    const C = "198.51.100.3";
    for (let i = 0; i < ANONIMAS_POR_VENTANA + 5; i++) r.anotar(sinPersona(C));
    r.repasar();
    expect(omitidas()).toHaveLength(1);
    reloj.t += VENTANA_ANONIMAS_MS;
    r.repasar();
    expect(omitidas().map((o) => [o["ip"], o["omitidas"]])).toEqual([
      [A, 11],
      [C, 5],
    ]);
    // Y al parar, todas, acabadas o no.
    const D = "198.51.100.4";
    for (let i = 0; i < ANONIMAS_POR_VENTANA + 2; i++) r.anotar(sinPersona(D));
    r.repasar(true);
    expect(omitidas().map((o) => [o["ip"], o["omitidas"]])).toEqual([
      [A, 11],
      [C, 5],
      [D, 2],
    ]);
  });

  it("con más de MAX_DIRECCIONES direcciones a la vez, las nuevas cuentan juntas (ip null): la memoria no crece sin fin", () => {
    const { r, escritas, omitidas } = registro();
    const ip = (i: number) =>
      `10.${String((i >> 16) & 255)}.${String((i >> 8) & 255)}.${String(i & 255)}`;
    for (let i = 0; i < MAX_DIRECCIONES; i++) r.anotar(sinPersona(ip(i)));
    expect(escritas).toHaveLength(MAX_DIRECCIONES);
    for (let i = 0; i < ANONIMAS_POR_VENTANA + 3; i++)
      r.anotar(sinPersona(ip(MAX_DIRECCIONES + i)));
    expect(escritas).toHaveLength(MAX_DIRECCIONES + ANONIMAS_POR_VENTANA);
    r.repasar(true);
    expect(omitidas().map((o) => [o["ip"], o["omitidas"]])).toEqual([[null, 3]]);
  });
});

describe("el id de sesión del demonio (dichoDemonio; ADR-120 de MAE)", () => {
  it("con su forma (26 de base32 en minúsculas), tal cual; de node:http y de fetch", () => {
    expect(dichoDemonio({ "mae-activity-session": ID_DEMONIO })).toEqual({
      contesto: true,
      sesion: ID_DEMONIO,
    });
    expect(dichoDemonio(new Headers({ "Mae-Activity-Session": ID_DEMONIO }))).toEqual({
      contesto: true,
      sesion: ID_DEMONIO,
    });
  });

  it("sin ella, repetida o con otra forma: contestó, sin id (nunca un valor que no la tenga)", () => {
    for (const v of [
      undefined,
      "",
      ID_DEMONIO.slice(1),
      `${ID_DEMONIO}a`,
      ID_DEMONIO.toUpperCase(),
      `${ID_DEMONIO.slice(2)}====`,
      `${ID_DEMONIO.slice(1)}0`,
      `${ID_DEMONIO.slice(1)}8`,
      `${ID_DEMONIO}, ${ID_DEMONIO}`,
      ` ${ID_DEMONIO.slice(1)}`,
      `${ID_DEMONIO.slice(1)}\n`,
    ]) {
      const c: IncomingHttpHeaders = v === undefined ? {} : { "mae-activity-session": v };
      expect(dichoDemonio(c), String(v)).toEqual({ contesto: true, sesion: null });
    }
    const h = new Headers();
    h.append("Mae-Activity-Session", ID_DEMONIO);
    h.append("Mae-Activity-Session", ID_CONEXION);
    expect(dichoDemonio(h)).toEqual({ contesto: true, sesion: null });
  });

  it("en la línea: null si no se le pasó nada; sin_respuesta; contesto, con su id o null", () => {
    const escritas: string[] = [];
    const r = crearRegistro({
      version: VERSION,
      proxies: 0,
      emisor: "https://idp.example/",
      escribir: (l) => escritas.push(l),
    });
    const dichos: (DichoDemonio | null | undefined)[] = [
      undefined,
      null,
      SIN_RESPUESTA,
      { contesto: true, sesion: null },
      { contesto: true, sesion: ID_DEMONIO },
    ];
    for (const demonio of dichos)
      r.anotar(
        demonio === undefined
          ? { evento: "vinculacion", quien: PERSONA }
          : { evento: "vinculacion", quien: PERSONA, demonio },
      );
    expect(
      escritas.map((l) => {
        const o = JSON.parse(l) as Record<string, unknown>;
        return [o["demonio"], o["sesion_demonio"]];
      }),
    ).toEqual([
      [null, null],
      [null, null],
      ["sin_respuesta", null],
      ["contesto", null],
      ["contesto", ID_DEMONIO],
    ]);
  });
});

describe("la dirección del cliente (ipDe)", () => {
  it("sin proxy de confianza, la del socket: X-Forwarded-For no se mira", () => {
    fc.assert(
      fc.property(
        fc.option(fc.oneof(fc.ipV4(), fc.ipV6(), fc.string()), { nil: undefined }),
        (xff) => {
          expect(ipDe(peticion("10.0.0.9", xff), 0)).toBe("10.0.0.9");
        },
      ),
    );
  });

  it("con N proxies, la N-ésima por la derecha: la que escribió el proxy, no lo que mandó el cliente", () => {
    fc.assert(
      fc.property(
        fc.array(fc.oneof(fc.ipV4(), fc.string()), { maxLength: 4 }),
        fc.array(fc.oneof(fc.ipV4(), fc.ipV6()), { minLength: 1, maxLength: 4 }),
        (delCliente, deLosProxies) => {
          // Lo que mandó el cliente, sin comas (si no, serían más saltos), y lo que añadió cada proxy.
          const cliente = delCliente.map((s) => s.replace(/,/g, ""));
          const xff = [...cliente, ...deLosProxies].join(", ");
          expect(ipDe(peticion("10.0.0.9", xff), deLosProxies.length)).toBe(deLosProxies[0]);
        },
      ),
    );
  });

  it("cabeceras repetidas (Node las junta), menos saltos que proxies, o algo que no es una IP: null", () => {
    expect(ipDe(peticion("10.0.0.9", "198.51.100.1, 203.0.113.7"), 1)).toBe("203.0.113.7");
    expect(ipDe(peticion("10.0.0.9", "198.51.100.1, 203.0.113.7"), 2)).toBe("198.51.100.1");
    expect(ipDe(peticion("10.0.0.9", "198.51.100.1, 203.0.113.7"), 3)).toBeNull();
    expect(ipDe(peticion("10.0.0.9"), 1)).toBeNull();
    expect(ipDe(peticion("10.0.0.9", "1.2.3.4, no-es-una-ip"), 1)).toBeNull();
    expect(ipDe(peticion("10.0.0.9", "1.2.3.4, 5.6.7.8:443"), 1)).toBeNull();
  });
});

// --- El servidor entero: cada evento con lo que lo provoca. ---

interface Montado {
  servidor: Server;
  cerrar: () => void;
  demonio: Server;
  /** Cuántas peticiones le llegaron al demonio de prueba. */
  llegadas: { n: number };
  sesiones: Sesiones;
  p: Proveedor;
  puerto: number;
  lineas: string[];
  /** Lo que contesta el demonio a una página. */
  pagina: { modo: "ok" | "no" | "grupo" | "401" | "mal" | "revision" | "ajena" };
  /** El estado de /identity/bind en el demonio. */
  bind: { estado: number };
  tickets: Set<string>;
  /**
   * Lo que contesta el demonio a /ws/ticket (200: un ticket). Con `llegada` y `espera`: avisa al
   * pedírselo y no lo da hasta que se cumple.
   */
  ticketDemonio: { estado: number; llegada?: () => void; espera?: Promise<void> };
  /** Lo que contesta el demonio a la subida: el estado, o cortar sin contestar. */
  subidaDemonio: { modo: "ok" | "cortar" | number };
  cuentasFinales: () => void;
  /** Las líneas de estado del registro (avisar). */
  avisos: string[];
  /** Todo lo que no puede salir nunca en una línea. */
  secretos: Set<string>;
  /** El id que dice el demonio de prueba en sus respuestas (null: ninguno). */
  idDemonio: { valor: string | null };
  esperar: (evento: string, n?: number) => Promise<void>;
}
let montados: Montado[] = [];

async function montar(
  o: {
    proxies?: number;
    perder?: boolean;
    sinEditor?: boolean;
    contacto?: string;
    esperaAlta?: number;
  } = {},
): Promise<Montado> {
  const p = new Proveedor();
  p.secreto = SECRETO;
  p.vuelta = `${ORIGEN}/_/vuelta`;
  const lineas: string[] = [];
  const esperas: { evento: string; n: number; ok: () => void }[] = [];
  const cuenta = (evento: string) =>
    lineas.filter((l) => (JSON.parse(l) as { evento: string }).evento === evento).length;
  const pagina: Montado["pagina"] = { modo: "ok" };
  const bind = { estado: 200 };
  const tickets = new Set<string>();
  const ticketDemonio: Montado["ticketDemonio"] = { estado: 200 };
  const subidaDemonio: Montado["subidaDemonio"] = { modo: "ok" };
  const avisos: string[] = [];
  const secretos = new Set<string>([SECRETO]);
  const idDemonio: Montado["idDemonio"] = { valor: ID_DEMONIO };
  const llegadas = { n: 0 };
  const demonio = createServer((req, res) => {
    llegadas.n++;
    // Como el demonio: su id en toda respuesta a un token que validó, nunca en un 401.
    const escribir = res.writeHead.bind(res);
    res.writeHead = (estado: number, ...resto: unknown[]) => {
      if (estado !== 401 && idDemonio.valor !== null)
        res.setHeader("Mae-Activity-Session", idDemonio.valor);
      return (escribir as (...a: unknown[]) => typeof res)(estado, ...resto);
    };
    // 0: el demonio no contesta (corta la conexión).
    if (req.method === "POST" && req.url === "/ws/ticket" && ticketDemonio.estado === 0) {
      req.socket.destroy();
      return;
    }
    if (req.method === "POST" && req.url === "/ws/ticket" && ticketDemonio.estado !== 200) {
      res.writeHead(ticketDemonio.estado, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ kind: "identity_not_bound" }));
      return;
    }
    if (req.method === "POST" && req.url === "/ws/ticket") {
      const t = randomBytes(32).toString("base64url");
      tickets.add(t);
      secretos.add(t);
      ticketDemonio.llegada?.();
      void (ticketDemonio.espera ?? Promise.resolve()).then(() => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ticket: t, expires_in: 30 }));
      });
      return;
    }
    if (req.method === "POST" && req.url === "/identity/unbind") {
      req.resume();
      res.writeHead(bind.estado, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify(bind.estado === 200 ? { unbound: "x", revoked: true } : { kind: "no" }),
      );
      return;
    }
    if (req.method === "GET" && req.url === "/identity/binding") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ fingerprint: "x" }));
      return;
    }
    if (req.method === "POST" && req.url === "/identity/bind") {
      req.resume();
      res.writeHead(bind.estado, { "Content-Type": "application/json" });
      res.end(JSON.stringify(bind.estado === 200 ? { bound: true } : { kind: "no" }));
      return;
    }
    const json = (req.url ?? "").endsWith("/explorer.json");
    switch (pagina.modo) {
      case "ok":
        res.writeHead(200, {
          ...DE_PAGINA,
          "Content-Type": json ? "application/json" : "text/html",
        });
        res.end(json ? "{}" : "<main>página</main>");
        return;
      case "no":
        res.writeHead(404, { ...DE_PAGINA, "Content-Type": "text/html" });
        res.end("no");
        return;
      // Una KB con la revisión encendida: el sitio, «no existe»; my_kbs la dice con review_enabled.
      case "revision":
        if (req.method === "POST" && req.url === "/") {
          req.resume();
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: { kbs: [{ kb_id: "k", role: "viewer", review_enabled: true }] },
            }),
          );
          return;
        }
        res.writeHead(404, { ...DE_PAGINA, "Content-Type": "text/html" });
        res.end("no");
        return;
      // Una KB de la que la persona no es: el sitio, «no existe»; my_kbs, sin ninguna KB.
      case "ajena":
        if (req.method === "POST" && req.url === "/") {
          req.resume();
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { kbs: [] } }));
          return;
        }
        res.writeHead(404, { ...DE_PAGINA, "Content-Type": "text/html" });
        res.end("no");
        return;
      case "grupo":
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "insufficient_scope", kind: "group_required" }));
        return;
      case "401":
        res.writeHead(401).end();
        return;
      case "mal":
        res.writeHead(500).end();
        return;
    }
  });
  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols: (ps) => (ps.has("mae.v1") ? "mae.v1" : false),
  });
  // La subida lleva el id de la conexión (el de sus eventos), no el del ticket.
  wss.on("headers", (h) => {
    h.push(`Mae-Activity-Session: ${ID_CONEXION}`);
  });
  demonio.on("upgrade", (req: IncomingMessage, socket: Duplex, cabeza: Buffer) => {
    if (subidaDemonio.modo === "cortar") {
      socket.destroy();
      return;
    }
    if (typeof subidaDemonio.modo === "number") {
      socket.end(
        `HTTP/1.1 ${String(subidaDemonio.modo)} No\r\nMae-Activity-Session: ${ID_DEMONIO}\r\n` +
          "Content-Length: 0\r\n\r\n",
      );
      return;
    }
    const t = (req.headers["sec-websocket-protocol"] ?? "")
      .split(",")
      .map((s) => s.trim())
      .find((s) => s.startsWith("mae.ticket."))
      ?.slice("mae.ticket.".length);
    if (t === undefined || !tickets.delete(t)) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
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
    ...(o.sinEditor === true ? {} : { editor: { origenes: [ORIGEN] } }),
    ...(o.contacto === undefined ? {} : { contactoAcceso: o.contacto }),
    ...(o.esperaAlta === undefined ? {} : { esperaAltaMin: o.esperaAlta }),
    registro: {
      version: VERSION,
      proxies: o.proxies ?? 0,
      avisar: (l) => avisos.push(l),
      escribir: (l) => {
        if (o.perder === true) return false;
        lineas.push(l);
        for (const e of [...esperas])
          if (cuenta(e.evento) >= e.n) {
            esperas.splice(esperas.indexOf(e), 1);
            e.ok();
          }
        return true;
      },
      ahora: () => p.ahora,
    },
  });
  await new Promise<void>((ok) => s.servidor.listen(0, "127.0.0.1", ok));
  const m: Montado = {
    servidor: s.servidor,
    cerrar: s.cerrar,
    cuentasFinales: s.cuentasFinales,
    demonio,
    llegadas,
    sesiones: s.sesiones,
    p,
    puerto: (s.servidor.address() as AddressInfo).port,
    lineas,
    pagina,
    bind,
    tickets,
    ticketDemonio,
    subidaDemonio,
    avisos,
    secretos,
    idDemonio,
    esperar: (evento, n = 1) =>
      new Promise((ok) => {
        if (cuenta(evento) >= n) ok();
        else esperas.push({ evento, n, ok });
      }),
  };
  montados.push(m);
  return m;
}
async function desmontar(m: Montado): Promise<void> {
  montados = montados.filter((x) => x !== m);
  const cerrado = new Promise((ok) => m.servidor.once("close", ok));
  m.cerrar();
  m.servidor.closeAllConnections();
  await cerrado;
  m.demonio.closeAllConnections();
  await new Promise((ok) => m.demonio.close(ok));
}
afterEach(async () => {
  for (const m of [...montados]) await desmontar(m);
});

interface Respuesta {
  estado: number;
  headers: IncomingHttpHeaders;
  cuerpo: string;
}
function pedir(
  m: Montado,
  ruta: string,
  o: { metodo?: string; headers?: Record<string, string>; cuerpo?: string } = {},
): Promise<Respuesta> {
  return new Promise((ok, mal) => {
    const q = request(
      {
        host: "127.0.0.1",
        port: m.puerto,
        path: ruta,
        method: o.metodo ?? "GET",
        headers: o.headers,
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
    q.end(o.cuerpo);
  });
}
const cookieDe = (r: Respuesta, nombre: string): string =>
  (r.headers["set-cookie"] ?? [])
    .find((l) => l.startsWith(`${nombre}=`))
    ?.split(";")[0]
    ?.slice(nombre.length + 1) ?? "";

/** Empieza una entrada: la cookie de entrada y lo que da el proveedor (code y state). */
async function empezar(m: Montado, xff?: string) {
  const e = await pedir(
    m,
    "/_/entrar",
    xff === undefined ? {} : { headers: { "X-Forwarded-For": xff } },
  );
  const entrada = cookieDe(e, COOKIE_ENTRADA);
  const { code, state } = m.p.autorizar(e.headers.location ?? "");
  for (const s of [entrada, code, state]) if (s !== "") m.secretos.add(s);
  return { entrada, code, state };
}

/** Entra de punta a punta; el id de la sesión (el valor de su cookie). */
async function entrar(m: Montado, xff?: string): Promise<string> {
  const { entrada, code, state } = await empezar(m, xff);
  const v = await pedir(m, `/_/vuelta?code=${code}&state=${state}`, {
    headers: {
      Cookie: `${COOKIE_ENTRADA}=${entrada}`,
      ...(xff === undefined ? {} : { "X-Forwarded-For": xff }),
    },
  });
  expect(v.estado).toBe(200);
  const id = cookieDe(v, COOKIE_SESION);
  expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
  m.secretos.add(id);
  return id;
}
const conSesion = (id: string) => ({ Cookie: `${COOKIE_SESION}=${id}` });
/** Las cabeceras de una petición del editor (/_/…) con la sesión `id`. */
const delEditor = (id: string) => ({
  ...conSesion(id),
  Origin: ORIGEN,
  "X-Mae-Web": "1",
  "Content-Type": "application/json",
});

/** Las líneas, leídas. */
const leidas = (m: Montado) => m.lineas.map((l) => JSON.parse(l) as Record<string, unknown>);
const de = (m: Montado, evento: string) => leidas(m).filter((o) => o["evento"] === evento);

/** La línea esperada: los campos comunes, y los dados. */
function linea(m: Montado, evento: string, campos: Record<string, unknown>) {
  return {
    ts: new Date(m.p.ahora).toISOString(),
    servicio: "mae-web",
    version: VERSION,
    evento,
    iss: null,
    sub: null,
    nombre: null,
    sesion: null,
    kb: null,
    objeto: null,
    resultado: null,
    estado: null,
    ip: null,
    demonio: null,
    sesion_demonio: null,
    ...campos,
  };
}
const persona = (id: string) => ({
  iss: CONFIG.emisor,
  sub: "sujeto-1",
  nombre: "usuario1",
  sesion: huellaSesion(id),
});

describe("la sesión: entrada, entrada_fallida, salida, sesion_caducada, renovacion_fallida", () => {
  it("entrada: quién, la huella de la sesión nueva y la dirección del socket", async () => {
    const m = await montar();
    const id = await entrar(m);
    expect(leidas(m)).toStrictEqual([
      linea(m, "entrada", { ...persona(id), resultado: "ok", estado: 200, ip: "127.0.0.1" }),
    ]);
  });

  it("entrada_fallida: cada motivo, con su palabra fija y nada del proveedor", async () => {
    const m = await montar();
    const fallida = (motivo: string) =>
      linea(m, "entrada_fallida", { motivo, resultado: "denegado", estado: 400, ip: "127.0.0.1" });
    const vuelta = (q: string, entrada?: string) =>
      pedir(
        m,
        `/_/vuelta?${q}`,
        entrada === undefined ? {} : { headers: { Cookie: `${COOKIE_ENTRADA}=${entrada}` } },
      );

    let e = await empezar(m);
    expect((await vuelta(`code=${e.code}&state=${e.state}`)).estado).toBe(400);
    expect(m.lineas.length).toBe(1);
    expect(leidas(m).at(-1)).toStrictEqual(fallida("sin_entrada"));

    expect((await vuelta(`code=${e.code}&state=otro`, e.entrada)).estado).toBe(400);
    expect(leidas(m).at(-1)).toStrictEqual(fallida("otra_vuelta"));

    expect((await vuelta(`error=access_denied&state=${e.state}`, e.entrada)).estado).toBe(400);
    expect(leidas(m).at(-1)).toStrictEqual(fallida("proveedor"));

    e = await empezar(m);
    expect((await vuelta(`code=codigo-falso&state=${e.state}`, e.entrada)).estado).toBe(400);
    expect(leidas(m).at(-1)).toStrictEqual(fallida("token"));

    // Un código con un NUL (authentik contestaría 500): no se canjea; «token», denegado, como cualquier
    // código que no vale.
    e = await empezar(m);
    expect((await vuelta(`code=a%00b&state=${e.state}`, e.entrada)).estado).toBe(400);
    expect(leidas(m).at(-1)).toStrictEqual(fallida("token"));

    // El proveedor que no contesta bien al canje (un 5xx): no es una entrada negada. «error», con 502.
    m.p.errorToken = { estado: 503, error: "temporarily_unavailable" };
    e = await empezar(m);
    expect((await vuelta(`code=${e.code}&state=${e.state}`, e.entrada)).estado).toBe(502);
    expect(leidas(m).at(-1)).toStrictEqual(
      linea(m, "entrada_fallida", {
        motivo: "proveedor_sin_respuesta",
        resultado: "error",
        estado: 502,
        ip: "127.0.0.1",
      }),
    );
    // Y uno que niega el canje (un 4xx): «token», denegado, como siempre.
    m.p.errorToken = { estado: 400, error: "invalid_grant" };
    e = await empezar(m);
    expect((await vuelta(`code=${e.code}&state=${e.state}`, e.entrada)).estado).toBe(400);
    expect(leidas(m).at(-1)).toStrictEqual(fallida("token"));
    m.p.errorToken = undefined;

    e = await empezar(m);
    m.p.ahora += ENTRADA_MS + 1;
    expect((await vuelta(`code=${e.code}&state=${e.state}`, e.entrada)).estado).toBe(400);
    expect(leidas(m).at(-1)).toStrictEqual(fallida("caducada"));

    m.p.amr = ["pwd"];
    e = await empezar(m);
    expect((await vuelta(`code=${e.code}&state=${e.state}`, e.entrada)).estado).toBe(400);
    // Con quién: su token de identidad se comprobó (solo le falta mfa). Sin sesión: no la hay.
    expect(leidas(m).at(-1)).toStrictEqual({
      ...fallida("sin_segundo_factor"),
      iss: CONFIG.emisor,
      sub: "sujeto-1",
      nombre: "usuario1",
    });

    expect(m.lineas).toHaveLength(9);
    expect(m.lineas.join("")).not.toContain("access_denied");
    expect(m.lineas.join("")).not.toContain("temporarily_unavailable");
  });

  it("salida: quién y la huella de la sesión que se cierra", async () => {
    const m = await montar();
    const id = await entrar(m);
    const r = await pedir(m, "/_/", { headers: conSesion(id) });
    const csrf = /name="csrf" value="([A-Za-z0-9_-]{43})"/.exec(r.cuerpo)?.[1] ?? "";
    m.secretos.add(csrf);
    const s = await pedir(m, "/_/salir", {
      metodo: "POST",
      headers: {
        ...conSesion(id),
        "Content-Type": "application/x-www-form-urlencoded",
        Origin: ORIGEN,
      },
      cuerpo: `csrf=${csrf}`,
    });
    expect(s.estado).toBe(200);
    expect(de(m, "salida")).toStrictEqual([
      linea(m, "salida", { ...persona(id), resultado: "ok", estado: 200, ip: "127.0.0.1" }),
    ]);
    // Un intento de salir sin el token anti-CSRF no es una salida: una negada.
    await pedir(m, "/_/salir", { metodo: "POST", headers: conSesion(id) });
    expect(de(m, "salida").filter((o) => o["resultado"] === "ok")).toHaveLength(1);
  });

  it("salida negada (sin el token anti-CSRF, de otro origen, sin sesión, sin POST): una línea, sin quién; la sesión sigue", async () => {
    const m = await montar();
    const id = await entrar(m);
    const r = await pedir(m, "/_/", { headers: conSesion(id) });
    const csrf = /name="csrf" value="([A-Za-z0-9_-]{43})"/.exec(r.cuerpo)?.[1] ?? "";
    m.secretos.add(csrf);
    const formulario = { "Content-Type": "application/x-www-form-urlencoded" };
    for (const [peticion, estado] of [
      [{ metodo: "POST", headers: { ...conSesion(id), ...formulario, Origin: ORIGEN } }, 403],
      [
        {
          metodo: "POST",
          headers: { ...conSesion(id), ...formulario, Origin: "https://otro.example" },
          cuerpo: `csrf=${csrf}`,
        },
        403,
      ],
      [{ metodo: "POST", headers: { ...formulario, Origin: ORIGEN }, cuerpo: `csrf=${csrf}` }, 403],
      [{ metodo: "GET", headers: conSesion(id) }, 405],
    ] as const) {
      m.lineas.length = 0;
      expect((await pedir(m, "/_/salir", peticion)).estado).toBe(estado);
      expect(leidas(m)).toStrictEqual([
        linea(m, "salida", {
          resultado: estado === 405 ? "rechazado" : "denegado",
          estado,
          ip: "127.0.0.1",
        }),
      ]);
    }
    expect(m.sesiones.cuantas).toBe(1);
  });

  it("sesion_caducada por inactividad: la ve la petición siguiente (sin dirección: no la pidió nadie)", async () => {
    const m = await montar();
    const id = await entrar(m);
    m.p.ahora += INACTIVA_MS + 1;
    expect((await pedir(m, "/kb/k/n", { headers: conSesion(id) })).estado).toBe(302);
    expect(de(m, "sesion_caducada")).toStrictEqual([
      linea(m, "sesion_caducada", { ...persona(id), motivo: "inactividad" }),
    ]);
    // Y no hay lectura: no se pidió nada al demonio.
    expect(de(m, "lectura")).toEqual([]);
  });

  it("sesion_caducada por inactividad, también cuando la ve el barrido", async () => {
    const m = await montar();
    const id = await entrar(m);
    m.p.ahora += INACTIVA_MS + 1;
    m.sesiones.barrer();
    expect(de(m, "sesion_caducada")).toStrictEqual([
      linea(m, "sesion_caducada", { ...persona(id), motivo: "inactividad" }),
    ]);
  });

  it("sesion_caducada por las 12 horas, aunque haya actividad", async () => {
    const m = await montar();
    const id = await entrar(m);
    for (let t = 0; t < MAXIMA_MS; t += 10 * 60_000) {
      m.p.ahora += 10 * 60_000;
      m.sesiones.de(id);
    }
    expect(de(m, "sesion_caducada")).toEqual([]);
    m.p.ahora += 10 * 60_000;
    expect(m.sesiones.de(id)).toBeNull();
    expect(de(m, "sesion_caducada")).toStrictEqual([
      linea(m, "sesion_caducada", { ...persona(id), motivo: "maximo" }),
    ]);
  });

  it("sesion_caducada por el tope: la sesión que sale para hacer sitio", async () => {
    const m = await montar();
    const primera = await entrar(m);
    m.p.ahora += 1000;
    for (let i = 1; i < MAX_POR_PERSONA; i++) await entrar(m);
    expect(de(m, "sesion_caducada")).toEqual([]);
    await entrar(m);
    expect(de(m, "sesion_caducada")).toStrictEqual([
      linea(m, "sesion_caducada", { ...persona(primera), motivo: "tope" }),
    ]);
  });

  it("renovacion_fallida: el proveedor ya no renueva, y la sesión se acaba", async () => {
    const m = await montar();
    const id = await entrar(m);
    m.p.ahora += 14 * 60_000;
    m.p.errorToken = { estado: 400, error: "invalid_grant" };
    expect((await pedir(m, "/kb/k/n", { headers: conSesion(id) })).estado).toBe(302);
    expect(de(m, "renovacion_fallida")).toStrictEqual([
      linea(m, "renovacion_fallida", {
        ...persona(id),
        resultado: "denegado",
        motivo: "rechazada",
      }),
    ]);
    expect(m.lineas.join("")).not.toContain("invalid_grant");
    expect(de(m, "lectura")).toEqual([]);
  });

  it("renovacion_fallida sin_segundo_factor: el token renovado ya no trae mfa en amr; la sesión se acaba igual", async () => {
    const m = await montar();
    const id = await entrar(m);
    m.p.ahora += 14 * 60_000;
    // Como quien salió del proveedor y volvió a entrar sin el segundo factor.
    m.p.amr = ["pwd"];
    expect((await pedir(m, "/kb/k/n", { headers: conSesion(id) })).estado).toBe(302);
    expect(de(m, "renovacion_fallida")).toStrictEqual([
      linea(m, "renovacion_fallida", {
        ...persona(id),
        resultado: "denegado",
        motivo: "sin_segundo_factor",
      }),
    ]);
    expect(de(m, "lectura")).toEqual([]);
    // Sin sesión ya: la siguiente, a entrar, y sin otra línea.
    expect((await pedir(m, "/kb/k/n", { headers: conSesion(id) })).estado).toBe(302);
    expect(de(m, "renovacion_fallida")).toHaveLength(1);
  });

  it("renovacion_fallida por un error del proveedor: la sesión sigue, la página y el ticket son un 502 (no un 500), y nada del error", async () => {
    const m = await montar();
    const id = await entrar(m);
    m.p.ahora += 14 * 60_000;
    m.p.errorToken = { estado: 500, error: "server_error" };
    m.lineas.length = 0;
    const fallida = linea(m, "renovacion_fallida", {
      ...persona(id),
      resultado: "error",
      motivo: "error",
    });
    expect((await pedir(m, "/kb/k/n", { headers: conSesion(id) })).estado).toBe(502);
    expect(leidas(m)).toStrictEqual([fallida]);
    m.lineas.length = 0;
    const t = await pedir(m, "/_/ws/ticket", { metodo: "POST", headers: delEditor(id) });
    expect(t.estado).toBe(502);
    expect(leidas(m)).toStrictEqual([
      fallida,
      linea(m, "edicion_ticket", {
        ...persona(id),
        resultado: "error",
        estado: 502,
        ip: "127.0.0.1",
      }),
    ]);
    expect(m.lineas.join("")).not.toContain("server_error");
    expect(m.sesiones.cuantas).toBe(1);
    // El proveedor vuelve: la sesión sigue sirviendo.
    m.p.errorToken = undefined;
    expect((await pedir(m, "/kb/k/n", { headers: conSesion(id) })).estado).toBe(200);
  });
});

describe("tras una renovación con error, ninguna petición de esa sesión se sirve hasta que una renueve", () => {
  it("con un 503 que dice invalid_grant: la página, el ticket, la consulta y la revisión, 502, y al demonio no llega nada; la sesión sigue, y al volver el proveedor, sirve", async () => {
    const m = await montar();
    const id = await entrar(m);
    // El token de la entrada ya no vale para otra petición: la siguiente renueva.
    m.p.ahora += 14 * 60_000;
    m.p.errorToken = { estado: 503, error: "invalid_grant" };
    const antes = m.llegadas.n;
    const consulta = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "kb/query.my_kbs",
      params: {},
    });
    const revision = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "kb/review.policy",
      params: { kb_id: "k" },
    });
    expect((await pedir(m, "/kb/k/n", { headers: conSesion(id) })).estado).toBe(502);
    expect(
      (await pedir(m, "/_/ws/ticket", { metodo: "POST", headers: delEditor(id) })).estado,
    ).toBe(502);
    expect(
      (await pedir(m, "/_/kb/query", { metodo: "POST", headers: delEditor(id), cuerpo: consulta }))
        .estado,
    ).toBe(502);
    expect(
      (await pedir(m, "/_/kb/review", { metodo: "POST", headers: delEditor(id), cuerpo: revision }))
        .estado,
    ).toBe(502);
    expect(m.llegadas.n - antes, "nada llegó al demonio").toBe(0);
    expect(m.sesiones.cuantas).toBe(1);
    expect(de(m, "renovacion_fallida").every((l) => l["resultado"] === "error")).toBe(true);
    // El proveedor vuelve: la misma sesión sirve otra vez.
    m.p.errorToken = undefined;
    expect((await pedir(m, "/kb/k/n", { headers: conSesion(id) })).estado).toBe(200);
    expect(m.llegadas.n - antes).toBeGreaterThan(0);
  });
});

describe("lectura: cada página pedida al demonio con el token de la persona", () => {
  it("cada tipo de página: la KB, el id solo del nodo, y nunca la consulta ni el nombre de la etiqueta", async () => {
    const m = await montar();
    const id = await entrar(m);
    for (const [ruta, pagina, objeto] of [
      ["/kb/k/n1?q=consulta-secreta", "nodo", "n1"],
      ["/kb/k/", "portada", null],
      ["/kb/k/tags", "etiquetas", null],
      ["/kb/k/tags/etiqueta%c3%b1secreta", "etiqueta", null],
      ["/kb/k/explorer.json", "explorador", null],
      ["/kb/k/site/cambios", "sitio", "cambios"],
    ] as const) {
      m.lineas.length = 0;
      expect((await pedir(m, ruta, { headers: conSesion(id) })).estado).toBe(200);
      expect(leidas(m)).toStrictEqual([
        linea(m, "lectura", {
          ...persona(id),
          kb: "k",
          objeto,
          resultado: "ok",
          estado: 200,
          ip: "127.0.0.1",
          pagina,
          ...CONTESTO,
        }),
      ]);
      expect(m.lineas[0]).not.toContain("consulta-secreta");
      expect(m.lineas[0]).not.toMatch(/etiqueta(%c3%b1|ñ)secreta/);
    }
  });

  it("los recursos (hojas y componentes, sin token): ninguna lectura", async () => {
    const m = await montar();
    const id = await entrar(m);
    m.lineas.length = 0;
    for (const ruta of [
      `/site-assets/c-${"0".repeat(32)}.css`,
      `/site-assets/c-${"a".repeat(32)}.js`,
    ])
      await pedir(m, ruta, { headers: conSesion(id) });
    expect(leidas(m).filter((l) => l["evento"] === "lectura")).toEqual([]);
  });

  it("el resultado: lo que dijo el demonio; el estado, lo que se mandó", async () => {
    const m = await montar();
    const id = await entrar(m);
    // El 401, sin id: el demonio no lo dice sin un token que valide.
    const SIN_ID = { demonio: "contesto", sesion_demonio: null };
    for (const [modo, resultado, estado, dicho, navega] of [
      ["no", "no_existe", 404, CONTESTO],
      // El sitio no sirve una KB con la revisión encendida: a la app (ADR-0023).
      ["revision", "no_existe", 302, CONTESTO],
      // Navegando, una KB de la persona: a la app sin pedir la página (ADR-0023, paso 2). Lo que dijo
      // el demonio es lo de my_kbs.
      ["revision", "ok", 302, CONTESTO, true],
      ["grupo", "denegado", 404, CONTESTO],
      ["grupo", "denegado", 404, CONTESTO, true],
      ["mal", "error", 502, CONTESTO],
      ["401", "denegado", 302, SIN_ID],
    ] as const) {
      m.pagina.modo = modo;
      m.lineas.length = 0;
      const headers = {
        ...conSesion(id),
        ...(navega === true ? { "Sec-Fetch-Mode": "navigate" } : {}),
      };
      expect((await pedir(m, "/kb/k/n", { headers })).estado).toBe(estado);
      expect(leidas(m)).toStrictEqual([
        linea(m, "lectura", {
          ...persona(id),
          kb: "k",
          objeto: "n",
          resultado,
          estado,
          ip: "127.0.0.1",
          pagina: "nodo",
          ...dicho,
        }),
      ]);
    }
  });

  it("la 404 de quien no es de la KB: con el buzón de MAE_WEB_CONTACTO_ACCESO, si lo hay (y con el editor)", async () => {
    for (const [o, buzon, pista] of [
      [{ contacto: "acceso@empresa.example" }, true, true],
      [{}, false, true],
      [{ contacto: "acceso@empresa.example", sinEditor: true }, false, false],
    ] as const) {
      const m = await montar(o);
      const id = await entrar(m);
      m.pagina.modo = "ajena";
      const r = await pedir(m, "/kb/k/n", { headers: conSesion(id) });
      expect(r.estado, JSON.stringify(o)).toBe(404);
      expect(r.cuerpo.includes("mailto:acceso@empresa.example"), JSON.stringify(o)).toBe(buzon);
      expect(r.cuerpo.includes("vincula tu clave"), JSON.stringify(o)).toBe(pista);
    }
  });

  it("/_/yo lleva la espera del alta y el buzón del servidor (para la página de la clave)", async () => {
    const m = await montar({ contacto: "acceso@empresa.example", esperaAlta: 20 });
    const id = await entrar(m);
    const r = await pedir(m, "/_/yo", { headers: { ...conSesion(id), "X-Mae-Web": "1" } });
    expect(r.estado).toBe(200);
    expect(JSON.parse(r.cuerpo)).toMatchObject({
      contactoAcceso: "acceso@empresa.example",
      esperaAltaMin: 20,
    });
    const sin = await montar();
    const otro = await entrar(sin);
    const s = await pedir(sin, "/_/yo", { headers: { ...conSesion(otro), "X-Mae-Web": "1" } });
    expect(Object.keys(JSON.parse(s.cuerpo) as object)).not.toContain("esperaAltaMin");
    expect(Object.keys(JSON.parse(s.cuerpo) as object)).not.toContain("contactoAcceso");
  });

  it("sin sesión, una ruta que no es de página o una hoja: ninguna lectura", async () => {
    const m = await montar();
    const id = await entrar(m);
    m.lineas.length = 0;
    await pedir(m, "/kb/k/n");
    await pedir(m, "/kb/k/n", { headers: { Cookie: `${COOKIE_SESION}=${"a".repeat(43)}` } });
    await pedir(m, "/kb/k/a/b/c", { headers: conSesion(id) });
    await pedir(m, "/site-assets/palette-0123456789abcdef.css", { headers: conSesion(id) });
    expect(m.lineas).toEqual([]);
  });
});

describe("el editor: vinculacion y edicion_conexion", () => {
  it("desvinculacion: cada /_/identity/unbind, con su resultado y quién; leer la vinculación no va al registro", async () => {
    const m = await montar();
    const id = await entrar(m);
    for (const [estadoDemonio, resultado] of [
      [200, "ok"],
      [403, "denegado"],
    ] as const) {
      m.bind.estado = estadoDemonio;
      m.lineas.length = 0;
      const r = await pedir(m, "/_/identity/unbind", {
        metodo: "POST",
        headers: delEditor(id),
        cuerpo: '{"fingerprint":"SHA256:huella-de-prueba"}',
      });
      expect(r.estado).toBe(estadoDemonio);
      expect(leidas(m)).toStrictEqual([
        linea(m, "desvinculacion", {
          ...persona(id),
          resultado,
          estado: estadoDemonio,
          ip: "127.0.0.1",
          ...CONTESTO,
        }),
      ]);
      expect(m.lineas[0]).not.toContain("huella-de-prueba");
    }
    m.lineas.length = 0;
    const b = await pedir(m, "/_/identity/binding", {
      metodo: "POST",
      headers: delEditor(id),
      cuerpo: "{}",
    });
    expect(b.estado).toBe(200);
    expect(m.lineas).toHaveLength(0);
  });

  it("vinculacion: el resultado del demonio, con quién; sin sesión, la negativa sin persona", async () => {
    const m = await montar();
    const id = await entrar(m);
    for (const [estadoDemonio, resultado] of [
      [200, "ok"],
      [403, "denegado"],
      [400, "rechazado"],
    ] as const) {
      m.bind.estado = estadoDemonio;
      m.lineas.length = 0;
      const r = await pedir(m, "/_/identity/bind", {
        metodo: "POST",
        headers: delEditor(id),
        cuerpo: '{"challenge_id":"reto","public_key":"clave","signature":"firma"}',
      });
      expect(r.estado).toBe(estadoDemonio);
      expect(leidas(m)).toStrictEqual([
        linea(m, "vinculacion", {
          ...persona(id),
          resultado,
          estado: estadoDemonio,
          ip: "127.0.0.1",
          ...CONTESTO,
        }),
      ]);
      expect(m.lineas[0]).not.toContain("huella-de-prueba");
    }
    m.lineas.length = 0;
    expect(
      (await pedir(m, "/_/identity/bind", { metodo: "POST", headers: delEditor(""), cuerpo: "{}" }))
        .estado,
    ).toBe(401);
    // Sin sesión: la negativa, sin persona; y una de otro origen (403) o con otro método (405), igual.
    const sinPersona = leidas(m);
    expect(sinPersona).toHaveLength(1);
    expect(sinPersona[0]).toMatchObject({
      evento: "vinculacion",
      resultado: "denegado",
      estado: 401,
      sub: null,
      sesion: null,
      // No se le pasó nada al demonio.
      demonio: null,
      sesion_demonio: null,
    });
    m.lineas.length = 0;
    await pedir(m, "/_/identity/bind", {
      metodo: "POST",
      headers: { ...delEditor(id), Origin: "https://otro.example" },
      cuerpo: "{}",
    });
    await pedir(m, "/_/identity/bind", { metodo: "GET", headers: delEditor(id) });
    expect(leidas(m).map((l) => [l["evento"], l["resultado"], l["estado"]])).toEqual([
      ["vinculacion", "denegado", 403],
      ["vinculacion", "rechazado", 405],
    ]);
    m.lineas.length = 0;
    // El reto no es una vinculación.
    await pedir(m, "/_/identity/challenge", {
      metodo: "POST",
      headers: delEditor(id),
      cuerpo: "{}",
    });
    expect(m.lineas).toEqual([]);
  });

  it("edicion_conexion: al abrirse la tubería y al cerrarse (con lo que duró); el ticket, nunca", async () => {
    const m = await montar();
    const id = await entrar(m);
    m.lineas.length = 0;
    const r = await pedir(m, "/_/ws/ticket", { metodo: "POST", headers: delEditor(id) });
    const ticket = (JSON.parse(r.cuerpo) as { ticket: string }).ticket;
    expect(leidas(m).map((o) => o["evento"])).toEqual(["edicion_ticket"]);
    expect(leidas(m)[0]).toMatchObject(CONTESTO);
    m.lineas.length = 0;
    const ws = new WebSocket(
      `ws://127.0.0.1:${String(m.puerto)}/ws`,
      ["mae.v1", `mae.ticket.${ticket}`],
      {
        origin: ORIGEN,
        headers: conSesion(id),
      },
    );
    await new Promise<void>((ok, mal) => {
      ws.once("open", () => {
        ok();
      });
      ws.once("error", mal);
    });
    await m.esperar("edicion_conexion");
    expect(leidas(m)).toStrictEqual([
      linea(m, "edicion_conexion", {
        ...persona(id),
        resultado: "ok",
        estado: 101,
        ip: "127.0.0.1",
        fase: "abierta",
        // El de la conexión, el de sus eventos: no el del ticket.
        demonio: "contesto",
        sesion_demonio: ID_CONEXION,
      }),
    ]);
    ws.close();
    await m.esperar("edicion_conexion", 2);
    const cerrada = leidas(m)[1] ?? {};
    expect(typeof cerrada["duracion_ms"]).toBe("number");
    expect(cerrada["duracion_ms"] as number).toBeGreaterThanOrEqual(0);
    expect(cerrada).toStrictEqual(
      linea(m, "edicion_conexion", {
        ...persona(id),
        resultado: "ok",
        ip: "127.0.0.1",
        fase: "cerrada",
        duracion_ms: cerrada["duracion_ms"],
        demonio: "contesto",
        sesion_demonio: ID_CONEXION,
      }),
    );
    expect(m.lineas.join("")).not.toContain(ticket);
  });
});

describe("el editor: lo que no llega a abrirse (edicion_ticket, edicion_conexion rechazada)", () => {
  const ip = "127.0.0.1";
  const sinSesion = "b".repeat(43);
  const pedirTicket = (m: Montado, headers: Record<string, string>, metodo = "POST") =>
    pedir(m, "/_/ws/ticket", { metodo, headers });

  it("edicion_ticket: cada POST /_/ws/ticket, se dé o no, con el estado que se mandó; con quién solo con la sesión vista; el ticket, nunca", async () => {
    const m = await montar();
    const id = await entrar(m);
    m.lineas.length = 0;
    expect((await pedirTicket(m, delEditor(id))).estado).toBe(200);
    expect(leidas(m)).toStrictEqual([
      linea(m, "edicion_ticket", { ...persona(id), resultado: "ok", estado: 200, ip, ...CONTESTO }),
    ]);
    // Lo que dice el demonio: su 401 y su 403, tal cual; lo demás, 502. Su id, salvo en el 401.
    const SIN_ID = { demonio: "contesto", sesion_demonio: null };
    const NO_CONTESTO = { demonio: "sin_respuesta", sesion_demonio: null };
    for (const [delDemonio, estado, resultado, dicho] of [
      [401, 401, "denegado", SIN_ID],
      [403, 403, "denegado", CONTESTO],
      [500, 502, "error", CONTESTO],
      [0, 502, "error", NO_CONTESTO],
    ] as const) {
      m.ticketDemonio.estado = delDemonio;
      m.lineas.length = 0;
      expect((await pedirTicket(m, delEditor(id))).estado).toBe(estado);
      expect(leidas(m)).toStrictEqual([
        linea(m, "edicion_ticket", { ...persona(id), resultado, estado, ip, ...dicho }),
      ]);
    }
    m.ticketDemonio.estado = 200;
    // Antes de ver la sesión (o sin ella): sin quién.
    for (const [headers, metodo, estado] of [
      [delEditor(sinSesion), "POST", 401],
      [{ ...delEditor(id), Origin: "https://otro.example" }, "POST", 403],
      [delEditor(id), "GET", 405],
    ] as const) {
      m.lineas.length = 0;
      expect((await pedirTicket(m, headers, metodo)).estado).toBe(estado);
      expect(leidas(m)).toStrictEqual([
        linea(m, "edicion_ticket", {
          resultado: estado === 405 ? "rechazado" : "denegado",
          estado,
          ip,
        }),
      ]);
    }
    // El tope de tickets por persona: 429, con quién.
    m.lineas.length = 0;
    let r = await pedirTicket(m, delEditor(id));
    for (let i = 0; i < 100 && r.estado === 200; i++) r = await pedirTicket(m, delEditor(id));
    expect(r.estado).toBe(429);
    expect(leidas(m).at(-1)).toStrictEqual(
      linea(m, "edicion_ticket", { ...persona(id), resultado: "rechazado", estado: 429, ip }),
    );
    expect(m.tickets.size).toBeGreaterThan(0);
    for (const t of m.tickets) expect(m.lineas.join("")).not.toContain(t);
  });

  it("edicion_ticket: un ticket que el navegador ya no recibe (se fue antes), sin estado", async () => {
    const m = await montar();
    const id = await entrar(m);
    m.lineas.length = 0;
    let soltar = (): void => undefined;
    const llegada = new Promise<void>((ok) => {
      m.ticketDemonio.llegada = ok;
    });
    m.ticketDemonio.espera = new Promise<void>((ok) => {
      soltar = ok;
    });
    const q = request({
      host: "127.0.0.1",
      port: m.puerto,
      path: "/_/ws/ticket",
      method: "POST",
      agent: false,
      headers: delEditor(id),
    });
    q.on("error", () => undefined);
    // El cierre que cuenta es el del socket en el servidor: se espera a él antes de soltar el ticket.
    const cerradoEnElServidor = new Promise<void>((ok) => {
      m.servidor.once("connection", (sk: { once: (e: string, f: () => void) => void }) => {
        sk.once("close", () => {
          ok();
        });
      });
    });
    q.end();
    await llegada;
    q.destroy();
    await cerradoEnElServidor;
    soltar();
    await vi.waitFor(() => {
      expect(leidas(m)).toHaveLength(1);
    });
    expect(leidas(m)[0]).toMatchObject({
      evento: "edicion_ticket",
      resultado: "error",
      estado: null,
    });
    delete m.ticketDemonio.espera;
    delete m.ticketDemonio.llegada;
  });

  /** Una subida a mano: el estado con que se contesta (101 si se abre). */
  function subir(
    m: Montado,
    o: { ruta?: string; origen?: string; protocolos?: string; id?: string },
  ): Promise<number> {
    return new Promise((ok, mal) => {
      const q = request({
        host: "127.0.0.1",
        port: m.puerto,
        path: o.ruta ?? "/ws",
        headers: {
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
          "Sec-WebSocket-Protocol": o.protocolos ?? `mae.v1, mae.ticket.${"t".repeat(43)}`,
          ...(o.origen === undefined ? {} : { Origin: o.origen }),
          ...(o.id === undefined ? {} : conSesion(o.id)),
        },
      });
      q.on("response", (r) => {
        r.resume();
        ok(r.statusCode ?? 0);
      });
      q.on("upgrade", (_r, s) => {
        s.destroy();
        ok(101);
      });
      q.on("error", mal);
      q.end();
    });
  }

  it("edicion_conexion rechazada: cada subida que no se abre, con el estado que se mandó; con quién solo con la sesión vista", async () => {
    const m = await montar();
    const id = await entrar(m);
    /** Lo que dijo el demonio: nada (no se le pasó), que no contestó, o que sí (con su id o sin él). */
    const NADA = { demonio: null, sesion_demonio: null };
    const SIN_RESPUESTA = { demonio: "sin_respuesta", sesion_demonio: null };
    const SIN_ID = { demonio: "contesto", sesion_demonio: null };
    type Dicho = typeof NADA | typeof SIN_RESPUESTA | typeof SIN_ID | typeof CONTESTO;
    const rechazada = (estado: number, resultado: string, conQuien: boolean, dicho: Dicho) =>
      linea(m, "edicion_conexion", {
        ...(conQuien ? persona(id) : {}),
        resultado,
        estado,
        ip,
        fase: "rechazada",
        ...dicho,
      });
    const casos: [
      Parameters<typeof subir>[1],
      Montado["subidaDemonio"]["modo"],
      number,
      string,
      boolean,
      Dicho,
    ][] = [
      [{ ruta: "/otra", origen: ORIGEN, id }, "ok", 404, "no_existe", false, NADA],
      [{ origen: "https://otro.example", id }, "ok", 403, "denegado", false, NADA],
      [{ origen: ORIGEN, id, protocolos: "mae.v1" }, "ok", 400, "rechazado", false, NADA],
      [{ origen: ORIGEN, id: sinSesion }, "ok", 401, "denegado", false, NADA],
      // Lo que dice el demonio (un ticket que no conoce: 401, sin id), o que no contesta.
      [{ origen: ORIGEN, id }, "ok", 401, "denegado", true, SIN_ID],
      [{ origen: ORIGEN, id }, 403, 403, "denegado", true, CONTESTO],
      [{ origen: ORIGEN, id }, 500, 502, "error", true, CONTESTO],
      [{ origen: ORIGEN, id }, "cortar", 502, "error", true, SIN_RESPUESTA],
    ];
    for (const [o, modo, estado, resultado, conQuien, dicho] of casos) {
      m.subidaDemonio.modo = modo;
      m.lineas.length = 0;
      expect(await subir(m, o)).toBe(estado);
      expect(leidas(m)).toStrictEqual([rechazada(estado, resultado, conQuien, dicho)]);
    }
    // El tope de sockets por persona: 429, con quién.
    m.subidaDemonio.modo = "ok";
    const abiertos: WebSocket[] = [];
    for (let i = 0; i < MAX_WS_POR_PERSONA; i++) {
      const r = await pedirTicket(m, delEditor(id));
      const t = (JSON.parse(r.cuerpo) as { ticket: string }).ticket;
      const ws = new WebSocket(
        `ws://127.0.0.1:${String(m.puerto)}/ws`,
        ["mae.v1", `mae.ticket.${t}`],
        {
          origin: ORIGEN,
          headers: conSesion(id),
        },
      );
      await new Promise<void>((ok, mal) => {
        ws.once("open", () => {
          ok();
        });
        ws.once("error", mal);
      });
      abiertos.push(ws);
    }
    m.lineas.length = 0;
    expect(await subir(m, { origen: ORIGEN, id })).toBe(429);
    expect(leidas(m)).toStrictEqual([rechazada(429, "rechazado", true, NADA)]);
    for (const ws of abiertos) ws.terminate();
  });

  it("sin editor, toda subida es un 404: también al registro", async () => {
    const m = await montar({ sinEditor: true });
    const id = await entrar(m);
    m.lineas.length = 0;
    expect(await subir(m, { origen: ORIGEN, id })).toBe(404);
    expect(leidas(m)).toStrictEqual([
      linea(m, "edicion_conexion", { resultado: "no_existe", estado: 404, ip, fase: "rechazada" }),
    ]);
  });
});

describe("el servidor y las cuentas del registro", () => {
  it("/_/vuelta sin cookie, una y otra vez: ANONIMAS_POR_VENTANA líneas, y al parar una con lo omitido", async () => {
    const m = await montar();
    for (let i = 0; i < ANONIMAS_POR_VENTANA + 5; i++)
      expect((await pedir(m, "/_/vuelta?state=x")).estado).toBe(400);
    expect(de(m, "entrada_fallida")).toHaveLength(ANONIMAS_POR_VENTANA);
    await desmontar(m);
    expect(de(m, "lineas_omitidas")).toStrictEqual([
      {
        ...linea(m, "lineas_omitidas", { ip: "127.0.0.1" }),
        omitidas: 5,
        eventos: { entrada_fallida: 5 },
      },
    ]);
  });

  it("si se pierden líneas, una línea de estado lo dice (al parar, y cada minuto)", async () => {
    const m = await montar({ perder: true });
    await entrar(m);
    expect(m.lineas).toEqual([]);
    expect(m.avisos).toEqual([]);
    await desmontar(m);
    expect(m.avisos).toEqual(["registro: líneas perdidas: 1 (1 desde el arranque)"]);
  });
});

describe("X-Forwarded-For en el servidor", () => {
  it("sin la opción, no se mira: la dirección del socket", async () => {
    const m = await montar();
    await entrar(m, "203.0.113.7");
    expect(de(m, "entrada")[0]?.["ip"]).toBe("127.0.0.1");
  });
  it("con un proxy de confianza, la que él añadió (la última), no la que mandó el cliente", async () => {
    const m = await montar({ proxies: 1 });
    await entrar(m, "198.51.100.66, 203.0.113.7");
    expect(de(m, "entrada")[0]?.["ip"]).toBe("203.0.113.7");
  });
});

describe("lo que nunca sale en una línea", () => {
  /** Una operación al azar contra el servidor. */
  type Op =
    | { t: "entrar" }
    | {
        t: "leer";
        ruta: string;
        consulta: string | null;
        quien: number;
        modo: Montado["pagina"]["modo"];
        xff: string | null;
      }
    | { t: "bind"; quien: number; consulta: string | null }
    | { t: "ticket"; quien: number }
    | { t: "salir"; quien: number }
    | { t: "avanzar"; ms: number }
    | { t: "renovacion"; quien: number }
    | { t: "vuelta"; consulta: string };
  const marca = fc.stringMatching(/^[A-Za-z0-9]{6,12}$/).map((s) => `consulta-${s}`);
  const op: fc.Arbitrary<Op> = fc.oneof(
    fc.constant({ t: "entrar" as const }),
    fc.record({
      t: fc.constant("leer" as const),
      ruta: fc.constantFrom(
        "/kb/k/n",
        "/kb/k/",
        "/kb/k/tags",
        "/kb/k/tags/e",
        "/kb/k/explorer.json",
        "/kb/x",
        "/_/",
      ),
      consulta: fc.option(marca, { nil: null }),
      quien: fc.integer({ min: -1, max: 3 }),
      modo: fc.constantFrom("ok", "no", "grupo", "401", "mal"),
      xff: fc.option(fc.oneof(fc.ipV4(), marca), { nil: null }),
    }),
    fc.record({
      t: fc.constant("bind" as const),
      quien: fc.integer({ min: -1, max: 3 }),
      consulta: fc.option(marca, { nil: null }),
    }),
    fc.record({ t: fc.constant("ticket" as const), quien: fc.integer({ min: -1, max: 3 }) }),
    fc.record({ t: fc.constant("salir" as const), quien: fc.integer({ min: 0, max: 3 }) }),
    fc.record({ t: fc.constant("avanzar" as const), ms: fc.integer({ min: 0, max: 20 * 60_000 }) }),
    fc.record({ t: fc.constant("renovacion" as const), quien: fc.integer({ min: 0, max: 3 }) }),
    fc.record({ t: fc.constant("vuelta" as const), consulta: marca }),
  );

  it("ni la cookie, ni el id de la sesión, ni un token, ni un ticket, ni una consulta; la dirección, la del socket", async () => {
    const m = await montar();
    const marcas = new Set<string>();
    const vistos = new Set<unknown>();
    await fc.assert(
      fc.asyncProperty(fc.array(op, { minLength: 1, maxLength: 12 }), async (azar) => {
        m.lineas.length = 0;
        // Siempre con alguna sesión: las operaciones con quien ≥ 0 usan una de verdad.
        const ops: Op[] = [{ t: "entrar" }, ...azar];
        const ids: string[] = [];
        const id = (i: number) =>
          i < 0 ? "b".repeat(43) : (ids[i % Math.max(1, ids.length)] ?? "");
        for (const o of ops) {
          if ("consulta" in o && o.consulta !== null) marcas.add(o.consulta);
          if (o.t === "leer" && o.xff !== null) marcas.add(o.xff);
          const q = "consulta" in o && o.consulta !== null ? `?${o.consulta}=${o.consulta}` : "";
          switch (o.t) {
            case "entrar":
              ids.push(await entrar(m));
              break;
            case "leer":
              m.pagina.modo = o.modo;
              await pedir(m, `${o.ruta}${q}`, {
                headers: {
                  ...conSesion(id(o.quien)),
                  ...(o.xff === null ? {} : { "X-Forwarded-For": o.xff }),
                },
              });
              break;
            case "bind":
              await pedir(m, `/_/identity/bind${q}`, {
                metodo: "POST",
                headers: {
                  ...conSesion(id(o.quien)),
                  Origin: ORIGEN,
                  "X-Mae-Web": "1",
                  "Content-Type": "application/json",
                },
                cuerpo: "{}",
              });
              break;
            case "ticket":
              await pedir(m, "/_/ws/ticket", {
                metodo: "POST",
                headers: { ...conSesion(id(o.quien)), Origin: ORIGEN, "X-Mae-Web": "1" },
              });
              break;
            case "salir": {
              const r = await pedir(m, "/_/", { headers: conSesion(id(o.quien)) });
              const csrf = /name="csrf" value="([A-Za-z0-9_-]{43})"/.exec(r.cuerpo)?.[1] ?? "";
              if (csrf !== "") m.secretos.add(csrf);
              await pedir(m, "/_/salir", {
                metodo: "POST",
                headers: {
                  ...conSesion(id(o.quien)),
                  "Content-Type": "application/x-www-form-urlencoded",
                  Origin: ORIGEN,
                },
                cuerpo: `csrf=${csrf}`,
              });
              break;
            }
            case "avanzar":
              m.p.ahora += o.ms;
              break;
            case "renovacion":
              m.p.ahora += 6 * 60_000;
              m.p.errorToken = { estado: 400, error: "invalid_grant" };
              await pedir(m, "/kb/k/n", { headers: conSesion(id(o.quien)) });
              m.p.errorToken = undefined;
              break;
            case "vuelta": {
              const e = await empezar(m);
              await pedir(m, `/_/vuelta?state=${e.state}&error=${o.consulta}`, {
                headers: { Cookie: `${COOKIE_ENTRADA}=${e.entrada}` },
              });
              break;
            }
          }
        }
        // Los tokens que dio el proveedor: los de acceso, y los de renovación (renovacion-<n>).
        for (const t of m.p.dados) m.secretos.add(t);
        for (let n = 1; n <= m.p.dados.length; n++) m.secretos.add(`renovacion-${String(n)}`);
        for (const l of m.lineas) {
          expect(l.indexOf("\n")).toBe(l.length - 1);
          const o = JSON.parse(l) as Record<string, unknown>;
          vistos.add(o["evento"]);
          expect(Object.keys(o).slice(0, CAMPOS.length)).toEqual(CAMPOS);
          expect([null, "127.0.0.1"]).toContain(o["ip"]);
          if (o["sesion"] !== null) expect(o["sesion"]).toMatch(/^[0-9a-f]{16}$/);
          for (const s of m.secretos) expect(l, "un secreto en una línea").not.toContain(s);
          for (const s of marcas) expect(l, "una consulta en una línea").not.toContain(s);
          expect(l).not.toContain("?");
        }
      }),
      { numRuns: veces(30) },
    );
    // Que miró líneas de verdad (cada vuelta empieza entrando) y secretos de verdad.
    expect(vistos.has("entrada")).toBe(true);
    expect(m.secretos.size).toBeGreaterThan(veces(30));
  });
});

describe("las cuentas finales del registro", () => {
  it("las cuentas finales: al salir antes de cerrarse salen, y al cerrarse no se repiten", async () => {
    const m = await montar();
    for (let i = 0; i < ANONIMAS_POR_VENTANA + 3; i++) await pedir(m, "/_/vuelta?state=x");
    m.cuentasFinales();
    expect(leidas(m).filter((l) => l["evento"] === "lineas_omitidas")).toHaveLength(1);
    await desmontar(m);
    expect(leidas(m).filter((l) => l["evento"] === "lineas_omitidas")).toHaveLength(1);
  });
});
