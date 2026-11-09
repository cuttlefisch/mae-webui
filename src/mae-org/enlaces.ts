// SPDX-License-Identifier: GPL-3.0-or-later
// El mapa de enlaces de una KB (identificador de nodo → destino), una de las entradas de la
// composición. La vista previa y la página tienen que componer con las mismas entradas: las dos lo
// sacan de aquí, y de ningún otro sitio. La forma de la URL de un nodo está por
// decidir; por ahora, la raíz del sitio y el identificador (como en las pruebas de la misma composición).
import type { Destino } from "./componer";

/** La URL de la página de un nodo. */
export function hrefNodo(id: string): string {
  return `/${encodeURIComponent(id)}`;
}

/** El mapa de enlaces de los nodos de una KB, con su título. */
export function mapaDeEnlaces(
  nodos: readonly { id: string; titulo: string }[],
): Record<string, Destino> {
  return Object.fromEntries(nodos.map((n) => [n.id, { href: hrefNodo(n.id), title: n.titulo }]));
}
