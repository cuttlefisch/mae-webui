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
  /** The «what's new» link's title (its text is the news page's own title). */
  newsTitle: string;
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
  /** A save that failed for a passing reason: being retried, or given up (the chip's short words). */
  retrying: string;
  notSaved: string;
  retryingChip: string;
  notSavedChip: string;
  /** A read-only KB (a mirror of a publication repository): nothing is written, nothing to save. */
  readOnly: string;
  /** «Saved …», like a shared document. */
  savedJustNow: string;
  savedMinutesAgo: (minutes: number) => string;
  savedHoursAgo: (hours: number) => string;
  /** An address that is not an editor view. */
  notAnEditorView: string;
  /** A KB name in the address that isn't valid. */
  invalidKb: string;
  /** The skip link, first on the page (keyboard and screen readers). */
  skipToContent: string;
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
  newsTitle: "Lo último que ha cambiado en esta KB",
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
  retrying: "MAE no pudo guardar: reintentando",
  notSaved: "MAE sigue sin poder guardar: se dejó de reintentar; guarda una copia",
  retryingChip: "Reintentando…",
  notSavedChip: "Sin guardar",
  readOnly: "Solo lectura",
  savedJustNow: "Guardado hace un momento",
  savedMinutesAgo: (m) => `Guardado hace ${String(m)} min`,
  savedHoursAgo: (h) => `Guardado hace ${String(h)} h`,
  notAnEditorView: "esta dirección no es una vista del editor: revisa el enlace",
  invalidKb: "KB no válida: revisa el enlace (solo minúsculas, cifras y «-»)",
  skipToContent: "Ir al contenido",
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
  newsTitle: "What has changed lately in this KB",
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
  retrying: "MAE couldn't save: retrying",
  notSaved: "MAE still can't save: no longer retrying; save a copy",
  retryingChip: "Retrying…",
  notSavedChip: "Not saved",
  readOnly: "Read only",
  savedJustNow: "Saved just now",
  savedMinutesAgo: (m) => `Saved ${String(m)} min ago`,
  savedHoursAgo: (h) => `Saved ${String(h)} h ago`,
  notAnEditorView: "this address isn't an editor view: check the link",
  invalidKb: "Invalid KB: check the link (lowercase letters, digits and «-» only)",
  skipToContent: "Skip to content",
};

export const HEADER_TEXT: Readonly<Record<Language, HeaderText>> = { es, en };
