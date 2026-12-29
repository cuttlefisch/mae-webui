// SPDX-License-Identifier: GPL-3.0-or-later
// El enlace a un apartado: /kb/<kb>/<id> y /_/editor/<kb>/nodo/<id>, donde <id> es el :ID: de un
// encabezado dentro de una página. kb/query.get de MAE ya lo resuelve (MAE #1148, en las dos vistas):
// contesta con la página que lo tiene y, solo entonces, `anchor`, que es el id pedido. Una respuesta
// con el id de otra página y sin ese `anchor`, o con un `anchor` que no es el pedido, no se enseña
// (FormaInvalida), como antes. Un id que no está y uno que no se puede leer siguen siendo la misma
// negativa de MAE (node_not_in_kb), y esto no la toca.
//
// En la página compuesta, mae-org pone a la sección de un encabezado con :ID: el id «id-<ID>»: a esa se
// va (seccionDeAncla). Todo es puro salvo seccionDeAncla, que solo lee el documento que le dan.
import { FormaInvalida } from "./revisiones.ts";

/** La página que contestó kb/query.get y, si el id pedido era el de un apartado suyo, ese id. */
export interface NodoPedido {
  node_id: string;
  anchor: string | null;
}

/**
 * La página de una respuesta de kb/query.get a `pedido` (su resultado, `r`): la misma, sin ancla; u otra,
 * si `anchor` es exactamente `pedido`. Lo demás, FormaInvalida en `ruta`.
 */
export function nodoDeRespuesta(
  r: Record<string, unknown>,
  pedido: string,
  ruta: string,
): NodoPedido {
  const node_id = r["node_id"];
  if (typeof node_id !== "string" || node_id === "") throw new FormaInvalida(`${ruta}.node_id`);
  const anchor = r["anchor"];
  if (anchor === undefined || anchor === null) {
    if (node_id !== pedido) throw new FormaInvalida(`${ruta}.node_id`);
    return { node_id, anchor: null };
  }
  // MAE pone `anchor` solo cuando el id era de un apartado: entonces es el pedido, y no la página.
  if (anchor !== pedido || node_id === pedido) throw new FormaInvalida(`${ruta}.anchor`);
  return { node_id, anchor };
}

/**
 * El enlace que se copia de un apartado: la ruta del lector, /kb/<kb>/<id>, que lleva a quien la abre
 * a la página en ese apartado (la misma forma que tiene en un sitio estático).
 */
export function enlaceApartado(origen: string, kb: string, ancla: string): string {
  return `${origen}/kb/${encodeURIComponent(kb)}/${encodeURIComponent(ancla)}`;
}

/** La sección de un apartado, si su id es el de mae-org (id-<ID>): su ID; si no, null. */
export function anclaDeSeccion(seccion: Element): string | null {
  const id = seccion.id;
  return id.startsWith("id-") && id.length > 3 ? id.slice(3) : null;
}

/** El id de la sección de un apartado con :ID: `ancla` en la página que compone mae-org. */
export const idDeSeccion = (ancla: string): string => `id-${ancla}`;

/** La sección del apartado `ancla` en `doc` (la página compuesta), o null si no está. */
export function seccionDeAncla(doc: Document, ancla: string): Element | null {
  const s = doc.getElementById(idDeSeccion(ancla));
  return s?.matches("section.org-section") === true ? s : null;
}
