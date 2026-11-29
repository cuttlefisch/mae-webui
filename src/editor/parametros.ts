// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que comparten las vistas del editor y la página de la clave: la KB sale de la ruta (rutas.ts,
// ADR-0020) y, en desarrollo, el editor de la consulta (?editor=editor-b: las identidades de prueba);
// con ellos, el SharedWorker (uno por navegador, editor y KB: el nombre lo dice, ADR-0004) y los
// enlaces entre las vistas.
//
// El transporte es C (ADR-0004, enmienda del 2026-11-14), el único: el SharedWorker habla con
// el demonio por el mismo origen que la página (/mae/ws: el servidor de Vite lo pasa al demonio). La URL
// no elige otro: «transporte» y «puente» (los del puente de desarrollo, quitado) no cuentan.

import { rutaDe, type Ruta } from "./rutas.ts";

export interface Parametros {
  editor: string;
  kb: string;
  /**
   * La ruta de /ws en el mismo origen, con el editor y la KB en la consulta: el servidor de Vite la
   * quita antes de pasarla al demonio, y la usa para cortar la conexión de una KB en las pruebas
   * (desarrollo/pasarela-c.ts). Nunca lleva un token ni un ticket.
   */
  url: string;
  /**
   * Lo que cada enlace entre vistas lleva en la consulta: "?editor=<editor>" si la URL lo traía (las
   * identidades de prueba), y si no, nada.
   */
  consulta: string;
}

/**
 * El kb-id que acepta el demonio (el mismo que mira el servidor: src/servicio/bff/rutas.ts, esKbId).
 * Uno que no lo es (un punto que se coló al copiar el enlace, p. ej.) no se une a nada: el demonio
 * contestaría «no existe», y la página diría otra cosa.
 */
const KB_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Si `kb` es un kb-id que el demonio acepta. */
export const esKbValida = (kb: string): boolean => KB_ID.test(kb);

/** Lo que lanza una página con una KB que no vale, para no seguir (exigirKbValida). */
export class KbNoValida extends Error {
  constructor() {
    super("KB no válida");
    this.name = "KbNoValida";
  }
}

/**
 * Para la página si la KB de la URL no vale: lo dice en `estado` (el #estado de la página, si lo hay)
 * y lanza KbNoValida, antes de abrir el SharedWorker o de pedir nada.
 */
export function exigirKbValida(p: Parametros, estado: HTMLElement | null): void {
  if (esKbValida(p.kb)) return;
  if (estado !== null) {
    estado.dataset["estado"] = "bloqueado";
    estado.textContent = "KB no válida: revisa el enlace (solo minúsculas, cifras y «-»)";
  }
  throw new KbNoValida();
}

/** La ruta de /ws en el servidor de Vite (desarrollo/pasarela-c.ts). */
export const RUTA_C = "/mae/ws";

/**
 * Los parámetros de la KB `kb` (la de la ruta) con la consulta `busqueda` (location.search): el editor,
 * "editor-a" si no lo dice.
 */
export function leerParametros(kb: string, busqueda: string): Parametros {
  const dicho = new URLSearchParams(busqueda).get("editor");
  const editor = dicho ?? "editor-a";
  return {
    editor,
    kb,
    url: `${RUTA_C}?${new URLSearchParams({ editor, kb }).toString()}`,
    consulta: dicho === null ? "" : `?${new URLSearchParams({ editor }).toString()}`,
  };
}

/**
 * El nombre del SharedWorker: el mismo para todas las vistas y la página de la clave, así comparten
 * proveedor, nodos y sesión. Cada parte, codificada: "a/b" y "c" no dan lo mismo que "a" y "b/c".
 */
export function nombreTrabajador({ editor, kb }: Parametros): string {
  return ["mae-web", editor, kb, "c"].map(encodeURIComponent).join("/");
}

/** Una vista, sin su KB (la de los parámetros). */
export type VistaDeKb =
  | { vista: "indice" }
  | { vista: "nodo"; nodo: string }
  | { vista: "revisiones" }
  | { vista: "plantas" }
  | { vista: "clave" };

/** El enlace a una vista de la misma KB, con la consulta de la URL. */
export function enlace(p: Parametros, v: VistaDeKb): string {
  const r: Ruta = { ...v, kb: p.kb };
  return `${rutaDe(r)}${p.consulta}`;
}

/** El enlace al editor de un nodo. */
export const enlaceEditor = (p: Parametros, nodo: string): string =>
  enlace(p, { vista: "nodo", nodo });

/** El enlace al índice de la KB. */
export const enlaceIndice = (p: Parametros): string => enlace(p, { vista: "indice" });

/** El enlace a la revisión de documentos de la KB. */
export const enlaceRevision = (p: Parametros): string => enlace(p, { vista: "revisiones" });

/** El enlace a la página de la clave (ADR-0017): con el mismo SharedWorker, la misma sesión. */
export const enlaceClave = (p: Parametros): string => enlace(p, { vista: "clave" });

/**
 * El enlace a lo mismo en el lector (el servicio de lectura), si está configurado: `base` es su origen
 * (http o https, sin ruta, consulta ni ancla); `nodo`, la página de un nodo, y sin él, el índice de la
 * KB. Sin base, o con una que no es un origen, no hay enlace (null).
 */
export function enlaceLector(base: string, kb: string, nodo?: string): string | null {
  let u: URL;
  try {
    u = new URL(base);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.pathname !== "/" || u.search !== "" || u.hash !== "" || u.username !== "") return null;
  const resto = nodo === undefined ? "" : encodeURIComponent(nodo);
  return `${u.origin}/${encodeURIComponent(kb)}/${resto}`;
}

declare const __MAE_WEB_LECTOR__: unknown;

/** El origen del lector, de la configuración (vite.config.ts, MAE_WEB_LECTOR_URL); "" si no hay. */
export function baseLector(): string {
  return typeof __MAE_WEB_LECTOR__ === "string" ? __MAE_WEB_LECTOR__ : "";
}
