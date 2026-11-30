// SPDX-License-Identifier: GPL-3.0-or-later
// Los textos de la columna derecha de una página (vista-derecha.ts, la plantilla t-nodo-der), en los
// dos idiomas de la interfaz (un catálogo por área; el inglés, por omisión). El inglés tiene
// el tipo del español: no se puede olvidar un texto en uno de los dos.
import type { Language } from "./idioma.ts";

export interface RightText {
  /** The column's title, in the top row. */
  panelTitle: string;
  /** The column's title on the index, where it shows the whole KB's graph. */
  panelTitleIndex: string;
  graph: string;
  /** The graph's region, for a screen reader. */
  graphLabel: string;
  backlinks: string;
  reading: string;
  /** While the links are read from the pages' bodies (enlaces-cuerpo.ts): done of total. */
  readingPages: (done: number, total: number) => string;
  noBacklinks: string;
  showAll: (n: number) => string;
  showFewer: string;
  truncated: string;
  encrypted: string;
  /** MAE's answer came without links (and the KB isn't encrypted). */
  noLinks: string;
  readFailed: (said: string) => string;
  /** The folded group with this page's fields, and its sections. */
  properties: string;
  sections: {
    status: string;
    tagsAliases: string;
    otherProperties: string;
    outline: string;
    page: string;
    history: string;
  };
}

const es: RightText = {
  panelTitle: "Esta página",
  panelTitleIndex: "Esta KB",
  graph: "Grafo",
  graphLabel: "El grafo de los enlaces de la KB",
  backlinks: "Retroenlaces",
  reading: "Leyendo los enlaces…",
  readingPages: (d, n) => `Leyendo los enlaces de las páginas… ${String(d)} de ${String(n)}`,
  noBacklinks: "Ninguna página enlaza aquí todavía.",
  showAll: (n) => `Ver todos (${String(n)})`,
  showFewer: "Ver menos",
  truncated:
    "Se ve una parte de los enlaces: la KB tiene más de los que MAE da en una sola lectura.",
  encrypted: "Esta KB está cifrada de extremo a extremo: MAE no puede leer sus enlaces.",
  noLinks: "MAE no dio los enlaces de esta KB.",
  readFailed: (said) =>
    `No se pudieron leer los enlaces${said === "" ? "" : ` (${said})`}. Vuelve a cargar la página para probar otra vez.`,
  properties: "Propiedades",
  sections: {
    status: "Estado y prioridad",
    tagsAliases: "Etiquetas y alias",
    otherProperties: "Otras propiedades",
    outline: "Esquema",
    page: "Página",
    history: "Historial",
  },
};

const en: RightText = {
  panelTitle: "This page",
  panelTitleIndex: "This KB",
  graph: "Graph",
  graphLabel: "The graph of the KB's links",
  backlinks: "Backlinks",
  reading: "Reading the links…",
  readingPages: (d, n) => `Reading the pages' links… ${String(d)} of ${String(n)}`,
  noBacklinks: "No page links here yet.",
  showAll: (n) => `Show all (${String(n)})`,
  showFewer: "Show fewer",
  truncated: "Showing part of the links: the KB has more than MAE returns in one read.",
  encrypted: "This KB is end-to-end encrypted: MAE can't read its links.",
  noLinks: "MAE didn't send this KB's links.",
  readFailed: (said) =>
    `The links couldn't be read${said === "" ? "" : ` (${said})`}. Reload the page to try again.`,
  properties: "Properties",
  sections: {
    status: "Status and priority",
    tagsAliases: "Tags and aliases",
    otherProperties: "Other properties",
    outline: "Outline",
    page: "Page",
    history: "History",
  },
};

export const RIGHT_TEXT: Readonly<Record<Language, RightText>> = { es, en };
