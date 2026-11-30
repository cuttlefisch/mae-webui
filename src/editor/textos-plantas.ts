// SPDX-License-Identifier: GPL-3.0-or-later
// Los textos de la vista de las plantas (vista-plantas.ts), en los dos idiomas de la interfaz (
// un catálogo por área; el inglés, por omisión). El inglés tiene el tipo del español: no
// se puede olvidar un texto en uno de los dos.
import type { Language } from "./idioma.ts";

export interface FloorsText {
  /** The view's title (h1) and the floors picker's label. */
  title: string;
  floor: string;
  /** The picker's entry for no floor focused. */
  allFloors: string;
  stageLabel: string;
  floorListLabel: string;
  groupsLabel: string;
  reading: string;
  counts: (floors: number, nodes: number) => string;
  noFloors: string;
  /** MAE's refusals, by kind. */
  refusals: Readonly<Record<string, string>>;
  unreadable: (why: string) => string;
  readFailed: (said: string) => string;
  /** The rail. */
  pickSomething: string;
  kind: { node: string; document: string; aspect: string };
  related: {
    node: { covers: string; "links-to": string };
    document: { covers: string; "links-to": string };
    aspect: { about: string };
  };
  nothingRelated: { node: string; document: string; aspect: string };
  /** The groups: a document type's name (the model's `type`), or `documents` for one not listed. */
  documentTypes: Readonly<Record<string, string>>;
  documents: string;
  aspects: string;
  unanchored: string;
  unanchoredWhere: (host: string) => string;
  /** Part of the map is in KBs the reader can't read (`some_hidden`): no number, no floor. */
  someHidden: string;
  /** The phone's list: a document under a node. */
  coversIt: string;
  linksHere: string;
  /** The 3D view's layout switch (MAE's three layouts, by their name in the module). */
  layout: string;
  layouts: { chords: string; rings: string; bubbles: string };
  /** The «you are here» pin's switch (on the selected element). */
  here: string;
}

const es: FloorsText = {
  title: "Plantas",
  floor: "Planta",
  allFloors: "Todas",
  stageLabel: "Las plantas, una sobre otra",
  floorListLabel: "Lo que hay en esta planta",
  groupsLabel: "Documentos y aspectos",
  reading: "Leyendo el mapa de las plantas…",
  counts: (f, n) => `${String(f)} plantas, ${String(n)} elementos.`,
  noFloors: "El mapa no tiene ninguna planta.",
  refusals: {
    not_found: "Esta KB aún no tiene el mapa de sus plantas.",
    not_member: "No puedes leer esta KB.",
    published_view_only:
      "Solo ves la versión publicada: el mapa de las plantas es para quien edita.",
  },
  unreadable: (why) => `El mapa de las plantas no se puede leer (${why}).`,
  readFailed: (said) =>
    `No se pudo leer el mapa de las plantas${said === "" ? "" : ` (${said})`}. Vuelve a cargar la página para probar otra vez.`,
  pickSomething: "Elige un elemento o un documento para ver con qué está ligado.",
  kind: { node: "Elemento", document: "Documento", aspect: "Aspecto" },
  related: {
    node: { covers: "Lo cubren", "links-to": "Enlazan aquí" },
    document: { covers: "Cubre", "links-to": "Enlaza a" },
    aspect: { about: "Trata de" },
  },
  nothingRelated: {
    node: "Ningún documento lo cubre aún.",
    document: "No está ligado a ningún elemento del mapa.",
    aspect: "No trata de ningún elemento del mapa.",
  },
  documentTypes: {
    procedure: "Procedimientos",
    design: "Diseños",
    policy: "Políticas",
    decision: "Decisiones",
  },
  documents: "Documentos",
  aspects: "Aspectos",
  unanchored: "Sin sitio en el mapa",
  unanchoredWhere: (host) => ` (en ${host})`,
  someHidden: "Algunos elementos están en KBs que no puedes leer.",
  coversIt: "Lo cubre: ",
  linksHere: "Enlaza aquí: ",
  layout: "Disposición",
  layouts: { chords: "Cuerdas", rings: "Anillos", bubbles: "Globos" },
  here: "Estás aquí",
};

const en: FloorsText = {
  title: "Floors",
  floor: "Floor",
  allFloors: "All",
  stageLabel: "The floors, stacked",
  floorListLabel: "What is on this floor",
  groupsLabel: "Documents and aspects",
  reading: "Reading the floors map…",
  counts: (f, n) => `${String(f)} floors, ${String(n)} elements.`,
  noFloors: "The map has no floors.",
  refusals: {
    not_found: "This KB has no floors map yet.",
    not_member: "You can't read this KB.",
    published_view_only: "You only see the published version: the floors map is for editors.",
  },
  unreadable: (why) => `The floors map can't be read (${why}).`,
  readFailed: (said) =>
    `The floors map couldn't be read${said === "" ? "" : ` (${said})`}. Reload the page to try again.`,
  pickSomething: "Pick an element or a document to see what it is tied to.",
  kind: { node: "Element", document: "Document", aspect: "Aspect" },
  related: {
    node: { covers: "Covered by", "links-to": "Linked from" },
    document: { covers: "Covers", "links-to": "Links to" },
    aspect: { about: "About" },
  },
  nothingRelated: {
    node: "No document covers it yet.",
    document: "It isn't tied to any element on the map.",
    aspect: "It isn't about any element on the map.",
  },
  documentTypes: {
    procedure: "Procedures",
    design: "Designs",
    policy: "Policies",
    decision: "Decisions",
  },
  documents: "Documents",
  aspects: "Aspects",
  unanchored: "Not on the map",
  unanchoredWhere: (host) => ` (on ${host})`,
  someHidden: "Some items are in KBs you can't read.",
  coversIt: "Covered by: ",
  linksHere: "Linked from: ",
  layout: "Layout",
  layouts: { chords: "Chords", rings: "Rings", bubbles: "Bubbles" },
  here: "You are here",
};

export const FLOORS_TEXT: Readonly<Record<Language, FloorsText>> = { es, en };
