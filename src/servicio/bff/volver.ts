// SPDX-License-Identifier: GPL-3.0-or-later
// Adónde se vuelve al entrar (ADR-0005, enmienda del 2026-11-27): la página desde la que se fue a
// entrar, si es una de las nuestras. Llega en /_/entrar?a=<ruta>, que cualquiera puede escribir (un
// enlace de otro sitio), así que no se cree nada de ella:
// - solo una ruta de este servidor (RUTA_PROPIA), sin consulta ni ancla, y no muy larga;
// - solo si la lee uno de nuestros analizadores (una ruta del editor, si este servidor lo sirve, o una
//   página del lector), y lo que se devuelve es la ruta que ese analizador arma de nuevo, no la que
//   llegó;
// - y solo si el analizador de URL del navegador la deja igual (sin tramos «.» o «..» que la muevan).
// Es solo sintáctico: no pregunta a nadie si la página existe, así que no dice nada de lo que hay.
// Lo que vale se guarda en el servidor con la entrada (sesiones.ts), no en la URL de la vuelta.
import { leerRuta, rutaDelLector, type Ruta } from "./rutas.ts";

/**
 * Una ruta de este mismo servidor: empieza por «/», no por «//» ni «/\\» (que un navegador lee como
 * otro origen), y sin espacios ni controles (va en un Location y en un <meta http-equiv="refresh">).
 */
export const RUTA_PROPIA = /^\/(?![/\\])[\x21-\x7e]*$/;

/**
 * Lo más largo que se acepta: un id del lector llega a 512 bytes, que codificados son hasta 1536
 * caracteres, más la KB y el resto de la ruta.
 */
export const VOLVER_MAX = 2048;

/** Las páginas del lector a las que se vuelve: no las hojas, los guiones ni el JSON del explorador. */
const PAGINAS_DEL_LECTOR: ReadonlySet<Ruta["tipo"]> = new Set([
  "portada",
  "etiquetas",
  "pagina",
  "etiqueta",
  "sitio",
]);

/**
 * La ruta de la página a la que se vuelve, en su forma canónica, o null si no es ninguna. `editor`: la
 * forma canónica de una ruta del editor (estaticos.ts, rutaDelEditor), si este servidor lo sirve.
 */
export function volverA(
  a: string,
  op: { editor?: (ruta: string) => string | null } = {},
): string | null {
  if (a.length === 0 || a.length > VOLVER_MAX) return null;
  if (!RUTA_PROPIA.test(a) || a.includes("?") || a.includes("#")) return null;
  let canonica = op.editor?.(a) ?? null;
  if (canonica === null) {
    const r = leerRuta(a);
    if (r !== null && PAGINAS_DEL_LECTOR.has(r.tipo)) canonica = rutaDelLector(r);
  }
  if (canonica === null || !RUTA_PROPIA.test(canonica)) return null;
  const u = new URL(canonica, "http://x");
  if (u.origin !== "http://x" || u.pathname !== canonica || u.search !== "" || u.hash !== "")
    return null;
  return canonica;
}

/** La ruta de /_/entrar que vuelve a `ruta` (ya canónica), o la de entrar sin más si es null. */
export function entrarDesde(entrar: string, ruta: string | null): string {
  return ruta === null ? entrar : `${entrar}?a=${encodeURIComponent(ruta)}`;
}
