// SPDX-License-Identifier: GPL-3.0-or-later
// Una Conexion del proveedor sobre un WebSocket con la API estándar: la del navegador (en el
// SharedWorker) o la de `ws` en las pruebas de Node. Un objeto JSON-RPC por mensaje de texto.
import type { Conexion } from "./proveedor.ts";

/** Lo que se usa de un WebSocket (la API del navegador; `ws` también la tiene). */
export interface WebSocketMinimo {
  readonly readyState: number;
  send(datos: string): void;
  close(codigo?: number, motivo?: string): void;
  addEventListener(tipo: "open" | "error", f: () => void): void;
  addEventListener(tipo: "message", f: (e: { data: unknown }) => void): void;
  addEventListener(tipo: "close", f: (e: { code: number; reason: string }) => void): void;
}

const ABIERTO = 1;

/** Abre el WebSocket y resuelve cuando está abierto; rechaza si se cierra antes. */
export function conexionWebSocket(crear: () => WebSocketMinimo): Promise<Conexion> {
  return new Promise((resolver, rechazar) => {
    const ws = crear();
    const oyentes: ((m: Record<string, unknown>) => void)[] = [];
    const alCerrar: ((motivo: string) => void)[] = [];
    let cerrada = false;
    const cerrar = (motivo: string) => {
      if (cerrada) return;
      cerrada = true;
      for (const o of alCerrar.splice(0)) o(motivo);
    };
    ws.addEventListener("open", () => {
      resolver({
        enviar(m) {
          if (ws.readyState === ABIERTO) ws.send(JSON.stringify(m));
        },
        alRecibir(o) {
          oyentes.push(o);
        },
        alCerrar(o) {
          if (cerrada) o("cerrada");
          else alCerrar.push(o);
        },
        cerrar() {
          ws.close();
          cerrar("cerrada por el proveedor");
        },
      });
    });
    ws.addEventListener("message", (e) => {
      if (typeof e.data !== "string") {
        // Un WebSocket de navegador solo cierra con 1000 o 3000-4999 (con otro código lanza).
        ws.close(4003, "solo mensajes de texto");
        return;
      }
      let m: unknown;
      try {
        m = JSON.parse(e.data);
      } catch {
        ws.close(4007, "el mensaje no es JSON");
        return;
      }
      if (typeof m !== "object" || m === null || Array.isArray(m)) return;
      for (const o of oyentes) o(m as Record<string, unknown>);
    });
    ws.addEventListener("close", (e) => {
      rechazar(new Error(`WebSocket cerrado antes de abrir (${String(e.code)} ${e.reason})`));
      cerrar(`${String(e.code)} ${e.reason}`.trim());
    });
    ws.addEventListener("error", () => undefined);
  });
}
