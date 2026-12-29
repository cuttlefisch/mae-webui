// SPDX-License-Identifier: GPL-3.0-or-later
// «Novedades»: un enlace en la cabecera a la página de novedades de la
// KB, la que nombra la portada (el nodo «index») en su cajón: =:NEWS_PAGE: <id>= (o un enlace org,
// =[[id:<id>]]= o =[[id:<id>][texto]]=). El enlace dice el título de esa página: lo nombra el
// contenido, no mae-web. Es un dato de la KB, no de la configuración del despliegue: un fichero con
// identificadores de KB y de nodos los enseñaría a quien no tiene acceso.
//
// Sin la propiedad, con una que no se entiende, o con una página que no está en la KB (o sin título):
// no hay enlace, y nada falla. Puro: lo prueba pruebas/unidad/novedades.test.ts.

/** La propiedad de la portada que nombra la página de novedades. */
export const NEWS_PAGE_KEY = "NEWS_PAGE";

/** Un identificador de nodo: sin espacios ni corchetes (lo demás lo decide que esté en la KB). */
const ID = /^[^\s[\]]+$/;
/** Un enlace org a un nodo: [[id:X]] o [[id:X][texto]]. */
const ENLACE = /^\[\[id:([^\s[\]]+)\](?:\[[^\]]*\])?\]$/;

/** El identificador que da el valor de la propiedad, o null si no se entiende. */
export function newsPageId(valor: string | undefined): string | null {
  if (valor === undefined) return null;
  const v = valor.trim();
  const enlace = ENLACE.exec(v);
  if (enlace) return enlace[1] ?? null;
  return ID.test(v) ? v : null;
}

/**
 * El enlace de «Novedades», de las propiedades de la portada y las páginas que hay ahora (id → título):
 * la página que nombra, si está y tiene título; si no, null.
 */
export function newsLink(
  propiedadesPortada: Readonly<Record<string, string>> | undefined,
  paginas: ReadonlyMap<string, string>,
): { id: string; titulo: string } | null {
  const id = newsPageId(propiedadesPortada?.[NEWS_PAGE_KEY]);
  if (id === null) return null;
  const titulo = paginas.get(id)?.trim();
  return titulo === undefined || titulo === "" ? null : { id, titulo };
}

/** Las propiedades de texto de una respuesta de kb/query.get (su `properties`), o undefined. */
export function propertiesOf(r: unknown): Record<string, string> | undefined {
  if (typeof r !== "object" || r === null || Array.isArray(r)) return undefined;
  const p = (r as Record<string, unknown>)["properties"];
  if (typeof p !== "object" || p === null || Array.isArray(p)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(p)) if (typeof v === "string") out[k] = v;
  return out;
}
