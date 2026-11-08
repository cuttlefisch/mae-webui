// SPDX-License-Identifier: GPL-3.0-or-later
// El puente de desarrollo (desarrollo/puente.ts) con una sesión del demonio de mentira: quién puede
// conectarse, que el sobre pasa tal cual y en orden, y que cada lado se entera cuando el otro cae.
// Contra el demonio de verdad: pruebas/entorno/puente.test.ts.
import { connect as tcp } from "node:net";
import { networkInterfaces } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { Editor } from "../../desarrollo/entorno.ts";
import {
  arrancarPuente,
  decidir,
  MAX_ESPERA,
  motivoCorto,
  origenesDeVite,
  type Puente,
  type SesionDemonio,
} from "../../desarrollo/puente.ts";
import { MAX_CUERPO } from "../../src/demonio/marcos.ts";

const ORIGEN = "http://127.0.0.1:5179";
/** Una Sec-WebSocket-Key válida (16 bytes en base64), para los saludos escritos a mano. */
const CLAVE_WS = Buffer.from("clave de prueba!").toString("base64");
type Mensaje = Record<string, unknown>;

class SesionFalsa implements SesionDemonio {
  readonly enviados: Mensaje[] = [];
  readonly oyentes: ((m: Mensaje) => void)[] = [];
  readonly alCerrar: ((e: Error) => void)[] = [];
  cerrada = false;
  fallarCon: Error | undefined;
  enviar(m: Mensaje): void {
    if (this.fallarCon) throw this.fallarCon;
    this.enviados.push(m);
  }
  alRecibir(o: (m: Mensaje) => void): void {
    this.oyentes.push(o);
  }
  alMorir(o: (e: Error) => void): void {
    this.alCerrar.push(o);
  }
  cerrar(): void {
    this.cerrada = true;
  }
  emitir(m: Mensaje): void {
    for (const o of this.oyentes) o(m);
  }
  morir(e: Error): void {
    for (const o of this.alCerrar) o(e);
  }
}

let puente: Puente | undefined;
const abiertos: WebSocket[] = [];
afterEach(async () => {
  for (const ws of abiertos.splice(0)) ws.terminate();
  await puente?.cerrar();
  puente = undefined;
});

/** Un puente cuyas sesiones se guardan en `sesiones` (y `pedidos`, el editor de cada una). */
async function montar(abrir?: (editor: Editor) => Promise<SesionDemonio>) {
  const sesiones: SesionFalsa[] = [];
  const pedidos: Editor[] = [];
  puente = await arrancarPuente({
    puerto: 0,
    origenes: origenesDeVite(5179),
    abrir:
      abrir ??
      ((editor) => {
        pedidos.push(editor);
        const s = new SesionFalsa();
        sesiones.push(s);
        return Promise.resolve(s);
      }),
    identidad: (editor) => `SHA256:huella-de-${editor}`,
  });
  return { puerto: puente.puerto, sesiones, pedidos };
}

function conectar(
  puerto: number,
  ruta = "/editor-a",
  cabeceras: Record<string, string> = { Origin: ORIGEN },
): WebSocket {
  const ws = new WebSocket(`ws://127.0.0.1:${String(puerto)}${ruta}`, { headers: cabeceras });
  ws.on("error", () => undefined);
  abiertos.push(ws);
  return ws;
}

/** Si el saludo se acepta, "abierto"; si no, el estado HTTP con que se rechaza. */
function saludo(ws: WebSocket): Promise<"abierto" | number> {
  return new Promise((resolver) => {
    ws.once("open", () => {
      resolver("abierto");
    });
    ws.once("unexpected-response", (_req, res) => {
      resolver(res.statusCode ?? 0);
    });
  });
}

function cierre(ws: WebSocket): Promise<{ codigo: number; motivo: string }> {
  return new Promise((resolver) => {
    ws.once("close", (codigo: number, motivo: Buffer) => {
      resolver({ codigo, motivo: motivo.toString("utf8") });
    });
  });
}

