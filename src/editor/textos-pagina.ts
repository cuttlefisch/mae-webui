// SPDX-License-Identifier: GPL-3.0-or-later
// Los textos de la página en el centro (la plantilla t-nodo, vista-nodo.ts, barra.ts y vista-previa.ts),
// en los dos idiomas de la interfaz (un catálogo por área; el inglés, por omisión). El inglés tiene el tipo del español: no se puede olvidar un texto en uno de los dos. Solo la
// interfaz: el texto de la página va en su idioma.
import type { Language } from "./idioma.ts";

export interface PageText {
  /** Reading → editing, and back. */
  edit: string;
  editHint: string;
  done: string;
  doneHint: string;
  /** «Hecho» while a save is still on its way: it waits for it. */
  savingBeforeDone: string;
  /** The quiet line under the title (Quartz's content meta). */
  readingTime: (minutes: number) => string;
  collapseAll: string;
  collapseAllHint: string;
  expandAll: string;
  expandAllHint: string;
  /** The title block. */
  titleRegion: string;
  titleLabel: string;
  titleNotAccepted: (error: string) => string;
  /** The editing toolbar. */
  toolbarLabel: string;
  formattingGroup: string;
  viewGroup: string;
  formatted: string;
  formattedHint: string;
  preview: string;
  previewHint: string;
  /** The rendered page (the sandboxed frame) and its state line. */
  renderedRegion: string;
  frameTitle: string;
  upToDate: string;
  upToDateWarns: (kinds: string) => string;
  updating: string;
  renderFailed: (message: string) => string;
  /** Around the page. */
  saveCopy: string;
  backToIndex: string;
  couldNotOpen: (page: string, why: string) => string;
}

const es: PageText = {
  edit: "Editar",
  editHint: "Editar el texto de esta página",
  done: "Hecho",
  doneHint: "Volver a leer la página (Esc)",
  savingBeforeDone: "Guardando…",
  readingTime: (m) => `Se lee en ${String(m)} min`,
  collapseAll: "Contraer todo",
  collapseAllHint: "Plegar todos los apartados",
  expandAll: "Desplegar todo",
  expandAllHint: "Desplegar todos los apartados",
  titleRegion: "Título de la página",
  titleLabel: "Título",
  titleNotAccepted: (e) => `El índice sigue con el título de antes: MAE no aceptó el nuevo (${e}).`,
  toolbarLabel: "Barra del editor",
  formattingGroup: "Formato",
  viewGroup: "Vista",
  formatted: "Formato a la vista",
  formattedHint: "Con el formato a la vista o como texto org",
  preview: "Vista previa",
  previewHint: "La página como la verá el lector, al lado",
  renderedRegion: "La página",
  frameTitle: "vista previa",
  upToDate: "al día",
  upToDateWarns: (k) => `al día; mae-org avisa: ${k}`,
  updating: "actualizando…",
  renderFailed: (m) => `mae-org no pudo componer: ${m}`,
  saveCopy: "Guardar una copia",
  backToIndex: "Volver al índice",
  couldNotOpen: (p, why) => `no se pudo abrir ${p}: ${why}`,
};

const en: PageText = {
  edit: "Edit",
  editHint: "Edit this page's text",
  done: "Done",
  doneHint: "Back to reading the page (Esc)",
  savingBeforeDone: "Saving…",
  readingTime: (m) => `${String(m)} min read`,
  collapseAll: "Collapse all",
  collapseAllHint: "Fold every section",
  expandAll: "Expand all",
  expandAllHint: "Unfold every section",
  titleRegion: "Page title",
  titleLabel: "Title",
  titleNotAccepted: (e) => `The index keeps the old title: MAE did not accept the new one (${e}).`,
  toolbarLabel: "Editor toolbar",
  formattingGroup: "Formatting",
  viewGroup: "View",
  formatted: "Formatted view",
  formattedHint: "Show the formatting, or the plain org text",
  preview: "Preview",
  previewHint: "The page as readers will see it, alongside",
  renderedRegion: "The page",
  frameTitle: "preview",
  upToDate: "up to date",
  upToDateWarns: (k) => `up to date; mae-org warns: ${k}`,
  updating: "updating…",
  renderFailed: (m) => `mae-org could not render: ${m}`,
  saveCopy: "Save a copy",
  backToIndex: "Back to the index",
  couldNotOpen: (p, why) => `could not open ${p}: ${why}`,
};

export const PAGE_TEXT: Readonly<Record<Language, PageText>> = { es, en };
