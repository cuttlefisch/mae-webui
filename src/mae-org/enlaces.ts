// SPDX-License-Identifier: GPL-3.0-or-later
// El mapa de enlaces de una KB (identificador de nodo → destino), una de las entradas de la
// composición. La vista previa y la página tienen que componer con las mismas entradas: las dos lo
// sacan de aquí, y de ningún otro sitio. La forma de la URL de un nodo está por
// decidir; por ahora, la raíz del sitio y el identificador (como en las pruebas de la misma composición).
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
 * El mapa de enlaces de los nodos de una KB, con su título. Un nodo sin URL posible se queda fuera:
 * un enlace a él sale sin resolver (como a uno que no existe), nunca hacia otra página.
 */
export function mapaDeEnlaces(
  nodos: readonly { id: string; titulo: string }[],
): Record<string, Destino> {
  return Object.fromEntries(
    nodos
      .filter((n) => tieneUrl(n.id))
      .map((n) => [n.id, { href: hrefNodo(n.id), title: n.titulo }]),
  );
}
