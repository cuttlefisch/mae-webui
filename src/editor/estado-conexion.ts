// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que dice la cabecera de la conexión con MAE y de lo escrito (el estado del proveedor, en
// data-estado para el estilo y las pruebas), en palabras: si está todo guardado, si se está guardando,
// si espera a la conexión o a la clave. Nunca el nombre interno del estado. Y lo que dice la página de
// un nodo parado o de solo lectura.
import { uiLanguage, type Language } from "./idioma.ts";
import type { ModoNodo, Motivo } from "./mensajes.ts";
import { isNoAccess, noAccessSentence } from "./no-access.ts";
import type { EstadoProveedor } from "./proveedor.ts";
import { PUBLISHED_VIEW_TEXT } from "./published-view.ts";
import { WITHDRAWN_TEXT } from "./retirada.ts";
import { HEADER_TEXT } from "./textos-cabecera.ts";
import { sessionMessageIn } from "./textos-controles.ts";
import { PAGE_TEXT } from "./textos-pagina.ts";

// Los textos, del catálogo de la cabecera (textos-cabecera.ts), en el idioma de la interfaz. Las
// constantes son las del idioma de esta página: las pruebas de navegador las comparan con lo que se
// ve (el inglés, por omisión).
export const TEXTO_CONEXION: Readonly<Record<EstadoProveedor, string>> =
  HEADER_TEXT[uiLanguage()].connection;
// Corto: es lo que se tiene que ver en cualquier ancho (con la conexión, que se da por dicha).
export const TODO_GUARDADO = HEADER_TEXT[uiLanguage()].allSaved;
export const SE_GUARDARA = HEADER_TEXT[uiLanguage()].willSave;
export const ABRE_TU_CLAVE = HEADER_TEXT[uiLanguage()].openKey;

/**
 * El texto del estado. `pendiente` (del SharedWorker): hay algo sin mandar. Con el detalle de un estado
 * parado (el porqué, que ya está en palabras) detrás.
 */
/**
 * El estado de una KB de solo lectura (solo-lectura.ts): no hay nada que guardar, y la sesión del
 * editor (si la hay, o si se le negó) no dice nada de lo que se lee.
 */
export const ESTADO_SOLO_LECTURA = "solo-lectura";

/**
 * El detalle del estado en el idioma de la interfaz: el de un `motivo` con frase propia, en esa frase;
 * los fijos del servidor (sessionMessageIn), traducidos; cualquier otro, tal cual.
 */
export function detalleEnIdioma(detalle: string, idioma: Language, motivo?: Motivo): string {
  if (motivo === "solo-publicada") return PUBLISHED_VIEW_TEXT[idioma].text;
  if (motivo === "retirada") return WITHDRAWN_TEXT[idioma].status;
  if (isNoAccess(motivo)) return noAccessSentence(motivo, idioma);
  return sessionMessageIn(detalle, idioma);
}

export function textoDeConexion(
  estado: string,
  detalle?: string,
  pendiente?: boolean,
  idioma: Language = uiLanguage(),
  motivo?: Motivo,
): string {
  const t = HEADER_TEXT[idioma];
  if (estado === ESTADO_SOLO_LECTURA) return t.readOnly;
  if (motivo === "sin-clave") return t.openKey;
  if (motivo === "reintentando") return t.retrying;
  if (motivo === "sin-guardar") return t.notSaved;
  if (estado === "en-linea" && !detalle)
    return pendiente === true ? t.connection.sincronizando : t.allSaved;
  if (estado === "sin-conexion" && pendiente === true) return t.willSave;
  if (estado === "sincronizando" && !detalle) return t.connection.sincronizando;
  const base = (t.connection as Record<string, string | undefined>)[estado] ?? estado;
  return detalle ? `${base}: ${detalleEnIdioma(detalle, idioma, motivo)}` : base;
}

/** El tono de la ficha del estado: neutro (de paso), de marca (guardando), aviso o fallo. */
export type ChipTone = "neutral" | "brand" | "warning" | "danger";

/**
 * La ficha del estado en la cabecera: callada (sin ficha) con todo guardado; a la vista mientras se
 * guarda, se conecta, falta la conexión o la clave, o algo falla. `label`: unas palabras (la frase
 * entera sigue en #estado, para el lector de pantalla y las pruebas, y en el title de la ficha).
 * `delayed`: «guardando» solo sale si dura (CHIP_DELAY_MS); si no, la ficha parpadearía con cada tecla.
 */
