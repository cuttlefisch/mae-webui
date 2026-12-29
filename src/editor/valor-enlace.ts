// SPDX-License-Identifier: GPL-3.0-or-later
// El valor de una propiedad que es un enlace, en la línea bajo el título: qué
// propiedades enseña esa línea lo dice la portada de la KB (=:META_PROPERTIES:=, una
// lista de claves), y un valor que nombra otra cosa se enseña como enlace a ella. Dos formas, las del
// contrato con quien escribe la KB de publicación, desnudas o como enlace org con texto:
// - =id:<nodo>= o =[[id:<nodo>][texto]]=: una página de la KB, en la app;
// - =repo:PROYECTO:RUTA@REF[:LINEA]= o =[[repo:…][texto]]=: un fichero de un repositorio en una versión
//   fija (PROYECTO, dos o más segmentos de [a-z0-9._-]; RUTA relativa, segmentos de [A-Za-z0-9._-]; ni
//   «.» ni «..» en ninguno; REF, de 7 a 40 hex en minúscula o vN[.N…]; LINEA desde 1). Lleva a la vista
//   del fichero en la forja (GitLab: <base>/<PROYECTO>/-/blob/<REF>/<RUTA>#L<LINEA>), con la base que
//   da la portada (=:REPO_BASE:=). Sin base, texto.
// Cualquier otro valor, texto (sin los corchetes de un enlace org). Puro: lo prueba
// pruebas/unidad/valor-enlace.test.ts.

/** La propiedad de la portada que dice qué propiedades enseña la línea bajo el título. */
export const META_PROPERTIES_KEY = "META_PROPERTIES";
/**
 * La propiedad de la portada con la base de la forja de sus repo: (https, sin consulta ni fragmento).
 * Es del contenido, como la lista: dónde viven los repositorios que cita lo sabe quien lo escribe; y
 * así la imagen no lleva nada de ningún despliegue.
 */
export const REPO_BASE_KEY = "REPO_BASE";

/**
 * Las claves que pide la portada para la línea bajo el título (separadas por espacios o comas), en su
 * orden y sin repetir; vacía si no las pide. Una clave es [A-Za-z0-9_-]: lo demás no se toma.
 */
export function metaKeys(
  propiedadesPortada: Readonly<Record<string, string>> | undefined,
): string[] {
  const v = propiedadesPortada?.[META_PROPERTIES_KEY];
  if (v === undefined) return [];
  const out: string[] = [];
  for (const k of v.split(/[\s,]+/))
    if (/^[A-Za-z0-9_-]+$/.test(k) && !out.some((o) => o.toUpperCase() === k.toUpperCase()))
      out.push(k);
  return out;
}

const SEG_PROYECTO = "[a-z0-9._-]+";
const SEG_RUTA = "[A-Za-z0-9._-]+";
const REPO = new RegExp(
  `^repo:(${SEG_PROYECTO}(?:/${SEG_PROYECTO})+):(${SEG_RUTA}(?:/${SEG_RUTA})*)` +
    `@([0-9a-f]{7,40}|v\\d+(?:\\.\\d+)*)(?::([1-9]\\d*))?$`,
);
const ID = /^id:([^\s[\]]+)$/;
/** Un enlace org con texto: [[destino][texto]]. */
const CON_TEXTO = /^\[\[([^\][]+)\]\[([^\][]+)\]\]$/;
/** Un enlace org sin texto: [[destino]]. */
const SIN_TEXTO = /^\[\[([^\][]+)\]\]$/;

export interface OpcionesEnlace {
  /** La dirección de una página de la KB en la app. */
  hrefDe: (nodo: string) => string;
  /** La base de la forja (https, sin consulta ni fragmento), o null si no la hay. */
  baseRepo: string | null;
}

/** Lo que se enseña de un valor: su texto y, si es un enlace que se entiende, a dónde lleva. */
export interface ValorEnlace {
  texto: string;
  href?: string;
  /** Si lleva fuera de la app (a la forja): se abre aparte. */
  externo?: boolean;
}

const sinPuntos = (ruta: string): boolean => ruta.split("/").every((s) => s !== "." && s !== "..");

/** La base de la forja, si vale: https, con host, sin usuario, consulta ni fragmento; sin «/» final. */
export function baseRepoValida(v: string | undefined): string | null {
  if (v === undefined || v.trim() === "") return null;
  let u: URL;
  try {
    u = new URL(v.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.host === "" || u.username !== "" || u.password !== "")
    return null;
  if (u.search !== "" || u.hash !== "") return null;
  return u.href.replace(/\/+$/, "");
}

/** La dirección del fichero de `repo:…` en la forja, o null si el valor no es de esa forma. */
export function hrefRepo(destino: string, base: string): string | null {
  const m = REPO.exec(destino);
  if (!m) return null;
  const [, proyecto = "", ruta = "", ref = "", linea] = m;
  if (!sinPuntos(proyecto) || !sinPuntos(ruta)) return null;
  const seg = (s: string) => s.split("/").map(encodeURIComponent).join("/");
  return `${base}/${seg(proyecto)}/-/blob/${encodeURIComponent(ref)}/${seg(ruta)}${
    linea === undefined ? "" : `#L${linea}`
  }`;
}

/** Un valor de propiedad como se enseña: un enlace (id: o repo:) si lo es y se puede, si no texto. */
export function valorEnlace(valor: string, op: OpcionesEnlace): ValorEnlace {
  const v = valor.trim();
  const conTexto = CON_TEXTO.exec(v);
  const sinTexto = conTexto ? null : SIN_TEXTO.exec(v);
  const destino = (conTexto?.[1] ?? sinTexto?.[1] ?? v).trim();
  const texto = (conTexto?.[2] ?? destino).trim();
  const id = ID.exec(destino);
  if (id) return { texto, href: op.hrefDe(id[1] ?? "") };
  if (destino.startsWith("repo:")) {
    const href = op.baseRepo === null ? null : hrefRepo(destino, op.baseRepo);
    return href === null ? { texto } : { texto, href, externo: true };
  }
  // Un enlace org a otra cosa (file:, https:…): su texto, sin los corchetes; no se sigue.
  return { texto: conTexto || sinTexto ? texto : v };
}

/** Lo más que se lee del valor de una propiedad para la línea bajo el título. */
export const MAX_VALOR = 1_000;

/** Una propiedad de la línea bajo el título: su clave (como la escribe la página) y su valor. */
export interface PropiedadMeta {
  clave: string;
  valor: ValorEnlace;
}

/**
 * La línea bajo el título: de las propiedades de la página, las que pide la portada (`claves`, sin
 * mirar mayúsculas), en el orden de la portada, con valor; cada valor como enlace si lo es.
 */
export function lineaMeta(
  propiedadesPagina: Readonly<Record<string, string>>,
  claves: readonly string[],
  op: OpcionesEnlace,
): PropiedadMeta[] {
  const out: PropiedadMeta[] = [];
  const entradas = Object.entries(propiedadesPagina);
  for (const k of claves) {
    const e = entradas.find(([c]) => c.toUpperCase() === k.toUpperCase());
    if (e === undefined) continue;
    const v = e[1].slice(0, MAX_VALOR);
    if (v.trim() === "") continue;
    out.push({ clave: e[0], valor: valorEnlace(v, op) });
  }
  return out;
}
