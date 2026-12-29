// SPDX-License-Identifier: GPL-3.0-or-later
// La lista cerrada de lo que puede llevar un cuerpo compuesto: el cuerpo que compone mae-org entra en la página del lector sin el marco aislado de la vista
// previa, así que lo que sale de componer() tiene que quedarse dentro de una lista cerrada de
// etiquetas, atributos y destinos, venga lo que venga en el texto del nodo o en el mapa de enlaces
// (identificadores y títulos, que escribe cualquier editor). La usan componer() (una salida que no
// pasa es un error de composición: el almacén no escribe la página) y la
// prueba hostil (pruebas/unidad/componer-hostil.test.ts).
//
// La comprobación es estricta a propósito: un "<" que no abre una etiqueta conocida, bien formada,
// es un fallo, aunque fuera inofensivo. Así una salida que no se entiende no pasa nunca.
//
// Los mensajes dicen la razón y, como mucho, el nombre de una etiqueta de la lista, nunca nada del
// cuerpo: el almacén los apunta en su índice, que ven quienes leen la KB.
import { esKbId } from "../comun/ids.ts";

// mae-org v0.3.0, shared/org/src/render/tree.rs: Tag, ATTRIBUTES y CLASSES; hasta v0.5.1 solo cambia
// el ancla de un encabezado sin título, h--untitled, y v0.6.0 añade data-org-params a div (los
// parámetros de un bloque especial, solo junto a data-org-block); v0.11.0, los adjuntos (img con src,
// width y height; span con data-state; la clase org-attachment); v0.15.0, data-state="deleted" en
// span.org-unresolved (un enlace a una página en la papelera, ADR-125 B3 de MAE); hasta v0.15.0 (la
// fijada), nada más (vendor/mae-org/PROCEDENCIA.org). Si mae-org añade algo, la prueba hostil cae y se revisa
// antes de que llegue a la página.
const ETIQUETAS = new Set(
  (
    "a blockquote br caption code dd del div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr img li " +
    "ol p pre section span strong sub sup table tbody td th thead time tr ul"
  ).split(" "),
);
const ATRIBUTOS: Record<string, readonly string[]> = {
  "*": ["class", "id"],
  a: ["href", "data-org-rel", "data-org-w", "data-org-c"],
  // Una imagen solo es un adjunto de la KB que se compone (mae-org v0.11.0, resolver.attachments):
  // src con la ruta de este servidor (srcDeAdjunto); width y height, números.
  img: ["alt", "src", "width", "height"],
  li: ["value"],
  th: ["scope"],
  // data-org-params: texto del autor en un atributo data-, que la página no lee (mae-org v0.6.0).
  div: ["data-org-block", "data-org-params"],
  // Un adjunto que no se ve (mae-org v0.11.0), o un enlace a una página borrada (v0.15.0): su estado,
  // de una lista (ESTADOS).
  span: ["data-state"],
};
/**
 * Los valores de data-state, los de mae-org (shared/org/src/render/tree.rs, DATA_STATES): los de un
 * adjunto que no se ve (AttachmentState) y deleted (resolver.deleted, v0.15.0).
 */
const ESTADOS = new Set(["missing", "forbidden", "too_large", "unsupported", "deleted"]);
/** El ancho y el alto de una imagen: un número de píxeles, sin más. */
const MEDIDA = /^[0-9]{1,5}$/;
/**
 * El src de una imagen: la ruta de un adjunto de la KB `kb` en este servidor (src/mae-org/adjuntos.ts,
 * rutaDeAdjunto), en crudo, con una huella con su forma. Nada más: ni data:, ni otra KB, ni otro
 * sitio, ni una entidad. Sin KB (una composición sin adjuntos), ningún src.
 */
