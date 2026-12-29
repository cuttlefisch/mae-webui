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
  /** The «copy link» button on a heading with an ID: its name, and once copied. */
  copySectionLink: string;
  sectionLinkCopied: string;
  upToDate: string;
  upToDateWarns: (kinds: string) => string;
  updating: string;
  renderFailed: (message: string) => string;
  /** Around the page. */
  saveCopy: string;
  backToIndex: string;
  couldNotOpen: (page: string, why: string) => string;
  /** What the page says when it can't be edited (estado-conexion.ts, textoDeModo). */
  readOnly: string;
  pageRemoved: string;
  /** The KB became read-only while the page was open (MAE kb_read_only): what is typed isn't saved. */
  kbNowReadOnly: string;
  /** MAE went back to an earlier copy while the page was open: what is on screen may not be saved. */
  pageRestored: string;
  /** Al abrir una página que no está en la KB (borrada, en la papelera, o una dirección mal escrita). */
  notInKb: string;
  pageStopped: (message: string) => string;
  /** Who else is on the page, by name (a list already joined). */
  present: (names: string) => string;
  /** Names sort in this locale. */
  locale: string;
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
  copySectionLink: "Copiar el enlace de este apartado",
  sectionLinkCopied: "Enlace copiado",
  upToDate: "al día",
  upToDateWarns: (k) => `al día; mae-org avisa: ${k}`,
  updating: "actualizando…",
  renderFailed: (m) => `mae-org no pudo componer: ${m}`,
  saveCopy: "Guardar una copia",
  backToIndex: "Volver al índice",
  couldNotOpen: (p, why) => `no se pudo abrir ${p}: ${why}`,
  readOnly: "Solo lectura: puedes leerla, no cambiarla.",
  pageRemoved: "Esta página ya no está en la KB.",
  kbNowReadOnly:
    "Esta KB ya es de solo lectura: los cambios de esta página no se guardan. Lo que escribiste, con «Guardar una copia».",
  pageRestored:
    "La KB ha vuelto a una copia anterior, y parte de lo que ves aquí ya no está guardado. Copia lo que necesites y vuelve a abrir la página para seguir.",
  notInKb: "Esta página no está en la KB: puede que se haya borrado (o que la dirección esté mal).",
  pageStopped: (m) => `Esta página está parada: ${m}`,
  present: (n) => `En esta página: ${n}`,
  locale: "es-ES",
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
  copySectionLink: "Copy this section's link",
  sectionLinkCopied: "Link copied",
  upToDate: "up to date",
  upToDateWarns: (k) => `up to date; mae-org warns: ${k}`,
  updating: "updating…",
  renderFailed: (m) => `mae-org could not render: ${m}`,
  saveCopy: "Save a copy",
  backToIndex: "Back to the index",
  couldNotOpen: (p, why) => `could not open ${p}: ${why}`,
  readOnly: "Read only: you can read this page, not change it.",
  pageRemoved: "This page is no longer in the KB.",
  kbNowReadOnly:
    "This KB is now read-only: changes to this page aren't saved. Keep what you wrote with “Save a copy”.",
  pageRestored:
    "The KB has gone back to an earlier copy, and some of what you see here is no longer saved. Copy what you need, then open the page again to go on.",
  notInKb: "This page isn't in the KB: it may have been deleted (or the address is wrong).",
  pageStopped: (m) => `This page has stopped: ${m}`,
  present: (n) => `On this page: ${n}`,
  locale: "en-GB",
};

export const PAGE_TEXT: Readonly<Record<Language, PageText>> = { es, en };
