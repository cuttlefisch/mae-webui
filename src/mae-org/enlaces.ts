// SPDX-License-Identifier: GPL-3.0-or-later
// El mapa de enlaces de una KB (identificador de nodo → destino), una de las entradas de la
// composición. La vista previa y la página tienen que componer con las mismas entradas: las dos lo
// sacan de aquí, y de ningún otro sitio.
//
// La URL de un nodo la da quien compone, porque depende de dónde se lee: en la app, la ruta de la
// página (parametros.ts, enlacePagina), la única que sirve el servidor; en el almacén de lectura de
// desarrollo (src/lector), la raíz del sitio y el identificador (hrefNodo), que sirve su servidor.
import type { MaeOrg } from "mae-org";
import type { Destino } from "./componer";

/**
 * Si el nodo puede tener URL. "." y ".." no: como tramo de ruta, el navegador los quita (y también
 * escritos %2E o %2E%2E, que la norma WHATWG URL trata igual), así que "/.." sería la raíz. Codificar
 * el punto, como en los nombres de fichero del almacén, no basta aquí.
 */
export function tieneUrl(id: string): boolean {
  return id !== "." && id !== "..";
}

/** La URL de la página de un nodo. Lanza para un nodo que no puede tenerla (ver tieneUrl). */
export function hrefNodo(id: string): string {
  if (!tieneUrl(id)) throw new RangeError(`el nodo "${id}" no puede tener URL`);
  return `/${encodeURIComponent(id)}`;
}

/**
 * El mapa de enlaces de los nodos de una KB, con su título, y la URL de cada uno según `hrefDe` (por
 * omisión, hrefNodo). Un nodo sin URL posible se queda fuera: un enlace a él sale sin resolver (como a
 * uno que no existe), nunca hacia otra página.
 */
export function mapaDeEnlaces(
  nodos: readonly { id: string; titulo: string }[],
  hrefDe: (id: string) => string = hrefNodo,
): Record<string, Destino> {
  return Object.fromEntries(
    nodos.filter((n) => tieneUrl(n.id)).map((n) => [n.id, { href: hrefDe(n.id), title: n.titulo }]),
  );
}

/** Cuántos identificadores sin destino da unresolvedIds, como mucho. */
export const MAX_UNRESOLVED = 200;

/**
 * Los identificadores de los enlaces [[id:…]] de `texto` que no están en `enlaces`: los que podrían
 * ser de otra KB (src/editor/cross-kb-links.ts). Sin repetir, en el orden del texto, como mucho
 * MAX_UNRESOLVED.
 */
export function unresolvedIds(
  maeOrg: MaeOrg,
  texto: string,
  enlaces: Readonly<Record<string, Destino>>,
): string[] {
  if (!texto.includes("id:")) return [];
  const seen = new Set<string>();
  for (const l of maeOrg.semantics({ text: texto }).semantics.links) {
    if (l.kind !== "kb" || l.target === "" || Object.hasOwn(enlaces, l.target)) continue;
    seen.add(l.target);
    if (seen.size >= MAX_UNRESOLVED) break;
  }
  return [...seen];
}
