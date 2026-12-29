// SPDX-License-Identifier: GPL-3.0-or-later
// Los textos de la vista publicada (vista-publicada.ts), en los idiomas de la interfaz.
import type { EstadoRevision } from "./revisiones.ts";
import type { Language } from "./idioma.ts";

export interface PublishedText {
  locale: string;
  index: {
    heading: string;
    /** What the reader sees: the version in force of each document. */
    note: string;
    none: string;
    incomplete: string;
    /** «Rev. 2 · in force since 1/1/2026». */
    row: (rev: string, since: string | null) => string;
    noCode: string;
  };
  page: {
    /** The banner's labels. */
    code: string;
    revision: string;
    state: string;
    inForceSince: string;
    states: Readonly<Record<EstadoRevision, string>>;
    /** An earlier revision opened by its id: it is not the one in force. */
    notInForce: string;
    toInForce: string;
    /** A node with no revision in force (repealed, never approved, or absent). */
    noneHeading: string;
    noneText: string;
    /** A revision that cannot be read by this person (one under review, for a reader). */
    revisionUnavailable: string;
    tooLarge: string;
    reading: string;
    /** An editor reading a revision's frozen text: which one, and the way back to the working copy. */
    frozen: (revisionId: string) => string;
    toWorkingCopy: string;
  };
}

const es: PublishedText = {
  locale: "es-ES",
  index: {
    heading: "Documentos en vigor",
    note: "Lees la versión publicada: de cada documento, su revisión en vigor.",
    none: "No hay documentos en vigor en esta KB.",
    incomplete: "La lista es más larga de lo que se puede mostrar aquí: faltan documentos.",
    row: (rev, since) => (since === null ? `Rev. ${rev}` : `Rev. ${rev} · en vigor desde ${since}`),
    noCode: "sin código",
  },
  page: {
    code: "Código",
    revision: "Revisión",
    state: "Estado",
    inForceSince: "En vigor desde",
    states: {
      in_review: "En revisión",
      approved: "Aprobada",
      in_force: "En vigor",
      superseded: "Sustituida",
      derogated: "Derogada",
      rejected: "Rechazada",
      withdrawn: "Retirada",
    },
    notInForce: "Esta no es la revisión en vigor del documento.",
    toInForce: "Ver la revisión en vigor",
    noneHeading: "Sin revisión en vigor",
    noneText:
      "Este documento no tiene una revisión publicada: puede que se haya derogado o que aún no se haya aprobado. Una revisión concreta se abre por su enlace.",
    revisionUnavailable: "Esa revisión no se puede leer aquí.",
    tooLarge:
      "Este documento es demasiado grande para mostrarlo entero aquí, y no se muestra a medias.",
    reading: "Leyendo…",
    frozen: (id) =>
      `Lees el texto congelado de la revisión ${id}, de solo lectura; no es la copia de trabajo.`,
    toWorkingCopy: "Abrir la copia de trabajo",
  },
};

const en: PublishedText = {
  locale: "en-GB",
  index: {
    heading: "Documents in force",
    note: "You are reading the published version: each document's revision in force.",
    none: "There are no documents in force in this KB.",
    incomplete: "The list is longer than can be shown here: some documents are missing.",
    row: (rev, since) => (since === null ? `Rev. ${rev}` : `Rev. ${rev} · in force since ${since}`),
    noCode: "no code",
  },
  page: {
    code: "Code",
    revision: "Revision",
    state: "State",
    inForceSince: "In force since",
    states: {
      in_review: "In review",
      approved: "Approved",
      in_force: "In force",
      superseded: "Superseded",
      derogated: "Repealed",
      rejected: "Rejected",
      withdrawn: "Withdrawn",
    },
    notInForce: "This is not the document's revision in force.",
    toInForce: "See the revision in force",
    noneHeading: "No revision in force",
    noneText:
      "This document has no published revision: it may have been repealed or not yet approved. A specific revision opens from its link.",
    revisionUnavailable: "That revision can't be read here.",
    tooLarge: "This document is too large to show whole here, and it is not shown in part.",
    reading: "Reading…",
    frozen: (id) =>
      `You are reading the frozen text of revision ${id}, read-only; this is not the working copy.`,
    toWorkingCopy: "Open the working copy",
  },
};

export const PUBLISHED_TEXT: Readonly<Record<Language, PublishedText>> = { es, en };