function siguiente(ws: WebSocket): Promise<unknown> {
  return new Promise((resolver) => {
    ws.once("message", (d: Buffer) => {
      resolver(JSON.parse(d.toString("utf8")));
    });
  });
}

/**
 * Espera a que el puente haya pasado por su manejador todo lo que `ws` mandó antes: ws contesta el
 * ping al leerlo, después de los mensajes anteriores (los lee en orden).
 */
async function leidoPorElPuente(ws: WebSocket): Promise<void> {
  const pong = new Promise((r) => ws.once("pong", r));
  ws.ping();
  await pong;
}

/** Espera a que `condicion` se cumpla (o falla a los 2 s). */
async function hasta(condicion: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condicion(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(condicion()).toBe(true);
}

describe("quién puede conectarse", () => {
  it("decidir: Host, Origin y ruta", () => {
    const o = origenesDeVite(5179);
    const bien = { host: "127.0.0.1:9474", origin: ORIGEN };
    expect(decidir("/editor-b", bien, 9474, o)).toEqual({ editor: "editor-b" });
    expect(
      decidir("/editor-a", { host: "localhost:9474", origin: "http://localhost:5179" }, 9474, o),
    ).toEqual({
      editor: "editor-a",
    });
    expect(decidir("/editor-a", { ...bien, host: "127.0.0.1:9475" }, 9474, o)).toMatchObject({
      estado: 403,
    });
    expect(decidir("/editor-a", { ...bien, host: "ajeno.example:9474" }, 9474, o)).toMatchObject({
      estado: 403,
    });
    expect(decidir("/editor-a", { host: bien.host }, 9474, o)).toMatchObject({ estado: 403 });
    expect(decidir("/editor-a", { ...bien, origin: "null" }, 9474, o)).toMatchObject({
      estado: 403,
    });
    expect(
      decidir("/editor-a", { ...bien, origin: "http://127.0.0.1:5180" }, 9474, o),
    ).toMatchObject({ estado: 403 });
    expect(decidir("/editor-a", { ...bien, origin: [ORIGEN, ORIGEN] }, 9474, o)).toMatchObject({
      estado: 403,
    });
    for (const ruta of ["/", "/editor-z", "/editor-a?x=1", "/editor-a/", "//editor-a", undefined]) {
      expect(decidir(ruta, bien, 9474, o), String(ruta)).toMatchObject({ estado: 404 });
    }
  });

  it("escucha solo en 127.0.0.1", async () => {
    const { puerto } = await montar();
    // localhost puede resolver a ::1: el puente no debe estar ahí.
    const ws = new WebSocket(`ws://[::1]:${String(puerto)}/editor-a`, {
      headers: { Origin: ORIGEN },
    });
    abiertos.push(ws);
    const r = await new Promise<string>((resolver) => {
      ws.once("open", () => {
        resolver("abierto");
      });
      ws.once("error", (e: NodeJS.ErrnoException) => {
        resolver(e.code ?? e.message);
      });
    });
    expect(r).toMatch(/ECONNREFUSED|EADDRNOTAVAIL|ENETUNREACH|EAFNOSUPPORT/);
  });

  it("no escucha en ninguna dirección que no sea del bucle local", async () => {
    const { puerto } = await montar();
    const externas = Object.values(networkInterfaces())
      .flat()
      .filter((i) => i && !i.internal && i.family === "IPv4")
      .map((i) => i?.address ?? "");
    expect(externas.length, "hace falta una interfaz no local para probarlo").toBeGreaterThan(0);
    for (const ip of externas) {
      const r = await new Promise<string>((resolver) => {
        const s = tcp({ host: ip, port: puerto });
        s.once("connect", () => {
          s.destroy();
          resolver("conecta");
        });
        s.once("error", (e: NodeJS.ErrnoException) => {
          resolver(e.code ?? e.message);
        });
      });
      expect(r, ip).toBe("ECONNREFUSED");
    }
  });

  it("un saludo WebSocket que ws rechaza no abre sesión", async () => {
    const { puerto, pedidos } = await montar();
    const respuesta = await new Promise<string>((resolver) => {
      const s = tcp({ host: "127.0.0.1", port: puerto });
      let recibido = "";
      s.on("connect", () => {
        s.write(
          `GET /editor-a HTTP/1.1\r\nHost: 127.0.0.1:${String(puerto)}\r\nOrigin: ${ORIGEN}\r\n` +
            "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 7\r\n" +
            "Sec-WebSocket-Key: " +
            CLAVE_WS +
            "\r\n\r\n",
        );
      });
      s.on("data", (b: Buffer) => (recibido += b.toString("latin1")));
      s.on("close", () => {
        resolver(recibido);
      });
    });
    expect(respuesta).toMatch(/^HTTP\/1\.1 400 /);
    await new Promise((r) => setTimeout(r, 100));
    expect(pedidos).toEqual([]);
  });

  it("una petición que termina de llegar después de cerrar() no abre sesión, y cerrar() termina", async () => {
    const { puerto, pedidos } = await montar();
    const s = tcp({ host: "127.0.0.1", port: puerto });
    s.on("error", () => undefined);
    const cerrado = new Promise<string>((resolver) => {
      let recibido = "";
      s.on("data", (b: Buffer) => (recibido += b.toString("latin1")));
      s.on("close", () => {
        resolver(recibido);
      });
    });
    await new Promise((r) => s.once("connect", r));
    s.write(`GET /editor-a HTTP/1.1\r\nHost: 127.0.0.1:${String(puerto)}\r\n`);
    await new Promise((r) => setTimeout(r, 50));
    const fin = puente?.cerrar();
    puente = undefined;
    s.write(
      `Origin: ${ORIGEN}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
        `Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${CLAVE_WS}\r\n\r\n`,
    );
    await fin;
    expect(await cerrado).not.toMatch(/^HTTP\/1\.1 101 /);
    expect(pedidos).toEqual([]);
  });

  it("un rechazo cierra el socket aunque el cliente no cierre su lado", async () => {
    const { puerto } = await montar();
    const s = tcp({ host: "127.0.0.1", port: puerto, allowHalfOpen: true });
    s.on("error", () => undefined);
    const respuesta = new Promise<string>((resolver) => {
      let recibido = "";
      s.on("data", (b: Buffer) => (recibido += b.toString("latin1")));
      s.on("end", () => {
        resolver(recibido);
      });
    });
    s.on("connect", () => {
      s.write(
        `GET /editor-a HTTP/1.1\r\nHost: 127.0.0.1:${String(puerto)}\r\n` +
          "Origin: https://ajeno.example\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
          "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: " +
          CLAVE_WS +
          "\r\n\r\n",
      );
    });
    expect(await respuesta).toMatch(/^HTTP\/1\.1 403 /);
    // El cliente nunca cierra su lado. Si el puente solo medio cerró, su socket sigue vivo y cerrar()
    // no termina (el servidor espera a todas sus conexiones).
    try {
      await puente?.cerrar();
      puente = undefined;
    } finally {
      s.destroy();
    }
  });

  it("sin Origin, con un Origin ajeno o con un Host ajeno: 403, y no se abre sesión", async () => {
    const { puerto, pedidos } = await montar();
    expect(await saludo(conectar(puerto, "/editor-a", {}))).toBe(403);
    expect(await saludo(conectar(puerto, "/editor-a", { Origin: "https://ajeno.example" }))).toBe(
      403,
    );
    expect(
      await saludo(conectar(puerto, "/editor-a", { Origin: ORIGEN, Host: "ajeno.example" })),
    ).toBe(403);
    expect(await saludo(conectar(puerto, "/editor-q"))).toBe(404);
    expect(pedidos).toEqual([]);
  });

  it("la ruta elige el editor", async () => {
    const { puerto, pedidos } = await montar();
    expect(await saludo(conectar(puerto, "/editor-b"))).toBe("abierto");
    expect(await saludo(conectar(puerto, "/editor-c"))).toBe("abierto");
    await hasta(() => pedidos.length === 2);
    expect(pedidos).toEqual(["editor-b", "editor-c"]);
  });

  it("una petición que no es WebSocket: 426", async () => {
    const { puerto } = await montar();
    const r = await fetch(`http://127.0.0.1:${String(puerto)}/editor-a`);
    expect(r.status).toBe(426);
  });
});

describe("el sobre pasa tal cual", () => {
  it("del navegador al demonio y del demonio al navegador, sin cambios", async () => {
    const { puerto, sesiones } = await montar();
    const ws = conectar(puerto);
    expect(await saludo(ws)).toBe("abierto");
    await hasta(() => sesiones.length === 1);
    const s = sesiones[0] as SesionFalsa;
    const peticion = { jsonrpc: "2.0", id: 7, method: "kb/join", params: { kb_id: "ñandú 🦤" } };
    ws.send(JSON.stringify(peticion));
    await hasta(() => s.enviados.length === 1);
    expect(s.enviados[0]).toEqual(peticion);
    const llega = siguiente(ws);
    const aviso = {
      jsonrpc: "2.0",
      method: "notifications/sync_update",
      params: {
        event: { type: "sync_update", data: { buffer_name: "kbn:k:n", update_base64: "AQ==" } },
      },
    };
    s.emitir(aviso);
    expect(await llega).toEqual(aviso);
  });

  it("puente/identidad lo contesta el puente, con la huella del editor de la ruta, sin pasarlo al demonio", async () => {
    let soltar: ((s: SesionDemonio) => void) | undefined;
    const s = new SesionFalsa();
    const { puerto } = await montar(
      () =>
        new Promise((r) => {
          soltar = r;
        }),
    );
    const ws = conectar(puerto, "/editor-b");
    expect(await saludo(ws)).toBe("abierto");
    // Antes de tener sesión con el demonio, también.
    const llega = siguiente(ws);
    ws.send(JSON.stringify({ jsonrpc: "2.0", id: "yo", method: "puente/identidad" }));
    expect(await llega).toEqual({
      jsonrpc: "2.0",
      id: "yo",
      result: { editor: "editor-b", huella: "SHA256:huella-de-editor-b" },
    });
    await hasta(() => soltar !== undefined);
    soltar?.(s);
    const otra = siguiente(ws);
    ws.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "puente/identidad" }));
    expect(await otra).toMatchObject({ id: 2, result: { editor: "editor-b" } });
    await leidoPorElPuente(ws);
    expect(s.enviados).toEqual([]);
  });

  it("lo que llega antes de tener la sesión espera, en orden", async () => {
    let soltar: ((s: SesionDemonio) => void) | undefined;
    const s = new SesionFalsa();
    const { puerto } = await montar(
      () =>
        new Promise((r) => {
          soltar = r;
        }),
    );
    const ws = conectar(puerto);
    expect(await saludo(ws)).toBe("abierto");
    await hasta(() => soltar !== undefined);
    for (let i = 1; i <= 3; i++)
      ws.send(JSON.stringify({ jsonrpc: "2.0", id: i, method: "$/ping" }));
    // Que el puente los reciba antes de tener la sesión (si no, la prueba no prueba la espera).
    await leidoPorElPuente(ws);
    soltar?.(s);
    await hasta(() => s.enviados.length === 3);
    expect(s.enviados.map((m) => m["id"])).toEqual([1, 2, 3]);
  });

  it("binario, no JSON, no objeto o rechazado por la sesión: se cierra con su código", async () => {
    const { puerto, sesiones } = await montar();
    const casos: [string | Buffer, number][] = [
      [Buffer.from("{}"), 1003],
      ["{no", 1007],
      ["[1,2]", 1008],
      ["null", 1008],
      ["3", 1008],
    ];
    for (const [datos, codigo] of casos) {
      const ws = conectar(puerto);
      expect(await saludo(ws)).toBe("abierto");
      const c = cierre(ws);
      ws.send(datos);
      expect((await c).codigo, String(datos)).toBe(codigo);
    }
    const ws = conectar(puerto);
    expect(await saludo(ws)).toBe("abierto");
    await hasta(() => sesiones.length === casos.length + 1);
    (sesiones.at(-1) as SesionFalsa).fallarCon = new Error(
      "el identificador mae-web/1 está reservado",
    );
    const c = cierre(ws);
    ws.send(JSON.stringify({ jsonrpc: "2.0", id: "mae-web/1", method: "$/ping" }));
    expect(await c).toEqual({ codigo: 1008, motivo: "el identificador mae-web/1 está reservado" });
    await hasta(() => sesiones.every((s) => s.cerrada));
  });

  it("lo que espera a la sesión tiene un límite: 1008", async () => {
    // Lo que cabe en un marco del demonio: un solo mensaje ya puede ser así de grande.
    expect(MAX_ESPERA).toBe(MAX_CUERPO);
    const { puerto } = await montar(() => new Promise(() => undefined));
    const ws = conectar(puerto);
    expect(await saludo(ws)).toBe("abierto");
    const c = cierre(ws);
    const trozo = JSON.stringify({ x: "a".repeat(MAX_ESPERA / 4) });
    for (let i = 0; i < 5; i++) ws.send(trozo);
    expect(await c).toEqual({
      codigo: 1008,
      motivo: "demasiado en espera de la sesión con el demonio",
    });
  });

  it("justo MAX_ESPERA bytes en espera sí pasan", async () => {
    let soltar: ((s: SesionDemonio) => void) | undefined;
    const s = new SesionFalsa();
    const { puerto } = await montar(
      () =>
        new Promise((r) => {
          soltar = r;
        }),
    );
    const ws = conectar(puerto);
    expect(await saludo(ws)).toBe("abierto");
    await hasta(() => soltar !== undefined);
    // {"x":"…"} son 8 bytes más el texto.
    const trozo = JSON.stringify({ x: "a".repeat(MAX_ESPERA / 4 - 8) });
    expect(Buffer.byteLength(trozo) * 4).toBe(MAX_ESPERA);
    for (let i = 0; i < 4; i++) ws.send(trozo);
    await leidoPorElPuente(ws);
    soltar?.(s);
    await hasta(() => s.enviados.length === 4);
    expect(ws.readyState).toBe(ws.OPEN);
  });

  it("tras decidir cerrar, lo que ya venía de camino no pasa", async () => {
    const { puerto, sesiones } = await montar();
    const ws = conectar(puerto);
    expect(await saludo(ws)).toBe("abierto");
    await hasta(() => sesiones.length === 1);
    const c = cierre(ws);
    ws.send("{no");
    ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "kb/node_update" }));
    expect((await c).codigo).toBe(1007);
    expect(sesiones[0]?.enviados).toEqual([]);
  });

  it("un mensaje más grande que un marco del demonio: 1009", async () => {
    const { puerto, sesiones } = await montar();
    const ws = conectar(puerto);
    expect(await saludo(ws)).toBe("abierto");
    // Un error del WebSocket sin oyente sería una excepción sin capturar: tumbaría el puente.
    const sueltas: Error[] = [];
    const mirar = (e: Error) => sueltas.push(e);
    process.on("uncaughtExceptionMonitor", mirar);
    try {
      const c = cierre(ws);
      ws.send(JSON.stringify({ x: "a".repeat(MAX_CUERPO) }));
      expect((await c).codigo).toBe(1009);
      await hasta(() => sesiones[0]?.cerrada === true);
      expect(sesiones[0]?.enviados).toEqual([]);
      expect(sueltas).toEqual([]);
    } finally {
      process.off("uncaughtExceptionMonitor", mirar);
    }
  });
});

