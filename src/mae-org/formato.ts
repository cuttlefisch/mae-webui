// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que la edición con el formato a la vista (ADR-0014) necesita de un texto: cada énfasis y
// cada encabezado, con el marcado que se oculta. Todo sale de los tramos de `syntax` de mae-org con
// `post_blank: false` (mae-org-v0.4.0): sin él, el tramo de un objeto lleva el espacio de después y
// ocultar el marcado se comería ese espacio a la vista. Ninguna expresión regular propia (ADR-0003):
// los marcadores son los tramos MARKUP de mae-org, y las estrellas, el tramo STARS.
//
// Primer paso (ADR-0014): énfasis y encabezados. Los enlaces, las listas y las tablas vienen después.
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
  | ({ tipo: "encabezado"; nivel: number; ocultos: Tramo[] } & Tramo);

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
