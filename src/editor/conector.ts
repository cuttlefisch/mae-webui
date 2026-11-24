// SPDX-License-Identifier: GPL-3.0-or-later
// Cómo abre el SharedWorker cada conexión del proveedor, según lo que dice la página (parametros.ts):
// por C (ADR-0004, enmienda del 2026-11-14), con la ruta de /ws en el mismo origen que el SharedWorker.
// Es el único transporte (el puente de desarrollo se quitó).
//
// El token va a /ws/ticket: tiene que ser del mismo origen, o se mandaría a otro sitio. Una URL que no
// lo es (también una absoluta, ws://…, como la del puente) no se abre nunca: la conexión falla y lo
// dice.
import type { WebSocketMinimo } from "./conexion.ts";
import type { Conexion } from "./proveedor.ts";
import {
  conexionC,
  type FuenteDeTicket,
  type FuenteDeToken,
  fuenteDeTokenDesarrollo,
  type PedirHttp,
  ticketsConToken,
  urlTicket,
} from "./transporte-c.ts";

export interface ConfiguracionConexion {
  editor: string;
  /** La de parametros.ts: la ruta de /ws de C, en el mismo origen. */
  url: string;
}

export interface Dependencias {
  crearWebSocket?: (url: string, protocolos?: string[]) => WebSocketMinimo;
  /**
   * De dónde salen los tickets (`urlWs`: la de /ws). Si no, los de desarrollo: un token del servidor de
   * Vite del mismo origen y /ws/ticket junto a /ws.
   */
  tickets?: (editor: string, origen: string, urlWs: string) => FuenteDeTicket;
  /** Sin `tickets`: la fuente de tokens (si no, la de desarrollo: el servidor de Vite). */
  fuente?: (editor: string, origen: string) => FuenteDeToken;
  pedir?: PedirHttp;
}

/**
 * La URL de /ws por C: `ruta`, en el origen `origen` (el del SharedWorker), por ws: o wss: según sea
 * http: o https:. Lanza si `ruta` llevaría a otro origen.
 */
export function urlC(ruta: string, origen: string): string {
  const base = new URL(origen);
  const u = new URL(ruta, base);
  if (u.origin !== base.origin) throw new Error("la ruta de C no es del mismo origen");
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  u.hash = "";
  return u.href;
}

/** La función que abre una conexión nueva cada vez (el proveedor la llama al conectar y reconectar). */
export function conectorPara(
  c: ConfiguracionConexion,
  origen: string,
  d: Dependencias = {},
): () => Promise<Conexion> {
  const crear =
    d.crearWebSocket ?? ((url: string, protocolos?: string[]) => new WebSocket(url, protocolos));
  return async () => {
    const url = urlC(c.url, origen);
    const tickets =
      d.tickets?.(c.editor, origen, url) ??
      ticketsConToken(
        d.fuente?.(c.editor, origen) ?? fuenteDeTokenDesarrollo(c.editor, origen, d.pedir),
        urlTicket(url),
        d.pedir,
      );
    return conexionC({ url, tickets, crearWebSocket: (u, p) => crear(u, p) });
  };
}
