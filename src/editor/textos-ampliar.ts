// SPDX-License-Identifier: GPL-3.0-or-later
// Los textos de las dos ayudas de lectura de la página compuesta (ampliar.ts: ampliar un diagrama;
// vista-enlace.ts: la vista previa de un enlace), en los dos idiomas de la interfaz ( un
// catálogo por área; el inglés, por omisión). El inglés tiene el tipo del español: no se
// puede olvidar un texto en uno de los dos.
import type { Language } from "./idioma.ts";

export interface ReadingAidsText {
  /** The visible label of the button beside a diagram with links (one without is a button itself). */
  expand: string;
  /** The accessible name of that button or of the diagram: what is seen first, then which one. */
  expandDiagram: (name: string) => string;
  /** A diagram's name when it has none (no aria-label, <title> or alt). */
  diagram: string;
  /** The dialog's size toggle. */
  sizeGroup: string;
  fit: string;
  fitHint: string;
  actualSize: string;
  actualSizeHint: string;
  close: string;
  closeHint: string;
  /** The link preview. */
  previewLoading: string;
  previewUnavailable: string;
  previewEmpty: string;
}

const es: ReadingAidsText = {
  expand: "Ampliar",
  expandDiagram: (name) => `Ampliar diagrama: ${name}`,
  diagram: "Diagrama",
  sizeGroup: "Tamaño del diagrama",
  fit: "Ajustar",
  fitHint: "Ajustar el diagrama a la ventana",
  actualSize: "100 %",
  actualSizeHint: "El diagrama a su tamaño",
  close: "Cerrar",
  closeHint: "Cerrar el diagrama (Escape)",
  previewLoading: "Cargando…",
  previewUnavailable: "No se puede ver esta página aquí.",
  previewEmpty: "Esta página aún no tiene texto.",
};

const en: ReadingAidsText = {
  expand: "Expand",
  expandDiagram: (name) => `Expand diagram: ${name}`,
  diagram: "Diagram",
  sizeGroup: "Diagram size",
  fit: "Fit",
  fitHint: "Fit the diagram to the window",
  actualSize: "100 %",
  actualSizeHint: "The diagram at its own size",
  close: "Close",
  closeHint: "Close the diagram (Escape)",
  previewLoading: "Loading…",
  previewUnavailable: "This page can't be previewed here.",
  previewEmpty: "This page has no text yet.",
};

export const READING_AIDS_TEXT: Readonly<Record<Language, ReadingAidsText>> = { es, en };
