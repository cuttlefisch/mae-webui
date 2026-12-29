// SPDX-License-Identifier: GPL-3.0-or-later
// Las direcciones del sitio de antes, en este servidor: una 301 a la misma
// página en el lector. El sitio de antes daba a cada página y apartado
// /<id> y, con el id fijo de su KB, /<kbId>/<id> (la de «Copiar enlace»); y /tags/<etiqueta>. Aquí:
// - /<id>, /tags y /tags/<etiqueta>: los de la KB por omisión (MAE_WEB_KB_POR_OMISION);
// - /<kb>/<id> y /<kb>/: los de una KB de la lista (MAE_WEB_KBS_ANTIGUAS, y la de omisión);
// - antes que todo eso, las rutas por nombre de fichero de Quartz, si hay mapa (MAE_WEB_RUTAS_ANTIGUAS,
//   rutas-antiguas.ts): una ruta del mapa va a su destino, la tenga o no otra forma.
// No se pregunta a nadie si la página existe: la redirección es la misma para la que está, la que no y
// la que no se puede leer, y el lector da después su 404 de siempre. Lo que no es ninguna de estas
// formas no se toca (sigue al lector, y es su 404).
//
// La ruta nueva se arma en crudo y se lee con leerRuta, la del lector: solo vale si es una página, una
// portada o una etiqueta de una KB, y se escribe con rutaDelLector, cada tramo codificado entero. Así no
// hay dos formas de validar un id ni de codificarlo. Todo es puro.
import { buscarEnMapa, type MapaAntiguas } from "./rutas-antiguas.ts";
import { esKbId, leerRuta, rutaDelLector } from "./rutas.ts";

export interface OpcionesAntiguas {
  /** La KB de /<id> y de /tags/…: un kb-id. */
  porOmision?: string;
  /** Las KB de /<kb>/<id>: kb-id (la de omisión vale siempre). */
  kbs?: readonly string[];
  /** Las rutas por nombre del sitio de antes (rutas-antiguas.ts). */
  mapa?: MapaAntiguas;
}

/** Los primeros tramos que son de este servidor: nunca una dirección de antes. */
const PROPIOS: ReadonlySet<string> = new Set(["", "kb", "_", "site-assets"]);
/** Lo que se acepta como destino: una página, una portada o una etiqueta. */
const DESTINOS: ReadonlySet<string> = new Set(["pagina", "portada", "etiquetas", "etiqueta"]);

/**
 * Adónde lleva `url` (la de una petición: ruta y consulta) si es una dirección del sitio de antes; si
 * no, null. La consulta se deja: la ruta nueva no lleva ninguna.
 */
export function redireccionAntigua(url: string, o: OpcionesAntiguas): string | null {
  const cruda = url.split("?")[0]?.split("#")[0] ?? "";
  const partes = cruda.split("/");
  if (partes[0] !== "" || PROPIOS.has(partes[1] ?? "")) return null;
  const delMapa = o.mapa === undefined ? null : buscarEnMapa(o.mapa, cruda);
  if (delMapa !== null) return delMapa;
  if (partes.length < 2 || partes.length > 3) return null;
  const primero = partes[1] ?? "";
  const omision = o.porOmision;
  let candidata: string;
  if (primero === "tags") {
    if (omision === undefined) return null;
    candidata =
      partes.length === 2 || partes[2] === ""
        ? `/kb/${omision}/tags`
        : `/kb/${omision}/tags/${partes[2] ?? ""}`;
  } else if (partes.length === 2) {
    if (omision === undefined) return null;
    candidata = `/kb/${omision}/${primero}`;
  } else {
    // /<kb>/<id> o /<kb>/: el kb-id va en crudo (solo minúsculas, cifras y «-»: nada que descodificar).
    const deLaLista = primero === omision || (o.kbs?.includes(primero) ?? false);
    if (!esKbId(primero) || !deLaLista) return null;
    candidata = `/kb/${primero}/${partes[2] ?? ""}`;
  }
  const r = leerRuta(candidata);
  return r !== null && DESTINOS.has(r.tipo) ? rutaDelLector(r) : null;
}
