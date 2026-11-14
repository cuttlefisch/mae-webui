// SPDX-License-Identifier: GPL-3.0-or-later
// Cómo abre el SharedWorker cada conexión del proveedor, según lo que dice la página (parametros.ts):
// por C (ADR-0004, enmienda del 2026-11-14), con la ruta de /ws en el mismo origen que el SharedWorker;
// o por el puente de desarrollo, con su URL (hasta que se quite).
//
// Con C, el token va a /ws/ticket: tiene que ser del mismo origen, o se mandaría a otro sitio. Una URL
// que no lo es no se abre nunca (la conexión falla y lo dice).
import { conexionWebSocket, type WebSocketMinimo } from "./conexion.ts";
import type { Conexion } from "./proveedor.ts";
import {
  conexionC,
  type FuenteDeToken,
  fuenteDeTokenDesarrollo,
  type OpcionesC,
} from "./transporte-c.ts";

export interface ConfiguracionConexion {
  editor: string;
  /** La de parametros.ts: la ruta de /ws (C) o la URL del puente (ws://…). */
  url: string;
}

export interface Dependencias {
  crearWebSocket?: (url: string, protocolos?: string[]) => WebSocketMinimo;
  /** La fuente de tokens (si no, la de desarrollo: el servidor de Vite del mismo origen). */
  fuente?: (editor: string, origen: string) => FuenteDeToken;
  pedir?: OpcionesC["pedir"];
}

/** Si la URL es la del puente (absoluta, ws: o wss:). */
export function esDelPuente(url: string): boolean {
  return /^wss?:\/\//i.test(url);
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
  if (esDelPuente(c.url)) return () => conexionWebSocket(() => crear(c.url));
  return async () => {
    const url = urlC(c.url, origen);
    const fuente = (d.fuente ?? fuenteDeTokenDesarrollo)(c.editor, origen);
    return conexionC({
      url,
      fuente,
      crearWebSocket: (u, p) => crear(u, p),
      ...(d.pedir ? { pedir: d.pedir } : {}),
    });
  };
}
