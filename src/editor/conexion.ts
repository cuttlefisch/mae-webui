// SPDX-License-Identifier: GPL-3.0-or-later
// Una Conexion del proveedor sobre un WebSocket con la API estándar: la del navegador (en el
// SharedWorker) o la de `ws` en las pruebas de Node. Un objeto JSON-RPC por mensaje de texto.
import type { Conexion } from "./proveedor.ts";

/** Lo que se usa de un WebSocket (la API del navegador; `ws` también la tiene). */
export interface WebSocketMinimo {
  readonly readyState: number;
  /** El subprotocolo que eligió el servidor ("" si ninguno). */
  readonly protocol?: string;
  send(datos: string): void;
  close(codigo?: number, motivo?: string): void;
  addEventListener(tipo: "open" | "error", f: () => void): void;
  addEventListener(tipo: "message", f: (e: { data: unknown }) => void): void;
  addEventListener(tipo: "close", f: (e: { code: number; reason: string }) => void): void;
}

const ABIERTO = 1;

/**
 * El demonio no admite esta sesión, y reconectar no lo arregla (la cuenta del proveedor sin vincular,
 * fuera del grupo, o un demonio que aún no admite sus tokens en /ws): el proveedor termina con el
 * mensaje, sin bucle de reconexión. `tipo`: el kind de MAE.
 */
export class SesionRechazada extends Error {
  override name = "SesionRechazada";
  readonly tipo: string;
  constructor(tipo: string, mensaje: string) {
    super(mensaje);
    this.tipo = tipo;
  }
}

/**
 * Un mensaje que no cabe en una trama del demonio (limits.max_frame_bytes de session/hello, en C): no
 * se manda. Falla esa petición, no la conexión (si llegara una, el demonio cerraría el socket: 1009).
 */
export class TramaDemasiadoGrande extends Error {
  override name = "TramaDemasiadoGrande";
  readonly bytes: number;
  readonly tope: number;
  constructor(bytes: number, tope: number) {
    super(
      `un mensaje de ${String(bytes)} bytes no cabe en una trama del demonio (${String(tope)})`,
    );
    this.bytes = bytes;
    this.tope = tope;
  }
}

/** Lanza TramaDemasiadoGrande si `texto` pasa de `tope` bytes de UTF-8 (sin tope, nunca). */
export function comprobarTrama(texto: string, tope: number | undefined): void {
  if (tope === undefined) return;
  // Una unidad UTF-16 son 3 bytes de UTF-8 como mucho (un par sustituto, 4 por 2): si así cabe, no
  // hace falta codificarlo.
  if (texto.length * 3 <= tope) return;
  const n = new TextEncoder().encode(texto).length;
  if (n > tope) throw new TramaDemasiadoGrande(n, tope);
}

/** Abre el WebSocket y resuelve cuando está abierto; rechaza si se cierra antes. */
export function conexionWebSocket(crear: () => WebSocketMinimo): Promise<Conexion> {
  return new Promise((resolver, rechazar) => {
    const ws = crear();
    const oyentes: ((m: Record<string, unknown>) => void)[] = [];
    // Lo que llega antes de que haya quién lo lea (con `ws` de Node, la primera trama puede llegar en
    // la misma vuelta que la apertura, antes de que quien abrió ponga su oyente): en orden, al primero.
    const cola: Record<string, unknown>[] = [];
    const alCerrar: ((motivo: string, codigo?: number) => void)[] = [];
    let cerrada = false;
    let codigoCierre: number | undefined;
    const cerrar = (motivo: string, codigo?: number) => {
      if (cerrada) return;
      cerrada = true;
      codigoCierre = codigo;
      for (const o of alCerrar.splice(0)) o(motivo, codigo);
    };
    ws.addEventListener("open", () => {
      resolver({
        enviar(m) {
          if (ws.readyState === ABIERTO) ws.send(JSON.stringify(m));
        },
        alRecibir(o) {
          oyentes.push(o);
          for (const m of cola.splice(0)) o(m);
        },
        alCerrar(o) {
          if (cerrada) o("cerrada", codigoCierre);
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
      if (oyentes.length === 0) cola.push(m as Record<string, unknown>);
      else for (const o of oyentes) o(m as Record<string, unknown>);
    });
    ws.addEventListener("close", (e) => {
      rechazar(new Error(`WebSocket cerrado antes de abrir (${String(e.code)} ${e.reason})`));
      cerrar(`${String(e.code)} ${e.reason}`.trim(), e.code);
    });
    ws.addEventListener("error", () => undefined);
  });
}

/**
 * El servidor no dio el ticket porque esta persona pidió demasiados (429, su tope por minuto): está, y pide
 * esperar. Se reintenta como un corte; en la primera conexión, sin decir «sin conexión» (#28).
 */
export class TicketThrottled extends Error {
  override name = "TicketThrottled";
}

/**
 * La sesión se cerró antes de session/hello, con su código si lo hubo: el demonio cierra con 4410
 * (key_revoked) en lugar de saludar si la clave se revocó al abrir (ADR-098, enmienda 5), y quien
 * conecta lo tiene que saber como un 4410 de después, no como un corte.
 */
export class CerradaAntesDelSaludo extends Error {
  override name = "CerradaAntesDelSaludo";
  readonly codigo: number | undefined;
  constructor(motivo: string, codigo?: number) {
    super(`se cerró antes de session/hello (${motivo})`);
    this.codigo = codigo;
  }
}
