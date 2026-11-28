// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que dice la cabecera de la conexión con MAE y de lo escrito (el estado del proveedor, en
// data-estado para el estilo y las pruebas), en palabras: si está todo guardado, si se está guardando,
// si espera a la conexión o a la clave. Nunca el nombre interno del estado. Y lo que dice la página de
// un nodo parado o de solo lectura.
import { MENSAJE_SIN_CLAVE, type ModoNodo } from "./mensajes.ts";
import type { EstadoProveedor } from "./proveedor.ts";

export const TEXTO_CONEXION: Readonly<Record<EstadoProveedor, string>> = {
  conectando: "Conectando…",
  "en-linea": "Conectado",
  sincronizando: "Guardando…",
  "sin-conexion": "Sin conexión",
  bloqueado: "Detenido",
  cerrado: "Cerrado",
};

export const TODO_GUARDADO = "Conectado · todo guardado";
export const SE_GUARDARA = "Sin conexión · lo escrito se guardará al volver";
export const ABRE_TU_CLAVE = "Abre tu clave para guardar";

/**
 * El texto del estado. `pendiente` (del SharedWorker): hay algo sin mandar. Con el detalle de un estado
 * parado (el porqué, que ya está en palabras) detrás.
 */
export function textoDeConexion(estado: string, detalle?: string, pendiente?: boolean): string {
  if (detalle === MENSAJE_SIN_CLAVE) return ABRE_TU_CLAVE;
  if (estado === "en-linea" && !detalle) return pendiente === true ? "Guardando…" : TODO_GUARDADO;
  if (estado === "sin-conexion" && pendiente === true) return SE_GUARDARA;
  if (estado === "sincronizando" && !detalle) return "Guardando…";
  const base = (TEXTO_CONEXION as Record<string, string | undefined>)[estado] ?? estado;
  return detalle ? `${base}: ${detalle}` : base;
}

/** Lo que dice la página de un nodo que no se puede editar, o null si se puede. */
export function textoDeModo(m: ModoNodo): string | null {
  if (m.parado) {
    return m.parado.motivo === "retirado"
      ? "Esta página ya no está en la KB."
      : `Esta página está parada: ${m.parado.mensaje}`;
  }
  return m.soloLectura ? "Solo lectura: puedes leerla, no cambiarla." : null;
}

/** Quién más está en la página, por su nombre (sin repetir, en orden), o nada si no hay nadie. */
export function textoDePresentes(nombres: readonly string[]): string {
  const unicos = [...new Set(nombres.filter((n) => n.trim() !== ""))].sort((a, b) =>
    a.localeCompare(b, "es"),
  );
  return unicos.length === 0 ? "" : `En esta página: ${unicos.join(", ")}`;
}
