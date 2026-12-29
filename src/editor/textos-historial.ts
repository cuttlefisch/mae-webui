// SPDX-License-Identifier: GPL-3.0-or-later
// Los textos del historial de una página (vista-historial.ts, historial.ts), en los idiomas de la
// interfaz (ADR-0022: un catálogo por área). El inglés tiene el tipo del español.
import type { Language } from "./idioma.ts";

export interface HistoryText {
  /** Dates in this locale (Intl). */
  locale: string;
  reading: string;
  empty: string;
  complete: string;
  readFailed: string;
  /** Why the history can't be read, by MAE's kind. */
  refusals: Readonly<Record<"not_member" | "e2e_unsupported" | "published_view_only", string>>;
  /** Why a version wasn't restored, by MAE's kind (or the key not open). */
  restoreRefusals: Readonly<
    Record<
      | "stale_version"
      | "signature_required"
      | "signature_invalid"
      | "epoch_fenced"
      | "invalid_transition"
      | "role_forbidden"
      | "published_view_only"
      | "no_connection"
      | "no_answer",
      string
    >
  >;
  notRestored: (detail: string) => string;
  /** «Show more»: the older versions. */
  more: string;
  restoreThis: string;
  restoreLabel: (seq: number) => string;
  /** One version's text, and what changed since. */
  view: string;
  viewLabel: (seq: number) => string;
  changes: string;
  changesLabel: (seq: number) => string;
  readingVersion: string;
  versionFailed: string;
  notVerified: string;
  noChanges: string;
  comparing: (from: number, to: number) => string;
  state: string;
  priority: string;
  tags: string;
  restoring: (seq: number) => string;
  restored: (seq: number) => string;
  /** A version's kind, in words. */
  kinds: Readonly<Record<"edit" | "import" | "seed" | "rebirth" | "delete" | "pruned", string>>;
  named: string;
  rolledBack: string;
  rolledBackFrom: (seq: number) => string;
  /** Who, in words. */
  you: string;
  signedRelay: string;
  meshPeer: string;
}

const es: HistoryText = {
  locale: "es-ES",
  reading: "Leyendo el historial…",
  empty: "Aún no hay versiones de esta página.",
  complete: "Todo el historial desde que se empezó a registrar.",
  readFailed: "No se pudo leer el historial. Vuelve a abrir la sección para probar otra vez.",
  refusals: {
    not_member: "No puedes leer el historial de esta página.",
    e2e_unsupported: "Esta KB está cifrada de extremo a extremo: su historial no se guarda en MAE.",
    published_view_only:
      "Solo ves la versión publicada: el historial es para quien edita la página.",
  },
  restoreRefusals: {
    stale_version:
      "La página cambió mientras tanto: no se restauró. Mira el historial otra vez y vuelve a elegir.",
    signature_required: "Abre tu clave: restaurar una versión va firmado.",
    signature_invalid: "MAE no aceptó la firma. Abre tu clave otra vez y vuelve a probar.",
    epoch_fenced: "Tu permiso en esta KB acaba de cambiar. Vuelve a probar en un momento.",
    invalid_transition: "La petición llegó tarde (más de unos minutos). Vuelve a probar.",
    role_forbidden: "Solo quien edita esta página puede restaurar una versión.",
    published_view_only: "Solo ves la versión publicada: restaurar es para quien edita la página.",
    no_connection: "Sin conexión con el servidor: no se restauró. Vuelve a probar cuando vuelva.",
    no_answer:
      "No llegó la respuesta: puede que se haya restaurado. Mira el historial antes de volver a probar.",
  },
  notRestored: (d) => `No se restauró: ${d}`,
  more: "Ver más",
  restoreThis: "Restaurar esta versión",
  restoreLabel: (n) => `Restaurar la versión ${String(n)}`,
  view: "Ver",
  viewLabel: (n) => `Ver la versión ${String(n)}`,
  changes: "Cambios",
  changesLabel: (n) => `Cambios desde la versión ${String(n)}`,
  readingVersion: "Leyendo la versión…",
  versionFailed: "No se pudo leer esta versión. Vuelve a probar.",
  notVerified: "MAE no pudo comprobar esta versión.",
  noChanges: "No hay diferencias.",
  comparing: (a, b) => `De la versión ${String(a)} a la ${String(b)}`,
  state: "Estado",
  priority: "Prioridad",
  tags: "Etiquetas",
  restoring: (n) => `Restaurando la versión ${String(n)}…`,
  restored: (n) => `Restaurada la versión ${String(n)}. Arriba, la versión nueva.`,
  kinds: {
    edit: "Edición",
    import: "Importada",
    seed: "Sembrada",
    rebirth: "Vuelta a crear",
    delete: "Quitada",
    pruned: "Podada",
  },
  named: "Versión con nombre",
  rolledBack: "Restaurada",
  rolledBackFrom: (n) => `Restaurada desde la versión ${String(n)}`,
  you: "tú",
  signedRelay: "un relevo firmado",
  meshPeer: "otro demonio",
};

const en: HistoryText = {
  locale: "en-GB",
  reading: "Reading the history…",
  empty: "This page has no versions yet.",
  complete: "The whole history since recording began.",
  readFailed: "The history couldn't be read. Open the section again to retry.",
  refusals: {
    not_member: "You can't read this page's history.",
    e2e_unsupported: "This KB is end-to-end encrypted: MAE doesn't keep its history.",
    published_view_only: "You see the published version only: the history is for editors.",
  },
  restoreRefusals: {
    stale_version:
      "The page changed in the meantime, so nothing was restored. Look at the history again and choose again.",
    signature_required: "Open your key: restoring a version is signed.",
    signature_invalid: "MAE didn't accept the signature. Open your key again and retry.",
    epoch_fenced: "Your permission in this KB just changed. Retry in a moment.",
    invalid_transition: "The request arrived too late (more than a few minutes). Retry.",
    role_forbidden: "Only an editor of this page can restore a version.",
    published_view_only: "You see the published version only: restoring is for editors.",
    no_connection: "No connection to the server, so nothing was restored. Retry when it is back.",
    no_answer: "No answer arrived: it may have been restored. Check the history before retrying.",
  },
  notRestored: (d) => `Not restored: ${d}`,
  more: "Show more",
  restoreThis: "Restore this version",
  restoreLabel: (n) => `Restore version ${String(n)}`,
  view: "View",
  viewLabel: (n) => `View version ${String(n)}`,
  changes: "Changes",
  changesLabel: (n) => `Changes since version ${String(n)}`,
  readingVersion: "Reading the version…",
  versionFailed: "This version couldn't be read. Retry.",
  notVerified: "MAE couldn't verify this version.",
  noChanges: "No differences.",
  comparing: (a, b) => `From version ${String(a)} to version ${String(b)}`,
  state: "State",
  priority: "Priority",
  tags: "Tags",
  restoring: (n) => `Restoring version ${String(n)}…`,
  restored: (n) => `Version ${String(n)} restored. The new version is at the top.`,
  kinds: {
    edit: "Edit",
    import: "Imported",
    seed: "Seeded",
    rebirth: "Recreated",
    delete: "Removed",
    pruned: "Pruned",
  },
  named: "Named version",
  rolledBack: "Restored",
  rolledBackFrom: (n) => `Restored from version ${String(n)}`,
  you: "you",
  signedRelay: "a signed relay",
  meshPeer: "another daemon",
};

export const HISTORY_TEXT: Readonly<Record<Language, HistoryText>> = { en, es };
