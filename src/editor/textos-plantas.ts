// SPDX-License-Identifier: GPL-3.0-or-later
// Los textos de la vista de las plantas (vista-plantas.ts), en los dos idiomas de la interfaz (
// un catálogo por área; el inglés, por omisión). El inglés tiene el tipo del español: no
// se puede olvidar un texto en uno de los dos.
import type { FaceplateStrings } from "../../vendor/mae-floors-v2/floors.js";
import type { Language } from "./idioma.ts";

export interface FloorsText {
  /** The view's title (h1). */
  title: string;
  stageLabel: string;
  /** The nested list of the phone and of a browser without WebGL: a floor's list's name. */
  floorOutline: (floor: string) => string;
  /** A bucket of what has no place on a floor, by kind (the model's kind, as it is). */
  unplaced: (kind: string) => string;
  /** A group named after where it is on a floor below: «in» before its path. */
  groupWhere: (path: string) => string;
  groupsLabel: string;
  reading: string;
  counts: (floors: number, nodes: number) => string;
  noFloors: string;
  /** MAE's refusals, by kind. */
  refusals: Readonly<Record<string, string>>;
  /** After no_map_type (plantas-otra-kb.ts): looking in the reader's other KBs, and what came of it. */
  searching: string;
  noOtherKbs: string;
  noneHasMap: string;
  /** Some KBs couldn't be asked (refused, the network): they follow, as links. */
  unasked: string;
  /** On arrival from a KB without a map: which one it was. */
  cameFrom: (kb: string) => string;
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
  /** On the map's own page (floor-model): what it is, and the way to the floors view. */
  mapPage: { text: string; link: string };
  /** Part of the map is in KBs the reader can't read (`some_hidden`): no number, no floor. */
  someHidden: string;
  /** The phone's list: a document under a node. */
  coversIt: string;
  linksHere: string;
  /** Our controls over the 3D view: their group's name, «Reset view» and the pin's switch. */
  controlsLabel: string;
  reset: string;
  /** The «you are here» pin's switch (on the selected element): what pressing it does. */
  hereHide: string;
  hereShow: string;
  /** The 3D module's own words (its `strings`): the canvas's name, its keyboard hint, the elements. */
  canvas: string;
  hint: string;
  elements: string;
  /** Said of an item that another one contests for the same U in a rack (its Us follow). */
  conflict: string;
  /**
   * On a rack's label while its devices are too small to click (the module adds it in brackets to the
   * label's title): what double-click does there. Lower case, as it follows the rack's name.
   */
  showDevices: string;
  /** The rail's button on a selected rack whose devices are too small to click: zooms in to them. */
  showDevicesButton: string;
  /**
   * On a region drawn as a count because its members are too small to click (the module adds it in
   * brackets to the chip's title): what double-click does there. Lower case, as it follows the name.
   */
  showMembers: string;
  /** The rail's button on a selected region drawn as a count: zooms in until it opens. */
  showMembersButton: string;
  /** The rail's button on a selected element hidden inside a region drawn as a count. */
  showItButton: string;
  /** On a device with a port table: what double-click (or Shift+Enter) does there. Lower case. */
  showFaceplate: string;
  /** The faceplate's close button, in the rail. */
  closeFaceplate: string;
  /** The rail's button on a selected device with a faceplate (a port table, or a patch panel's positions), while it is closed. */
  showFaceplateButton: string;
  /** The faceplate's heading, in the rail. */
  faceplateTitle: string;
  /** The faceplate's own words (MAE's FaceplateStrings: the states, its parts, the path). */
  faceplate: FaceplateStrings;
  /** The ports nothing touches (no peer, no link, no conflict), folded under the table. */
  portsUnused: (count: number) => string;
  /** The selected device's ports (model.ports): the table and its columns. */
  ports: string;
  portColumns: { port: string; peer: string; peerPort: string; other: string };
  /** A row two tables disagree about (port_conflicts): never drawn in the scene. */
  portConflict: string;
}

