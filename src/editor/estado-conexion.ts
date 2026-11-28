// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que dice la cabecera del estado de la conexión con MAE (el del proveedor, en data-estado para el
// estilo y las pruebas), en palabras: nunca el nombre interno del estado.
import type { EstadoProveedor } from "./proveedor.ts";

export const TEXTO_CONEXION: Readonly<Record<EstadoProveedor, string>> = {
  conectando: "Conectando…",
  "en-linea": "Conectado",
  sincronizando: "Guardando…",
  "sin-conexion": "Sin conexión",
  bloqueado: "Detenido",
  cerrado: "Cerrado",
};

/** El texto del estado, con su detalle si lo hay (el porqué, que ya está en palabras). */
export function textoDeConexion(estado: string, detalle?: string): string {
  const base = (TEXTO_CONEXION as Record<string, string | undefined>)[estado] ?? estado;
  return detalle ? `${base}: ${detalle}` : base;
}