export function srcDeAdjunto(valor: string, kb: string | undefined): boolean {
  // El kb-id solo lleva [a-z0-9-]: nada que una expresión regular lea de otra forma.
  if (kb === undefined || !esKbId(kb)) return false;
  return new RegExp(`^/_/kb/${kb}/blobs/[0-9a-f]{64}$`).test(valor);
}
const CLASE = /^(org-[a-z0-9-]+|language-[A-Za-z0-9_+#.-]+)$/;
// Los id que da mae-org (mae-org.d.ts, Rendered.nodes[].anchor): id-…, cid-… y h-… (de un nodo o
// un encabezado), t-N, r-N, fn-N y fnr-N. Con prefijo fijo, un id del cuerpo nunca coincide con el
// de un elemento de la página ni tapa una variable global (window.fetchData, por ejemplo). Un
// encabezado sin título es h--untitled, y los que se repiten h--untitled--2… (mae-org 0.5.0; antes,
// "h" a secas).
// La segunda llamada y siguientes a la misma nota son fnr-N-C (desde mae-org v0.3.0, render/notes.rs).
const ID = /^(?:(?:id|cid|h)-.+|(?:t|r|fn)-[0-9]+|fnr-[0-9]+(?:-[0-9]+)?)$/;
// Una ruta propia o un ancla, en CRUDO: solo lo que deja encodeURIComponent más "/" y "#", sin
// entidades. Una entidad que el navegador entiende y esta comprobación no ("/&sol;x", "/&Tab;/x",
// "/&#47x" sin punto y coma) haría de "/…" un "//…" de otro sitio.
const RUTA_PROPIA = /^[/#][A-Za-z0-9%._~!$'()*+,;=:@/-]*$/;
const ETIQUETA = /<(\/?)([a-z][a-z0-9]*)((?:\s+[a-z][a-z0-9-]*="[^"<>]*")*)\s*(\/?)>/y;
const ATRIBUTO = /\s+([a-z][a-z0-9-]*)="([^"<>]*)"/g;

/** Un cuerpo compuesto que se sale de la lista cerrada. */
export class FueraDeLista extends Error {
  constructor(razon: string) {
    super(`fuera de la lista cerrada: ${razon}`);
    this.name = "FueraDeLista";
  }
}

function desescapar(v: string): string {
  return v
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#([0-9]+);/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Un href que la página puede llevar: http, https, mailto, #ancla o una ruta propia (/…, no //). */
export function hrefSeguro(crudo: string): boolean {
  let v: string;
  try {
    v = desescapar(crudo);
  } catch {
    // Una entidad numérica fuera de Unicode (más allá de U+10FFFF): no se entiende, no pasa.
    return false;
  }
  // El navegador quita espacios y controles de los extremos y tabuladores y saltos de dentro.
  // eslint-disable-next-line no-control-regex
  const limpio = v.replace(/^[\u0000- ]+|[\u0000- ]+$/g, "").replace(/[\t\n\r]/g, "");
  if (/^(https?:|mailto:)/i.test(limpio)) return true;
  // Lo demás solo si es una ruta propia o un ancla tal cual, sin nada que el navegador traduzca, y
  // sin un tramo "." o ".." (también %2E): el navegador lo quita, y "/.." es la raíz.
  if (!RUTA_PROPIA.test(crudo) || crudo.startsWith("//")) return false;
  if (crudo.startsWith("#")) return true;
  return (
    crudo
      .split(/[?#]/)[0]
      ?.split("/")
      .every((t) => !/^(?:\.|%2e){1,2}$/i.test(t)) === true
  );
}

/**
 * Lanza FueraDeLista si el HTML se sale de la lista; si no, devuelve cuántas etiquetas vio. `kb`: la
 * KB de los adjuntos de la composición (la única de la que puede ser una imagen).
 */
export function comprobarHtml(html: string, kb?: string): number {
  let etiquetas = 0;
  let i = html.indexOf("<");
  while (i !== -1) {
    ETIQUETA.lastIndex = i;
    const m = ETIQUETA.exec(html);
    if (!m)
      throw new FueraDeLista(`un "<" que no abre una etiqueta conocida (posición ${String(i)})`);
    const [, , nombre = "", attrs = ""] = m;
    // El nombre de una etiqueta o de un atributo fuera de la lista sale del cuerpo: no se repite.
    if (!ETIQUETAS.has(nombre)) throw new FueraDeLista("una etiqueta que no está en la lista");
    for (const [, a = "", valor = ""] of attrs.matchAll(ATRIBUTO)) {
      const permitidos = [...(ATRIBUTOS["*"] ?? []), ...(ATRIBUTOS[nombre] ?? [])];
      if (!permitidos.includes(a))
        throw new FueraDeLista(`un atributo que no está en la lista, en ${nombre}`);
      if (a === "href" && !hrefSeguro(valor))
        throw new FueraDeLista(`un href no seguro en ${nombre}`);
      if (a === "src" && !srcDeAdjunto(valor, kb))
        throw new FueraDeLista(`un src que no es un adjunto de la KB en ${nombre}`);
      if ((a === "width" || a === "height") && !MEDIDA.test(valor))
        throw new FueraDeLista(`una medida que no es un número en ${nombre}`);
      if (a === "data-state" && !ESTADOS.has(valor))
        throw new FueraDeLista(`un data-state que no es de mae-org en ${nombre}`);
      if (a === "id" && !ID.test(valor))
        throw new FueraDeLista(`un id que no es de mae-org en ${nombre}`);
      if (a === "class") {
        for (const c of valor.split(" "))
          if (!CLASE.test(c)) throw new FueraDeLista(`una clase que no es de mae-org en ${nombre}`);
      }
    }
    etiquetas++;
    i = html.indexOf("<", ETIQUETA.lastIndex);
  }
  return etiquetas;
}
