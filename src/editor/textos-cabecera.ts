// SPDX-License-Identifier: GPL-3.0-or-later
// Los textos de la cabecera del editor y de su carcasa en el teléfono (el historial, la ruta, las
// acciones de la KB, el estado de lo guardado, las pestañas de los cajones), en los dos idiomas de la
// interfaz (un catálogo por área; el inglés, por omisión). El inglés tiene el
// tipo del español: no se puede olvidar un texto en uno de los dos.
import type { Language } from "./idioma.ts";
import type { EstadoProveedor } from "./proveedor.ts";

export interface HeaderText {
  /** The history buttons and their group's label. */
  history: string;
  back: string;
  forward: string;
  /** The breadcrumb's label, and the KB's name until its title arrives (never its identifier). */
  breadcrumb: string;
  kbFallback: string;
  /** The views' names (the breadcrumb and the tab's title); a node's is its title. */
  index: string;
  reviewView: string;
  /** The KB's actions. */
  actions: string;
  view: string;
  viewTitle: string;
  review: string;
  floors: string;
  yourKey: string;
  /** The column tabs (wide screens) and the drawers (phone). */
  showPages: string;
  hidePages: string;
  showPanel: string;
  hidePanel: string;
  /** The connection and what was written, in words (never the internal state name). */
  connection: Readonly<Record<EstadoProveedor, string>>;
  allSaved: string;
  willSave: string;
  openKey: string;
  /** The status chip's short words (the whole sentence stays in #estado and the chip's title). */
  offlinePending: string;
  keyNeeded: string;
  /** «Saved …», like a shared document. */
  savedJustNow: string;
  savedMinutesAgo: (minutes: number) => string;
  savedHoursAgo: (hours: number) => string;
  /** An address that is not an editor view. */
  notAnEditorView: string;
}

const es: HeaderText = {
  history: "Historial",
  back: "Atrás",
  forward: "Adelante",
  breadcrumb: "Dónde estás",
  kbFallback: "la KB",
  index: "Índice",
  reviewView: "Revisión de documentos",
  actions: "Acciones de la KB",
  view: "Ver",
  viewTitle: "Abrir la versión publicada",
  review: "Revisión",
  floors: "Plantas",
  yourKey: "Tu clave de MAE",
  showPages: "Mostrar las páginas",
  hidePages: "Ocultar las páginas",
  showPanel: "Mostrar el panel derecho",
  hidePanel: "Ocultar el panel derecho",
  connection: {
    conectando: "Conectando…",
    "en-linea": "Conectado",
    sincronizando: "Guardando…",
    "sin-conexion": "Sin conexión",
    bloqueado: "Detenido",
    cerrado: "Cerrado",
  },
  allSaved: "Todo guardado",
  willSave: "Sin conexión · lo escrito se guardará al volver",
  openKey: "Abre tu clave para guardar",
  offlinePending: "Sin conexión · pendiente",
  keyNeeded: "Falta tu clave",
  savedJustNow: "Guardado hace un momento",
  savedMinutesAgo: (m) => `Guardado hace ${String(m)} min`,
  savedHoursAgo: (h) => `Guardado hace ${String(h)} h`,
  notAnEditorView: "esta dirección no es una vista del editor: revisa el enlace",
};

const en: HeaderText = {
  history: "History",
  back: "Back",
  forward: "Forward",
  breadcrumb: "You are here",
  kbFallback: "This KB",
  index: "Index",
  reviewView: "Document review",
  actions: "KB actions",
  view: "View",
  viewTitle: "Open the published version",
  review: "Review",
  floors: "Floors",
  yourKey: "Your MAE key",
  showPages: "Show the pages",
  hidePages: "Hide the pages",
  showPanel: "Show the right panel",
  hidePanel: "Hide the right panel",
  connection: {
    conectando: "Connecting…",
    "en-linea": "Connected",
    sincronizando: "Saving…",
    "sin-conexion": "Offline",
    bloqueado: "Stopped",
    cerrado: "Closed",
  },
  allSaved: "All saved",
  willSave: "Offline · your changes will be saved when you're back",
  openKey: "Open your key to save",
  offlinePending: "Offline · pending",
  keyNeeded: "Key needed",
  savedJustNow: "Saved just now",
  savedMinutesAgo: (m) => `Saved ${String(m)} min ago`,
  savedHoursAgo: (h) => `Saved ${String(h)} h ago`,
  notAnEditorView: "this address isn't an editor view: check the link",
};

export const HEADER_TEXT: Readonly<Record<Language, HeaderText>> = { es, en };
