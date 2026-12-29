// SPDX-License-Identifier: GPL-3.0-or-later
// Los textos del buscador de texto de la KB (buscar.ts) y del modo de lectura (modo-lector.ts), en los
// dos idiomas de la interfaz (un catálogo por área; el inglés, por omisión).
// El inglés tiene el tipo del español: no se puede olvidar un texto en uno de los dos.
import type { Language } from "./idioma.ts";

export interface SearchText {
  /** The results panel (its accessible name) and its list. */
  resultsLabel: string;
  searching: string;
  /** The count line: how many pages MAE found. */
  found: (n: number) => string;
  /** The count line when there are more pages than shown: shown of matched. */
  foundOf: (shown: number, matched: number) => string;
  /** The button that fetches the next page of results. */
  more: string;
  moreLoading: string;
  /** The next page failed; what is shown stays. */
  moreFailed: string;
  noResults: string;
  /** MAE stopped at its scan cap before looking at every page (ADR-111 P1). */
  truncated: (scanned: number, total: number) => string;
  /** The answer is the published view's: only the in-force versions were searched. */
  publishedView: string;
  /** In-force versions MAE looked at but could not read (a daemon fault). */
  unavailable: (n: number) => string;
  /** A published hit's document code and revision number. */
  revisionTag: (code: string, rev: number | null) => string;
  /** The keys, at the foot of the panel. */
  keysHint: string;
  /** MAE's refusals, by kind. */
  refusals: Readonly<Record<string, string>>;
  failed: (said: string) => string;
  unexpected: string;
  /** The reader-mode button (its aria-label and title). */
  readerMode: string;
}

const es: SearchText = {
  resultsLabel: "Resultados de la búsqueda",
  searching: "Buscando…",
  found: (n) => `${String(n)} ${n === 1 ? "página" : "páginas"}`,
  foundOf: (shown, matched) => `${String(shown)} de ${String(matched)} páginas`,
  more: "Más resultados",
  moreLoading: "Cargando más…",
  moreFailed: "No se pudieron cargar más resultados. Vuelve a probar.",
  noResults: "Ninguna página tiene ese texto.",
  truncated: (s, t) => `Solo se miraron ${String(s)} de ${String(t)} páginas.`,
  publishedView: "En las versiones en vigor",
  unavailable: (n) =>
    n === 1
      ? "1 página en vigor no se pudo leer (un fallo del servidor)."
      : `${String(n)} páginas en vigor no se pudieron leer (un fallo del servidor).`,
  revisionTag: (code, rev) => (rev === null ? code : `${code} · rev. ${String(rev)}`),
  keysHint: "↑ ↓ para elegir · Intro para abrir · Ctrl+Intro en otra pestaña · Esc para cerrar",
  refusals: {
    no_connection: "No se pudo buscar: sin conexión con el servidor.",
    e2e_unsupported: "En una KB cifrada de extremo a extremo no se puede buscar en el servidor.",
    not_member: "No puedes leer esta KB.",
    published_view_only: "Solo ves la versión publicada: vuelve a buscar en ella.",
  },
  failed: (said) => `No se pudo buscar${said === "" ? "" : ` (${said})`}.`,
  unexpected: "MAE contestó algo que no es una búsqueda.",
  readerMode: "Modo lector",
};

const en: SearchText = {
  resultsLabel: "Search results",
  searching: "Searching…",
  found: (n) => `${String(n)} ${n === 1 ? "page" : "pages"}`,
  foundOf: (shown, matched) => `${String(shown)} of ${String(matched)} pages`,
  more: "More results",
  moreLoading: "Loading more…",
  moreFailed: "Couldn't load more results. Try again.",
  noResults: "No page has that text.",
  truncated: (s, t) => `Only ${String(s)} of ${String(t)} pages were searched.`,
  publishedView: "In the in-force versions",
  unavailable: (n) =>
    n === 1
      ? "1 in-force page couldn't be read (a server fault)."
      : `${String(n)} in-force pages couldn't be read (a server fault).`,
  revisionTag: (code, rev) => (rev === null ? code : `${code} · rev ${String(rev)}`),
  keysHint: "↑ ↓ to choose · Enter to open · Ctrl+Enter in a new tab · Esc to close",
  refusals: {
    no_connection: "The search failed: no connection to the server.",
    e2e_unsupported: "An end-to-end encrypted KB can't be searched on the server.",
    not_member: "You can't read this KB.",
    published_view_only: "You only see the published version: search again in it.",
  },
  failed: (said) => `The search failed${said === "" ? "" : ` (${said})`}.`,
  unexpected: "MAE's answer isn't a search result.",
  readerMode: "Reader mode",
};

export const SEARCH_TEXT: Readonly<Record<Language, SearchText>> = { es, en };
