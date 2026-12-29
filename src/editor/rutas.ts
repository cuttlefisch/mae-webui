// SPDX-License-Identifier: GPL-3.0-or-later
// Las rutas del editor (ADR-0020): una sola página, la carcasa (app.html), que el servidor da para
// cualquier ruta bajo /_/editor/, y que pinta una vista u otra según la ruta, sin recargar al moverse
// entre las de una misma KB. Aquí solo lo puro: de una ruta a su vista, y de una vista a su ruta.
//
//   /_/editor/<kb>/                el índice de la KB
//   /_/editor/<kb>/nodo/<id>       un nodo, en el editor
//   /_/editor/<kb>/revisiones      la revisión de documentos de la KB
//   /_/editor/<kb>/plantas         las plantas de la KB (ADR-122 de MAE: el mapa de su sistema)
//   /_/editor/<kb>/clave           la página de la clave: un documento aparte (ADR-0017), no una vista
//
// El id de un nodo es casi cualquier texto (MAE solo rechaza el vacío, los que son todo puntos, los
// controles, los espacios y los controles bidireccionales): «/», «\», «?», «#» y «%» incluidos. Uno de
// solo puntos no tendría ruta: el navegador quita los tramos «.» y «..», también codificados. Por
// eso va en su propio tramo, codificado entero (encodeURIComponent), y debajo de «nodo/»: un nodo que
// se llame «revisiones» o «clave» no choca con nada. La KB es un kb-id, que no lleva nada que codificar.

import { esKbValida } from "./parametros.ts";

/**
 * La página que lleva el mapa de las plantas de una KB (acordado con MAE; pruebas/datos/plantas): su id
 * fijo. Aquí (y no en vista-plantas.ts) porque decide adónde lleva un enlace a ella: a las plantas.
 */
export const FLOOR_MODEL_NODE = "floor-model";

/** Donde empiezan las rutas del editor. */
export const PREFIJO = "/_/editor/";

export type Ruta =
  | { vista: "indice"; kb: string }
  | { vista: "nodo"; kb: string; nodo: string }
  | { vista: "revisiones"; kb: string }
  | { vista: "plantas"; kb: string }
  | { vista: "clave"; kb: string };

/**
 * La vista de una ruta (el pathname, tal como llega, codificado), o null si no es una del editor: otro
 * prefijo, una KB que no es un kb-id, un tramo de más, un id vacío o mal codificado.
 */
export function leerRuta(ruta: string): Ruta | null {
  if (!ruta.startsWith(PREFIJO)) return null;
  const tramos = ruta.slice(PREFIJO.length).split("/");
  const kb = tramos[0] ?? "";
  if (!esKbValida(kb)) return null;
  const resto = tramos.slice(1);
  if (resto.length === 1 && resto[0] === "") return { vista: "indice", kb };
  if (resto.length === 1 && resto[0] === "revisiones") return { vista: "revisiones", kb };
  if (resto.length === 1 && resto[0] === "plantas") return { vista: "plantas", kb };
  if (resto.length === 1 && resto[0] === "clave") return { vista: "clave", kb };
  if (resto.length === 2 && resto[0] === "nodo") {
    const codificado = resto[1] ?? "";
    let nodo: string;
    try {
      nodo = decodeURIComponent(codificado);
    } catch {
      return null;
    }
    // Cualquier forma que se descodifique vale, no solo la de rutaDe: el enlace «Editar» del lector
    // (componentes/documentos/editar.html) solo puede codificar lo que rompe una ruta (% / \ ? #).
    if (nodo === "") return null;
    return { vista: "nodo", kb, nodo };
  }
  return null;
}

/** La ruta de una vista (sin consulta). */
export function rutaDe(r: Ruta): string {
  const base = `${PREFIJO}${r.kb}/`;
  switch (r.vista) {
    case "indice":
      return base;
    case "nodo":
      return `${base}nodo/${encodeURIComponent(r.nodo)}`;
    case "revisiones":
      return `${base}revisiones`;
    case "plantas":
      return `${base}plantas`;
    case "clave":
      return `${base}clave`;
  }
}