const es: FloorsText = {
  title: "Plantas",
  stageLabel: "Las plantas, una sobre otra",
  floorOutline: (floor) => `Lo que hay en ${floor}`,
  unplaced: (kind) => `Sin sitio (${kind})`,
  groupWhere: (path) => `en ${path}`,
  groupsLabel: "Documentos y aspectos",
  reading: "Leyendo el mapa de las plantas…",
  counts: (f, n) => `${String(f)} plantas, ${String(n)} elementos.`,
  noFloors: "El mapa no tiene ninguna planta.",
  refusals: {
    not_found: "Esta KB aún no tiene el mapa de sus plantas.",
    // Ningún tipo de la KB declara un mapa (MAE 0.14.266, ADR-121 D16): es otra KB la que lo tiene,
    // y debajo van las demás KB de quien lee (otherKbs).
    no_map_type: "Esta KB no tiene mapa de plantas.",
    not_member: "No puedes leer esta KB.",
    published_view_only:
      "Solo ves la versión publicada: el mapa de las plantas es para quien edita.",
  },
  searching: "Buscándolo en tus otras KB…",
  noOtherKbs: "Y no puedes leer ninguna otra KB.",
  noneHasMap: "Ninguna de tus otras KB lo tiene.",
  unasked: "No se pudo mirar en estas; prueba a abrirlas:",
  cameFrom: (kb) => `«${kb}» no tiene mapa de plantas: está en esta KB.`,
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
  mapPage: {
    text: "Esta página lleva el mapa de las plantas de la KB, en JSON.",
    link: "Abrir la vista de las plantas",
  },
  someHidden: "Algunos elementos están en KBs que no puedes leer.",
  coversIt: "Lo cubre: ",
  linksHere: "Enlaza aquí: ",
  controlsLabel: "Mandos de la vista",
  reset: "Restablecer la vista",
  hereHide: "Ocultar «Estás aquí»",
  hereShow: "Mostrar «Estás aquí»",
  canvas: "Las plantas, en 3D",
  hint:
    "Arrastra para girar; con el botón derecho, o Mayús y arrastrar, desplaza; la rueda acerca. " +
    "Con el foco aquí: las flechas giran, Mayús y las flechas desplazan, + y − acercan, Inicio " +
    "restablece, RePág y AvPág cambian de planta. Sobre un elemento, Mayús+Intro hace lo que el " +
    "doble clic.",
  elements: "Elementos del mapa",
  conflict: "Conflicto de posición",
  showDevices: "doble clic o Mayús+Intro para ver sus equipos",
  showDevicesButton: "Ver sus equipos",
  showMembers: "doble clic o Mayús+Intro para ver lo que contiene",
  showMembersButton: "Ver lo que contiene",
  showItButton: "Acercar hasta verlo",
  showFaceplate: "doble clic o Mayús+Intro para abrir su panel frontal",
  closeFaceplate: "Cerrar el panel frontal",
  showFaceplateButton: "Ver su panel frontal",
  faceplateTitle: "Panel frontal",
  faceplate: {
    conflict: "en conflicto",
    disabled: "deshabilitado",
    confirmed: "confirmado por los dos lados",
    stated: "declarado por un lado",
    model: "solo del modelo",
    empty: "vacío",
    chassis: "Chasis",
    logical: "Interfaces lógicas",
    path: "Ruta",
    legend: "Leyenda",
    position: "posición",
    positions: "Posiciones de parcheo",
  },
  portsUnused: (n) => (n === 1 ? "1 sin usar" : `${String(n)} sin usar`),
  ports: "Puertos",
  portColumns: { port: "Puerto", peer: "Conectado a", peerPort: "Su puerto", other: "Más" },
  portConflict: "Las tablas de los dos lados no coinciden",
};

const en: FloorsText = {
  title: "Floors",
  stageLabel: "The floors, stacked",
  floorOutline: (floor) => `What is on ${floor}`,
  unplaced: (kind) => `Not placed (${kind})`,
  groupWhere: (path) => `in ${path}`,
  groupsLabel: "Documents and aspects",
  reading: "Reading the floors map…",
  counts: (f, n) => `${String(f)} floors, ${String(n)} elements.`,
  noFloors: "The map has no floors.",
  refusals: {
    not_found: "This KB has no floors map yet.",
    no_map_type: "This KB has no floors map.",
    not_member: "You can't read this KB.",
    published_view_only: "You only see the published version: the floors map is for editors.",
  },
  searching: "Looking for it in your other KBs…",
  noOtherKbs: "And you can't read any other KB.",
  noneHasMap: "None of your other KBs has one.",
  unasked: "These couldn't be checked; try opening them:",
  cameFrom: (kb) => `«${kb}» has no floors map: it's in this KB.`,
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
  mapPage: {
    text: "This page holds the KB's floors map, as JSON.",
    link: "Open the floors view",
  },
  someHidden: "Some items are in KBs you can't read.",
  coversIt: "Covered by: ",
  linksHere: "Linked from: ",
  controlsLabel: "View controls",
  reset: "Reset view",
  hereHide: "Hide «You are here»",
  hereShow: "Show «You are here»",
  canvas: "The floors, in 3D",
  hint:
    "Drag to orbit; right-drag or Shift-drag to pan; the wheel zooms. With focus here: arrows " +
    "orbit, Shift and arrows pan, + and − zoom, Home resets, Page Up and Page Down change floor.",
  elements: "Map elements",
  conflict: "Position conflict",
  showDevices: "double-click or Shift+Enter to show its devices",
  showDevicesButton: "Show its devices",
  showMembers: "double-click or Shift+Enter to show what it holds",
  showMembersButton: "Show what it holds",
  showItButton: "Zoom in to it",
  showFaceplate: "double-click or Shift+Enter to open its faceplate",
  closeFaceplate: "Close the faceplate",
  showFaceplateButton: "Show its faceplate",
  faceplateTitle: "Faceplate",
  faceplate: {
    conflict: "in conflict",
    disabled: "disabled",
    confirmed: "confirmed by both sides",
    stated: "stated by one side",
    model: "from the model only",
    empty: "empty",
    chassis: "Chassis",
    logical: "Logical interfaces",
    path: "Path",
    legend: "Key",
    position: "position",
    positions: "Patch positions",
  },
  portsUnused: (n) => (n === 1 ? "1 unused" : `${String(n)} unused`),
  ports: "Ports",
  portColumns: { port: "Port", peer: "Connected to", peerPort: "Its port", other: "More" },
  portConflict: "The tables at the two ends disagree",
};

export const FLOORS_TEXT: Readonly<Record<Language, FloorsText>> = { es, en };
