// SPDX-License-Identifier: GPL-3.0-or-later
// Las direcciones de cada motor: dónde sirve el índice de etiquetas y la página de una etiqueta, qué
// filas de la lista de paridad son solo de la exportación y qué partes se sabe que aún no están. Cada
// sitio da las suyas: PARIDAD_DIRECCIONES, un JSON con estas claves. Por omisión, las de la referencia
// (el sitio construido de hoy), que lo tiene todo.
//
// - Solo de la exportación: el sitio vivo de MAE no las tiene ni las tendrá (ADR-119 de MAE, enmienda
//   2, B1 y B2): la prueba se salta con el porqué, no se juzga.
// - Pendiente: lo tendrá, pero aún no (se espera que falle). Si pasa, es un fallo: hay que quitarlo de
//   la lista, para que desde entonces se exija.
//
// Las del candidato (el sitio vivo de MAE, /kb/<kb-id>/…): pruebas/paridad/candidato/direcciones.json.
import { readFileSync } from "node:fs";

export interface Direcciones {
  /** El índice de etiquetas, desde la base del sitio (P-71, P-74). */
  etiquetas: string;
  /** La página de una etiqueta, con «{etiqueta}» donde va (P-70). */
  etiqueta: string;
  /** Fila (P-n) → por qué no está en este motor. */
  soloExportacion: Record<string, string>;
  /** Clave (la fila, o la fila y su parte: «P-02 secciones») → por qué aún no está. */
  pendientes: Record<string, string>;
  /**
   * La página de no encontrado (P-20): su lengua y el título del sitio que lleva. null: los de la
   * fijación (site.yaml), como en la referencia. El candidato da la de mae-web, que es la misma para
   * todo (no dice si la KB existe): en español y con «mae-web».
   */
  noEncontrado: { idioma: string; titulo: string } | null;
}

export const REFERENCIA: Direcciones = {
  etiquetas: "/tags/",
  etiqueta: "/tags/{etiqueta}",
  soloExportacion: {},
  pendientes: {},
  noEncontrado: null,
};

const CLAVES = new Set(Object.keys(REFERENCIA));
const FILA = /^P-\d+[a-z]?$/;
const PENDIENTE = /^P-\d+[a-z]?(?: [a-zñáéíóú]+)?$/;

function ruta(v: unknown, clave: string): string {
  if (typeof v !== "string" || !v.startsWith("/") || v.startsWith("//") || /[?#\s]/.test(v))
    throw new Error(`direcciones: «${clave}» no es una ruta desde la base del sitio`);
  return v;
}

function porque(v: unknown, clave: string, forma: RegExp): Record<string, string> {
  if (typeof v !== "object" || v === null || Array.isArray(v))
    throw new Error(`direcciones: «${clave}» no es un objeto`);
  const r: Record<string, string> = {};
  for (const [k, x] of Object.entries(v)) {
    if (!forma.test(k)) throw new Error(`direcciones: «${k}» no es una fila de la lista`);
    if (typeof x !== "string" || x.trim() === "")
      throw new Error(`direcciones: ${k}, sin su porqué`);
    r[k] = x;
  }
  return r;
}

function noEncontrado(v: unknown): Direcciones["noEncontrado"] {
  if (v === null) return null;
  const o = v as Record<string, unknown> | undefined;
  if (
    typeof o !== "object" ||
    Array.isArray(o) ||
    Object.keys(o).sort().join() !== "idioma,titulo" ||
    typeof o["idioma"] !== "string" ||
    !/^[a-z]{2,3}(?:-[A-Za-z0-9]+)*$/.test(o["idioma"]) ||
    typeof o["titulo"] !== "string" ||
    o["titulo"].trim() === ""
  )
    throw new Error("direcciones: «noEncontrado» es null o { idioma, titulo }");
  return { idioma: o["idioma"], titulo: o["titulo"] };
}

/** Las direcciones de un JSON: las de la referencia, cambiadas por las que da. */
export function leerDirecciones(texto: string): Direcciones {
  const j = JSON.parse(texto) as unknown;
  if (typeof j !== "object" || j === null || Array.isArray(j))
    throw new Error("direcciones: no es un objeto");
  for (const k of Object.keys(j)) if (!CLAVES.has(k)) throw new Error(`direcciones: «${k}»?`);
  const o = { ...REFERENCIA, ...(j as Partial<Direcciones>) };
  const d: Direcciones = {
    etiquetas: ruta(o.etiquetas, "etiquetas"),
    etiqueta: ruta(o.etiqueta, "etiqueta"),
    soloExportacion: porque(o.soloExportacion, "soloExportacion", FILA),
    pendientes: porque(o.pendientes, "pendientes", PENDIENTE),
    noEncontrado: noEncontrado(o.noEncontrado),
  };
  if (d.etiqueta.split("{etiqueta}").length !== 2)
    throw new Error("direcciones: «etiqueta» lleva {etiqueta} una vez");
  // Una fila que no está en el motor no puede estar a la vez por llegar.
  for (const k of Object.keys(d.pendientes))
    if (d.soloExportacion[k.split(" ")[0] ?? ""] !== undefined)
      throw new Error(`direcciones: ${k}, solo de la exportación y pendiente a la vez`);
  return d;
}

/** La página de la etiqueta `t`, desde la base del sitio: tal cual, como la pedía la batería. */
export function rutaEtiqueta(d: Direcciones, t: string): string {
  return d.etiqueta.replace("{etiqueta}", () => t);
}

export function direcciones(): Direcciones {
  const f = process.env["PARIDAD_DIRECCIONES"];
  return f ? leerDirecciones(readFileSync(f, "utf8")) : REFERENCIA;
}