describe("cada lado se entera cuando el otro cae", () => {
  it("el navegador cierra: la sesión se cierra", async () => {
    const { puerto, sesiones } = await montar();
    const ws = conectar(puerto);
    expect(await saludo(ws)).toBe("abierto");
    await hasta(() => sesiones.length === 1);
    ws.close();
    await hasta(() => sesiones[0]?.cerrada === true);
  });

  it("el navegador cierra antes de que haya sesión: la sesión se cierra al llegar", async () => {
    let soltar: (s: SesionDemonio) => void = () => undefined;
    const s = new SesionFalsa();
    const { puerto } = await montar(
      () =>
        new Promise((r) => {
          soltar = r;
        }),
    );
    const ws = conectar(puerto);
    expect(await saludo(ws)).toBe("abierto");
    const c = cierre(ws);
    ws.close();
    await c;
    // El puente ya vio el cierre (ws lo quita de sus clientes al emitir "close").
    await hasta(() => puente?.abiertos() === 0);
    soltar(s);
    await hasta(() => s.cerrada);
  });

  it("la sesión muere: el WebSocket se cierra con 1011 y el motivo", async () => {
    const { puerto, sesiones } = await montar();
    const ws = conectar(puerto);
    expect(await saludo(ws)).toBe("abierto");
    await hasta(() => sesiones.length === 1);
    const c = cierre(ws);
    sesiones[0]?.morir(new Error("el demonio cerró la conexión"));
    expect(await c).toEqual({ codigo: 1011, motivo: "demonio: el demonio cerró la conexión" });
  });

  it("un motivo largo se corta: el cierre no falla", async () => {
    const { puerto, sesiones } = await montar();
    const ws = conectar(puerto);
    expect(await saludo(ws)).toBe("abierto");
    await hasta(() => sesiones.length === 1);
    const c = cierre(ws);
    sesiones[0]?.morir(new Error("ñ".repeat(200)));
    const { codigo, motivo } = await c;
    expect(codigo).toBe(1011);
    expect(motivo).toBe(motivoCorto(`demonio: ${"ñ".repeat(200)}`));
  });

  it("no hay sesión con el demonio: 1011", async () => {
    const { puerto } = await montar(() => Promise.reject(new Error("connect ECONNREFUSED")));
    const ws = conectar(puerto);
    expect(await saludo(ws)).toBe("abierto");
    const c = cierre(ws);
    expect(await c).toEqual({
      codigo: 1011,
      motivo: "sin sesión con el demonio: connect ECONNREFUSED",
    });
  });

  it("un abrir que falla sin promesa: 1011, y el puente sigue", async () => {
    let veces = 0;
    const { puerto } = await montar(() => {
      veces++;
      if (veces === 1) throw new Error("ENOENT: no está la clave");
      return Promise.resolve(new SesionFalsa());
    });
    const ws = conectar(puerto);
    expect(await saludo(ws)).toBe("abierto");
    expect(await cierre(ws)).toEqual({
      codigo: 1011,
      motivo: "sin sesión con el demonio: ENOENT: no está la clave",
    });
    expect(await saludo(conectar(puerto))).toBe("abierto");
  });

  it("cerrar el puente cierra los WebSocket abiertos y sus sesiones", async () => {
    const { puerto, sesiones } = await montar();
    const ws = conectar(puerto);
    expect(await saludo(ws)).toBe("abierto");
    await hasta(() => sesiones.length === 1);
    const c = cierre(ws);
    await puente?.cerrar();
    puente = undefined;
    // Cuando cerrar() resuelve, la sesión ya está cerrada.
    expect(sesiones[0]?.cerrada).toBe(true);
    expect((await c).codigo).toBe(1006);
  });

  it("motivoCorto: no depende de lo largo del motivo", () => {
    // 30 000 caracteres: lo bastante para que un corte que crece con el motivo (cuadrático: unos
    // segundos aquí) se vea, y no tanto que una prueba que falla no termine. Un motivo de verdad
    // puede ser de 10 MiB (el identificador de un mensaje rechazado).
    const largo = "el identificador mae-web/" + "a".repeat(30_000);
    const t = performance.now();
    const corto = motivoCorto(largo);
    expect(performance.now() - t).toBeLessThan(50);
    expect(Buffer.byteLength(corto)).toBe(123);
  });

  it("motivoCorto: cabe en 123 bytes sin partir un carácter", () => {
    const largo = "ñ".repeat(100) + "🦤".repeat(10);
    const corto = motivoCorto(largo);
    expect(Buffer.byteLength(corto)).toBeLessThanOrEqual(123);
    expect(Buffer.byteLength(corto)).toBeGreaterThan(119);
    expect(largo.startsWith(corto)).toBe(true);
    expect(corto).toBe(corto.toWellFormed());
    expect(motivoCorto("corto")).toBe("corto");
  });
});
