// SPDX-License-Identifier: GPL-3.0-or-later
// Ir y volver de la página de la clave (ADR-0017, enmienda del 2026-12-04): el enlace a ella lleva la
// vista de la que se viene (?volver=<ruta>), y, con la clave creada y el acceso a la KB, se vuelve a
// esa vista con «clave-nueva=1» (app.ts dice entonces «Tu clave está lista»). Solo lo puro, para las
// pruebas: la página (clave-pagina.ts) y la carcasa (app.ts) lo usan.
import type { EstadoDeLaCuenta } from "./clave-vista.ts";
import type { Motivo } from "./mensajes.ts";
import { enlace, enlaceIndice, type Parametros } from "./parametros.ts";
import { leerRuta, rutaDe, type Ruta } from "./rutas.ts";

/** Lo que lleva la consulta de la vista a la que se vuelve con la clave recién creada. */
export const CLAVE_NUEVA = "clave-nueva";

/** El enlace a la página de la clave desde la vista `r` (para volver a ella). */
export function enlaceClaveDesde(p: Parametros, r: Ruta): string {
  const base = enlace(p, { vista: "clave" });
  if (r.vista === "clave" || r.kb !== p.kb) return base;
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}${new URLSearchParams({ volver: rutaDe(r) }).toString()}`;
}

/**
 * Adónde se vuelve con la clave creada: la vista de `volver` (un pathname) si es una de esta misma KB
 * (y no la página de la clave); si no, su índice. Con la consulta de la KB y «clave-nueva=1». Nada de
 * fuera del editor: un enlace no puede llevar a otro sitio.
 */
export function destinoAlVolver(p: Parametros, volver: string | null): string {
  const r = volver === null ? null : leerRuta(volver);
  const ruta =
    r !== null && r.kb === p.kb && r.vista !== "clave"
      ? rutaDe(r)
      : enlaceIndice({ ...p, consulta: "" });
  const consulta = new URLSearchParams(p.consulta);
  consulta.set(CLAVE_NUEVA, "1");
  return `${ruta}?${consulta.toString()}`;
}

/**
 * Lo que dice del acceso a la KB el estado de la conexión del SharedWorker: unida («dentro»), parada
 * porque la cuenta no tiene clave vinculada («sin-vincular»), o lo demás (undefined).
 */
export function accesoDe(estado: string, motivo: Motivo | undefined): EstadoDeLaCuenta["acceso"] {
  if (estado === "en-linea" || estado === "sincronizando") return "dentro";
  if (estado === "bloqueado" && motivo === "sin-vincular") return "sin-vincular";
  if (estado === "bloqueado" && motivo === "clave-sustituida") return "sustituida";
  return undefined;
}
