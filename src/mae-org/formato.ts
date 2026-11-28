// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que la edición con el formato a la vista (ADR-0014) necesita de un texto: cada énfasis,
// encabezado, enlace y elemento de lista, con el marcado que se oculta. Todo sale de los tramos de `syntax` de mae-org con
// `post_blank: false` (mae-org-v0.4.0): sin él, el tramo de un objeto lleva el espacio de después y
// ocultar el marcado se comería ese espacio a la vista. Ninguna expresión regular propia (ADR-0003):
// los marcadores son los tramos MARKUP de mae-org, y las estrellas, el tramo STARS.
//
// Paso 1 (ADR-0014): énfasis y encabezados. Paso 2: enlaces (sus corchetes y su destino, tramos MARKUP y
// LINK_PATH) y listas (la viñeta, BULLET; la casilla, CHECKBOX; el término de una lista de
// descripciones, ITEM_TAG_CONTENT). Las tablas, en el paso 3.
import type { MaeOrg, SyntaxSpans } from "mae-org";
import { conversorUtf8aUtf16 } from "./posiciones";

/** Los énfasis, por el tipo de mae-org. */
export const ENFASIS = {
  BOLD: "negrita",
  ITALIC: "cursiva",
  UNDERLINE: "subrayado",
  STRIKE_THROUGH: "tachado",
  CODE: "codigo",
  VERBATIM: "literal",
} as const;

export type ClaseEnfasis = (typeof ENFASIS)[keyof typeof ENFASIS];
const CLASES = new Map<string, ClaseEnfasis>(Object.entries(ENFASIS));

/** Un tramo del texto, en unidades UTF-16 (fin excluido). */
export interface Tramo {
  desde: number;
  hasta: number;
}

/**
 * Un elemento con formato. Un énfasis va de su primer marcador al último (`desde`, `hasta`), y
 * `ocultos` son sus dos marcadores. Un encabezado tiene `nivel` (cuántas estrellas), y `ocultos`, las
 * estrellas con el espacio que las separa de lo que sigue en la línea; `desde` y `hasta` son los de
 * esas estrellas (lo que se revela es su línea: eso lo decide la vista).
 */
export type ElementoFormato =
  | ({ tipo: "enfasis"; clase: ClaseEnfasis; ocultos: Tramo[] } & Tramo)
  | ({ tipo: "encabezado"; nivel: number; ocultos: Tramo[] } & Tramo)
  | ElementoEnlace
  | ({ tipo: "vineta"; ocultos: Tramo[] } & Tramo)
  | ({ tipo: "casilla"; ocultos: Tramo[] } & Tramo)
  | ({ tipo: "termino"; ocultos: Tramo[] } & Tramo)
  | ElementoFila
  | ({ tipo: "barra"; ocultos: Tramo[] } & Tramo)
  | ElementoMetadatos;

/**
 * Lo que es del archivo, no del texto que se lee: una línea de palabra clave (=#+title:=,
 * =#+language:=…, el tramo KEYWORD) o el cajón de propiedades de un encabezado (de =:PROPERTIES:= a
 * =:END:=, el tramo PROPERTY_DRAWER). Su tramo lleva el salto de línea del final: oculto, la línea
 * siguiente ocupa su sitio. Se ocultan enteros (las propiedades se editan en el panel); `cajon`: un
 * cajón de propiedades (lo que se escriba en su principio va detrás de su =:END:=, formato-cm.ts).
 */
export type ElementoMetadatos = {
  tipo: "metadatos";
  cajon: boolean;
  ocultos: Tramo[];
} & Tramo;

/**
 * Una fila de una tabla, sin su salto de línea: la regla (=|---+---|=), una de cabecera (antes de la
 * primera regla de su tabla) o una del cuerpo. Las barras (=|=) de las filas van aparte, como
 * elementos =barra=. No ocultan nada: en monoespaciada, la tabla sigue alineada.
 */
export type ElementoFila = {
  tipo: "fila";
  regla: boolean;
  cabecera: boolean;
  ocultos: Tramo[];
} & Tramo;

/**
 * Un enlace, de su primer carácter al último. Con descripción, se ocultan los corchetes y el destino
 * (se ve la descripción); sin ella, los corchetes (se ve el destino). Un enlace suelto
 * (=https://…=) no tiene nada que ocultar. `destino` es el tramo LINK_PATH, si mae-org lo dio.
 *
 * Una viñeta sin orden (=-=, =+=, =*=: un carácter) se ve como «•» y una casilla (=[ ]=, =[X]=,
 * =[-]=), como una casilla: `ocultos` es lo que la vista cambia por eso. Las viñetas con número o
 * letra se quedan como están. El término de una lista de descripciones no oculta nada.
 */
