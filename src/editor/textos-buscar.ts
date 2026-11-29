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
  noResults: string;
  /** MAE stopped at its scan cap before looking at every page (ADR-111 P1). */
  truncated: (scanned: number, total: number) => string;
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
  noResults: "Ninguna página tiene ese texto.",
  truncated: (s, t) => `Solo se miraron ${String(s)} de ${String(t)} páginas.`,
  keysHint: "↑ ↓ para elegir · Intro para abrir · Esc para cerrar",
  refusals: {
    e2e_unsupported: "En una KB cifrada de extremo a extremo no se puede buscar en el servidor.",
    not_member: "No puedes leer esta KB.",
    published_view_only: "Solo ves la versión publicada: buscar es para quien edita.",
  },
  failed: (said) => `No se pudo buscar${said === "" ? "" : ` (${said})`}.`,
  unexpected: "MAE contestó algo que no es una búsqueda.",
  readerMode: "Modo lector",
};

const en: SearchText = {
  resultsLabel: "Search results",
  searching: "Searching…",
  found: (n) => `${String(n)} ${n === 1 ? "page" : "pages"}`,
  noResults: "No page has that text.",
  truncated: (s, t) => `Only ${String(s)} of ${String(t)} pages were searched.`,
  keysHint: "↑ ↓ to choose · Enter to open · Esc to close",
  refusals: {
    e2e_unsupported: "An end-to-end encrypted KB can't be searched on the server.",
    not_member: "You can't read this KB.",
    published_view_only: "You only see the published version: search is for editors.",
  },
  failed: (said) => `The search failed${said === "" ? "" : ` (${said})`}.`,
  unexpected: "MAE's answer isn't a search result.",
  readerMode: "Reader mode",
};

export const SEARCH_TEXT: Readonly<Record<Language, SearchText>> = { es, en };
