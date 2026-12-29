// SPDX-License-Identifier: GPL-3.0-or-later
// Los textos de la columna izquierda (el buscador, el tema, el explorador, su pie) y de la vista del
// índice, en los dos idiomas de la interfaz (un catálogo por área; el inglés, por omisión). El inglés tiene el tipo del español: no se puede olvidar un texto en uno de los dos.
import type { Language } from "./idioma.ts";

/** The accents MAE's palette menu names (vendor/mae-sitio/router.js reads them from `#mae-theme`). */
export const ACCENT_IDS = [
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "cyan",
  "blue",
  "violet",
  "magenta",
] as const;
export type AccentId = (typeof ACCENT_IDS)[number];

export interface LeftText {
  /** The search/filter box over the explorer. */
  searchLabel: string;
  searchPlaceholder: string;
  /** The theme icon and its menu (MAE's mode toggle and palette button inside). */
  themeButton: string;
  darkMode: string;
  palette: string;
  defaultAccent: string;
  accents: Readonly<Record<AccentId, string>>;
  /** The explorer. */
  explorer: string;
  treeLabel: string;
  newPage: string;
  noPages: string;
  noMatch: string;
  listStale: string;
  /** «3 pages»: a folder's count while filtering, and the index's count line. */
  pageCount: (n: number) => string;
  /** The column's footer: its link to the review view. */
  review: string;
  /** The index view. */
  indexTitle: string;
  indexListLabel: string;
  indexSummary: (pages: number, folders: number) => string;
  otherPages: string;
  /** Las carpetas salen de :PART_OF: y MAE no dio todas las aristas (su tope): el árbol puede faltar. */
  treeCut: string;
  /** El nombre de las migas (las carpetas de la página, encima de su título). */
  trailLabel: string;
  /**
   * The index while the list of pages has not arrived (vista-indice.ts, waitingNotice): loading, the
   * list failed (with MAE's reason; it is retried), no connection, or the session ended.
   */
  listLoading: string;
  listFailed: (why: string) => string;
  listOffline: (why: string | undefined) => string;
  listUnavailable: (why: string | undefined) => string;
  /** The explorer's folder for each kind (:KIND:), while MAE gives no file path. */
  kinds: Readonly<Record<string, string>>;
  /** A tag's page (?etiqueta=…): its title, its count line, the way back, and when no page has it. */
  tagTitle: (tag: string) => string;
  tagSummary: (n: number) => string;
  allPages: string;
  noTagged: string;
}

const es: LeftText = {
  searchLabel: "Buscar en las páginas",
  searchPlaceholder: "Buscar",
  themeButton: "Tema: modo y paleta",
  darkMode: "Modo oscuro",
  palette: "Paleta de colores",
  defaultAccent: "Predeterminado",
  accents: {
    red: "Rojo",
    orange: "Naranja",
    yellow: "Amarillo",
    green: "Verde",
    teal: "Verde azulado",
    cyan: "Cian",
    blue: "Azul",
    violet: "Violeta",
    magenta: "Magenta",
  },
  explorer: "Explorador",
  treeLabel: "Las páginas de la KB",
  newPage: "Nueva página",
  noPages: "Esta KB no tiene páginas.",
  noMatch: "Ninguna página tiene eso en el título.",
  listStale: "La lista ya no vale: mira el estado.",
  pageCount: (n) => `${String(n)} ${n === 1 ? "página" : "páginas"}`,
  review: "Revisión",
  indexTitle: "Índice",
  indexListLabel: "Las páginas de la KB, por carpetas",
  indexSummary: (p, f) =>
    `${String(p)} ${p === 1 ? "página" : "páginas"}` +
    (f === 0 ? "." : `, ${String(f)} ${f === 1 ? "carpeta" : "carpetas"}.`),
  otherPages: "Otras páginas",
  trailLabel: "Carpetas de la página",
  treeCut:
    "MAE no dio todos los enlaces de esta KB (su tope de una lectura): alguna página puede no estar en su carpeta.",
  listLoading: "Cargando la lista de páginas…",
  listFailed: (why) => `No se pudo cargar la lista de páginas (${why}). Se vuelve a intentar sola.`,
  listOffline: (why) =>
    `Sin conexión con MAE: la lista de páginas llegará al volver la conexión${why ? ` (${why})` : ""}.`,
  listUnavailable: (why) => `La lista de páginas no se puede cargar${why ? `: ${why}` : "."}`,
  kinds: {
    procedure: "Procedimientos",
    step: "Pasos",
    document: "Documentos",
    component: "Componentes",
    role: "Roles",
    tool: "Herramientas",
    template: "Plantillas",
    term: "Glosario",
    requirement: "Requisitos",
    source: "Fuentes",
    index: "Índices",
    hub: "Centros",
    inventory: "Inventario",
    decision: "Decisiones",
    policy: "Políticas",
    meeting: "Reuniones",
    incident: "Incidentes",
    design: "Diseños",
    diagram: "Diagramas",
    map: "Mapas",
  },
  tagTitle: (tag) => `Páginas con la etiqueta «${tag}»`,
  tagSummary: (n) => (n === 1 ? "1 página" : `${String(n)} páginas`),
  allPages: "Todas las páginas",
  noTagged: "Ninguna página tiene esta etiqueta.",
};

