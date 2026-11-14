// SPDX-License-Identifier: GPL-3.0-or-later
// La conexión del proveedor sobre un WebSocket (src/editor/conexion.ts), con un WebSocket de mentira.
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import {
  comprobarTrama,
  conexionWebSocket,
  TramaDemasiadoGrande,
  type WebSocketMinimo,
} from "../../src/editor/conexion.ts";

class WsFalso implements WebSocketMinimo {
  readyState = 0;
  readonly enviados: string[] = [];
  cerradoCon: [number | undefined, string | undefined] | undefined;
  private readonly oyentes = new Map<string, ((e: never) => void)[]>();
  send(datos: string): void {
    this.enviados.push(datos);
  }
  close(codigo?: number, motivo?: string): void {
    this.cerradoCon = [codigo, motivo];
  }
  addEventListener(tipo: string, f: (e: never) => void): void {
    this.oyentes.set(tipo, [...(this.oyentes.get(tipo) ?? []), f]);
  }
  emitir(tipo: string, e?: unknown): void {
    if (tipo === "open") this.readyState = 1;
    if (tipo === "close") this.readyState = 3;
    for (const f of this.oyentes.get(tipo) ?? []) f(e as never);
  }
}

describe("conexionWebSocket", () => {
  it("resuelve al abrir; manda y recibe un objeto JSON por mensaje", async () => {
    const ws = new WsFalso();
    const abriendo = conexionWebSocket(() => ws);
    ws.emitir("open");
    const c = await abriendo;
    const recibidos: unknown[] = [];
    c.alRecibir((m) => recibidos.push(m));
    c.enviar({ jsonrpc: "2.0", id: 1, method: "$/ping" });
    expect(ws.enviados).toEqual(['{"jsonrpc":"2.0","id":1,"method":"$/ping"}']);
    ws.emitir("message", { data: '{"id":1,"result":"pong"}' });
    // Lo que no es un objeto JSON-RPC no llega al proveedor.
    ws.emitir("message", { data: "[1,2]" });
    ws.emitir("message", { data: "null" });
    expect(recibidos).toEqual([{ id: 1, result: "pong" }]);
    expect(ws.cerradoCon).toBeUndefined();
  });

  it("rechaza si se cierra antes de abrir", async () => {
    const ws = new WsFalso();
    const abriendo = conexionWebSocket(() => ws);
    ws.emitir("close", { code: 1006, reason: "" });
    await expect(abriendo).rejects.toThrow(/antes de abrir/);
  });

  it("lo que no es JSON o no es texto cierra la conexión", async () => {
    for (const [data, codigo] of [
      ["{no", 4007],
      [new Uint8Array([1]), 4003],
    ] as const) {
      const ws = new WsFalso();
      const abriendo = conexionWebSocket(() => ws);
      ws.emitir("open");
      await abriendo;
      ws.emitir("message", { data });
      expect(ws.cerradoCon?.[0]).toBe(codigo);
    }
  });

  it("con un WebSocket estándar (el del navegador), lo que no vale cierra sin lanzar", async () => {
    // El WebSocket de Node es el de WHATWG, como el del navegador: close() solo acepta 1000 o
    // 3000-4999, y con otro código lanza (dentro del oyente, sin cerrar nada).
    const servidor = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await once(servidor, "listening");
    const { port } = servidor.address() as AddressInfo;
    servidor.on("connection", (ws) => {
      ws.send(Buffer.from([1, 2]), { binary: true });
    });
    try {
      const nativo = new globalThis.WebSocket(`ws://127.0.0.1:${String(port)}`);
      const cerrado = new Promise<number>((r) => {
        nativo.addEventListener("close", (e) => {
          r(e.code);
        });
      });
      await conexionWebSocket(() => nativo);
      expect(await cerrado).toBe(4003);
    } finally {
      servidor.close();
    }
  });

  it("avisa una vez al cerrarse, por cualquier lado, y también a quien llega tarde", async () => {
    const ws = new WsFalso();
    const abriendo = conexionWebSocket(() => ws);
    ws.emitir("open");
    const c = await abriendo;
    const motivos: string[] = [];
    c.alCerrar((m) => motivos.push(m));
    ws.emitir("close", { code: 1011, reason: "demonio: se fue" });
    ws.emitir("close", { code: 1011, reason: "otra vez" });
    expect(motivos).toEqual(["1011 demonio: se fue"]);
    c.alCerrar((m) => motivos.push(`tarde: ${m}`));
    expect(motivos).toEqual(["1011 demonio: se fue", "tarde: cerrada"]);
    // Cerrada, no manda nada.
    c.enviar({ id: 2 });
    expect(ws.enviados).toEqual([]);

    const ws2 = new WsFalso();
    const abriendo2 = conexionWebSocket(() => ws2);
    ws2.emitir("open");
    const c2 = await abriendo2;
    const motivos2: string[] = [];
    c2.alCerrar((m) => motivos2.push(m));
    c2.cerrar();
    expect(ws2.cerradoCon).toBeDefined();
    expect(motivos2).toEqual(["cerrada por el proveedor"]);
  });

  it("el cierre lleva su código, también a quien llega tarde (el proveedor decide por él: 4403, 1009)", async () => {
    const ws = new WsFalso();
    const abriendo = conexionWebSocket(() => ws);
    ws.emitir("open");
    const c = await abriendo;
    const cierres: [string, number | undefined][] = [];
    c.alCerrar((m, codigo) => cierres.push([m, codigo]));
    ws.emitir("close", { code: 1009, reason: "" });
    c.alCerrar((m, codigo) => cierres.push([`tarde: ${m}`, codigo]));
    expect(cierres).toEqual([
      ["1009", 1009],
      ["tarde: cerrada", 1009],
    ]);
  });

  it("lo que llega antes de que haya oyente se guarda y llega en orden al primero", async () => {
    const ws = new WsFalso();
    const abriendo = conexionWebSocket(() => ws);
    ws.emitir("open");
    // En la misma vuelta que la apertura (con `ws` de Node puede pasar).
    ws.emitir("message", { data: '{"n":1}' });
    ws.emitir("message", { data: '{"n":2}' });
    const c = await abriendo;
    const recibidos: unknown[] = [];
    c.alRecibir((m) => recibidos.push(m["n"]));
    ws.emitir("message", { data: '{"n":3}' });
    expect(recibidos).toEqual([1, 2, 3]);
  });
});

describe("comprobarTrama", () => {
  it("cuenta bytes de UTF-8, no unidades: justo en el tope cabe, uno más no", () => {
    expect(() => {
      comprobarTrama("a".repeat(10), 10);
    }).not.toThrow();
    expect(() => {
      comprobarTrama("a".repeat(11), 10);
    }).toThrow(TramaDemasiadoGrande);
    // «ñ» son dos bytes; «𝄞», dos unidades y cuatro bytes.
    expect(() => {
      comprobarTrama("ñ".repeat(5), 10);
    }).not.toThrow();
    expect(() => {
      comprobarTrama("ñ".repeat(6), 10);
    }).toThrow(/12 bytes/);
    expect(() => {
      comprobarTrama("𝄞".repeat(3), 11);
    }).toThrow(/12 bytes/);
    expect(() => {
      comprobarTrama("x".repeat(10_000), undefined);
    }).not.toThrow();
  });
});