export interface StatusChip {
  show: boolean;
  tone: ChipTone;
  label: string;
  delayed: boolean;
}

/**
 * Lo que tarda en salir «guardando» (ms). Lo que se escribe llega en bastante menos con la conexión
 * en línea: la ficha sale solo si algo tarda de verdad, y no aparece y desaparece con cada tecla.
 */
export const CHIP_DELAY_MS = 1200;

export function statusChip(
  estado: string,
  detalle?: string,
  pendiente?: boolean,
  idioma: Language = uiLanguage(),
  motivo?: Motivo,
): StatusChip {
  const t = HEADER_TEXT[idioma];
  const ficha = (tone: ChipTone, label: string, delayed = false): StatusChip => ({
    show: true,
    tone,
    label,
    delayed,
  });
  if (estado === ESTADO_SOLO_LECTURA) return ficha("neutral", t.readOnly);
  if (motivo === "sin-clave") return ficha("warning", t.keyNeeded);
  if (motivo === "reintentando") return ficha("warning", t.retryingChip);
  if (motivo === "sin-guardar") return ficha("danger", t.notSavedChip);
  const base = (t.connection as Record<string, string | undefined>)[estado] ?? estado;
  switch (estado) {
    case "en-linea":
    case "sincronizando":
      if (detalle) return ficha("warning", base);
      if (estado === "en-linea" && pendiente !== true)
        return { show: false, tone: "neutral", label: t.allSaved, delayed: false };
      return ficha("brand", t.connection.sincronizando, true);
    case "sin-conexion":
      return ficha("warning", pendiente === true ? t.offlinePending : base);
    case "bloqueado":
    case "cerrado":
      return ficha("danger", base);
    default:
      return ficha("neutral", base);
  }
}

/**
 * Lo que dice la página de un nodo que no se puede editar, o null si se puede: del catálogo de la
 * página (textos-pagina.ts), en el idioma de la interfaz.
 */
export function textoDeModo(m: ModoNodo, idioma: Language = uiLanguage()): string | null {
  const t = PAGE_TEXT[idioma];
  if (m.parado) {
    if (m.parado.motivo === "retirado") return t.pageRemoved;
    if (m.parado.motivo === "kb-solo-lectura") return t.kbNowReadOnly;
    if (m.parado.motivo === "restaurado") return t.pageRestored;
    return t.pageStopped(detalleEnIdioma(m.parado.mensaje, idioma, m.parado.motivoSesion));
  }
  return m.soloLectura ? t.readOnly : null;
}

/** Quién más está en la página, por su nombre (sin repetir, en orden), o nada si no hay nadie. */
export function textoDePresentes(
  nombres: readonly string[],
  idioma: Language = uiLanguage(),
): string {
  const t = PAGE_TEXT[idioma];
  const unicos = [...new Set(nombres.filter((n) => n.trim() !== ""))].sort((a, b) =>
    a.localeCompare(b, t.locale),
  );
  return unicos.length === 0 ? "" : t.present(unicos.join(", "));
}

/**
 * Cuánto hace que se guardó, en palabras («Saved just now», «… 3 min ago», «… 2 h ago»), para la
 * cabecera, como «Guardado» de un documento compartido. `ms`: los milisegundos desde entonces.
 */
export function guardadoHace(ms: number, idioma: Language = uiLanguage()): string {
  const t = HEADER_TEXT[idioma];
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 45) return t.savedJustNow;
  const min = Math.round(s / 60);
  if (min < 60) return t.savedMinutesAgo(Math.max(1, min));
  return t.savedHoursAgo(Math.floor(min / 60));
}

/** Cada cuánto se vuelve a decir cuánto hace (ms). */
export const CADA_GUARDADO_MS = 30_000;

/** El nombre de la copia que se guarda sin conexión: el título, sin lo que no cabe en un fichero. */
export function nombreDeCopia(titulo: string, id: string): string {
  const limpio = titulo
    .normalize("NFC")
    // Los de control, a propósito: un nombre de fichero no los lleva.
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return `${limpio === "" || /^\.+$/.test(limpio) ? id : limpio}.org`;
}