const en: LeftText = {
  searchLabel: "Search the pages",
  searchPlaceholder: "Search",
  themeButton: "Theme: mode and palette",
  darkMode: "Dark mode",
  palette: "Colour palette",
  defaultAccent: "Default",
  accents: {
    red: "Red",
    orange: "Orange",
    yellow: "Yellow",
    green: "Green",
    teal: "Teal",
    cyan: "Cyan",
    blue: "Blue",
    violet: "Violet",
    magenta: "Magenta",
  },
  explorer: "Explorer",
  treeLabel: "The KB's pages",
  newPage: "New page",
  noPages: "This KB has no pages.",
  noMatch: "No page has that in its title.",
  listStale: "The list is out of date: see the status.",
  pageCount: (n) => `${String(n)} ${n === 1 ? "page" : "pages"}`,
  review: "Review",
  indexTitle: "Index",
  indexListLabel: "The KB's pages, by folder",
  indexSummary: (p, f) =>
    `${String(p)} ${p === 1 ? "page" : "pages"}` +
    (f === 0 ? "." : `, ${String(f)} ${f === 1 ? "folder" : "folders"}.`),
  otherPages: "Other pages",
  trailLabel: "The page's folders",
  treeCut:
    "MAE didn't return every link in this KB (its limit for one read): some pages may not be in their folder.",
  listLoading: "Loading the list of pages…",
  listFailed: (why) => `The list of pages could not be loaded (${why}). It is retried on its own.`,
  listOffline: (why) =>
    `No connection with MAE: the list of pages arrives when it is back${why ? ` (${why})` : ""}.`,
  listUnavailable: (why) => `The list of pages can't be loaded${why ? `: ${why}` : "."}`,
  kinds: {
    procedure: "Procedures",
    step: "Steps",
    document: "Documents",
    component: "Components",
    role: "Roles",
    tool: "Tools",
    template: "Templates",
    term: "Glossary",
    requirement: "Requirements",
    source: "Sources",
    index: "Indexes",
    hub: "Hubs",
    inventory: "Inventory",
    decision: "Decisions",
    policy: "Policies",
    meeting: "Meetings",
    incident: "Incidents",
    design: "Designs",
    diagram: "Diagrams",
    map: "Maps",
  },
  tagTitle: (tag) => `Pages tagged “${tag}”`,
  tagSummary: (n) => (n === 1 ? "1 page" : `${String(n)} pages`),
  allPages: "All pages",
  noTagged: "No page has this tag.",
};

export const LEFT_TEXT: Readonly<Record<Language, LeftText>> = { es, en };