export type ElementoEnlace = {
  tipo: "enlace";
  destino: Tramo | null;
  ocultos: Tramo[];
} & Tramo;

/** Lo que puede venir en la línea de un encabezado detrás de sus estrellas. */
const EN_LA_LINEA = new Set([
  "TODO_KEYWORD",
  "PRIORITY",
  "COMMENT_MARKER",
  "HEADLINE_TITLE",
  "TAGS",
]);

interface TramoBytes {
  tipo: string;
  inicio: number;
  fin: number;
}

/** Los tramos de una respuesta de `syntax`, comprobados (como en resaltado.ts), en bytes. */
function leer(r: SyntaxSpans): TramoBytes[] {
  const { kinds, spans } = r;
  if (spans.length % 3 !== 0) {
    throw new Error(`syntax devolvió ${String(spans.length)} números: no son tríos`);
  }
  const fuera: TramoBytes[] = [];
  for (let i = 0; i < spans.length; i += 3) {
    const [k, inicio, fin] = [spans[i] ?? -1, spans[i + 1] ?? 0, spans[i + 2] ?? 0];
    const tipo = kinds[k];
    if (tipo === undefined) throw new Error(`syntax devolvió un tipo fuera de kinds: ${String(k)}`);
    if (fin < inicio) {
      throw new Error(`syntax devolvió un tramo al revés: ${String(inicio)}-${String(fin)}`);
    }
    fuera.push({ tipo, inicio, fin });
  }
  return fuera;
}

/** Los elementos con formato de `texto`, en el orden de mae-org (el del documento). */
export function formato(maeOrg: MaeOrg, texto: string): ElementoFormato[] {
  const tramos = leer(maeOrg.syntax({ text: texto, post_blank: false }));
  const aUtf16 = conversorUtf8aUtf16(texto);
  // Los marcadores, por dónde empiezan y por dónde acaban: el de apertura de un énfasis empieza donde
  // él, y el de cierre acaba donde él. Los tramos MARKUP no se solapan, así que cada clave es de uno.
  const porInicio = new Map<number, TramoBytes>();
  const porFin = new Map<number, TramoBytes>();
  for (const t of tramos) {
    if (t.tipo !== "MARKUP") continue;
    porInicio.set(t.inicio, t);
    porFin.set(t.fin, t);
  }
  const tramo = (inicio: number, fin: number): Tramo => ({
    desde: aUtf16(inicio),
    hasta: aUtf16(fin),
  });
  /** El primer tramo de este tipo dentro de `t` (los hijos vienen detrás de él, en orden). */
  const hijo = (t: TramoBytes, i: number, tipo: string): TramoBytes | undefined => {
    for (let j = i + 1; j < tramos.length; j++) {
      const h = tramos[j];
      if (!h || h.inicio >= t.fin) return undefined;
      if (h.tipo === tipo && h.fin <= t.fin) return h;
    }
    return undefined;
  };
  const enlace = (t: TramoBytes, i: number): ElementoEnlace => {
    const destino = hijo(t, i, "LINK_PATH");
    // Los marcadores del enlace: el que abre empieza con él y el que cierra acaba con él; el de en
    // medio («][»), justo tras el destino. Sin los dos de los bordes (un enlace suelto), nada oculto.
    const abre = porInicio.get(t.inicio);
    const cierra = porFin.get(t.fin);
    const medio = destino ? porInicio.get(destino.fin) : undefined;
    let ocultos: Tramo[] = [];
    if (abre && cierra && abre.fin <= cierra.inicio) {
      ocultos =
        medio && medio !== cierra && medio.fin <= cierra.inicio
          ? [tramo(abre.inicio, medio.fin), tramo(cierra.inicio, cierra.fin)]
          : [tramo(abre.inicio, abre.fin), tramo(cierra.inicio, cierra.fin)];
    }
    return {
      tipo: "enlace",
      ...tramo(t.inicio, t.fin),
      destino: destino ? tramo(destino.inicio, destino.fin) : null,
      ocultos,
    };
  };
  /** Las filas de una tabla y sus barras: las de cabecera, las que van antes de la primera regla. */
  const filas = (t: TramoBytes, i: number): ElementoFormato[] => {
    const deLaTabla: { fila: TramoBytes; regla: boolean; barras: TramoBytes[] }[] = [];
    for (let j = i + 1; j < tramos.length; j++) {
      const h = tramos[j];
      if (!h || h.inicio >= t.fin) break;
      if (h.tipo === "TABLE_ROW") {
        deLaTabla.push({ fila: h, regla: true, barras: [] });
      } else if (h.tipo === "TABLE_CELL") {
        const ultima = deLaTabla.at(-1);
        if (ultima) ultima.regla = false;
      } else if (h.tipo === "MARKUP") {
        const ultima = deLaTabla.at(-1);
        // Las barras de la fila: las de su tramo que no son de un énfasis dentro de una celda.
        if (
          ultima &&
          h.fin <= ultima.fila.fin &&
          texto.slice(aUtf16(h.inicio), aUtf16(h.fin)) === "|"
        )
          ultima.barras.push(h);
      }
    }
    const primeraRegla = deLaTabla.findIndex((f) => f.regla);
    return deLaTabla.flatMap(({ fila, regla, barras }, k) => {
      const hasta = texto[aUtf16(fila.fin) - 1] === "\n" ? aUtf16(fila.fin) - 1 : aUtf16(fila.fin);
      return [
        {
          tipo: "fila" as const,
          desde: aUtf16(fila.inicio),
          hasta,
          regla,
          cabecera: primeraRegla > 0 && k < primeraRegla,
          ocultos: [],
        },
        ...barras.map((b) => ({ tipo: "barra" as const, ...tramo(b.inicio, b.fin), ocultos: [] })),
      ];
    });
  };
  const elementos: ElementoFormato[] = [];
  tramos.forEach((t, i) => {
    const clase = CLASES.get(t.tipo);
    if (clase !== undefined) {
      const abre = porInicio.get(t.inicio);
      const cierra = porFin.get(t.fin);
      // Sin sus dos marcadores no se toca: no se oculta lo que mae-org no dijo que es marcado.
      if (!abre || !cierra) return;
      elementos.push({
        tipo: "enfasis",
        clase,
        ...tramo(t.inicio, t.fin),
        ocultos: [tramo(abre.inicio, abre.fin), tramo(cierra.inicio, cierra.fin)],
      });
    } else if (t.tipo === "LINK") {
      elementos.push(enlace(t, i));
    } else if (t.tipo === "BULLET") {
      // Un byte: =-=, =+= o =*=. Las viñetas con número o letra («1.», «a)») tienen dos o más.
      if (t.fin - t.inicio === 1) {
        elementos.push({
          tipo: "vineta",
          ...tramo(t.inicio, t.fin),
          ocultos: [tramo(t.inicio, t.fin)],
        });
      }
    } else if (t.tipo === "CHECKBOX") {
      elementos.push({
        tipo: "casilla",
        ...tramo(t.inicio, t.fin),
        ocultos: [tramo(t.inicio, t.fin)],
      });
    } else if (t.tipo === "TABLE") {
      elementos.push(...filas(t, i));
    } else if (t.tipo === "KEYWORD" || t.tipo === "PROPERTY_DRAWER") {
      elementos.push({
        tipo: "metadatos",
        cajon: t.tipo === "PROPERTY_DRAWER",
        ...tramo(t.inicio, t.fin),
        ocultos: [tramo(t.inicio, t.fin)],
      });
    } else if (t.tipo === "ITEM_TAG_CONTENT") {
      elementos.push({ tipo: "termino", ...tramo(t.inicio, t.fin), ocultos: [] });
    } else if (t.tipo === "STARS") {
      // Lo siguiente en la línea (la palabra clave, la prioridad, el título…) empieza tras el
      // espacio: se oculta hasta ahí. Si no hay nada (un encabezado vacío), solo las estrellas.
      const siguiente = tramos[i + 1];
      const fin = siguiente && EN_LA_LINEA.has(siguiente.tipo) ? siguiente.inicio : t.fin;
      elementos.push({
        tipo: "encabezado",
        // Las estrellas son ASCII: un byte cada una.
        nivel: t.fin - t.inicio,
        ...tramo(t.inicio, t.fin),
        ocultos: [tramo(t.inicio, fin)],
      });
    }
  });
  return elementos;
}
