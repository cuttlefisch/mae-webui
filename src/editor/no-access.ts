// SPDX-License-Identifier: GPL-3.0-or-later
// kb/join answered with kind not_member. MAE answers a missing KB the same way, on purpose, so what is
// said never tells the two apart. The provider stops retrying (proveedor.ts) and the page offers to try
// again, also when the tab is seen again (someone may have been given access meanwhile).
// The same for a KB whose join policy files a non-member's join as a request (kb/join answers status
// "pending", union-paginada.ts): no access until someone who can accepts it, with its own sentence.
import type { Language } from "./idioma.ts";
import type { Motivo } from "./mensajes.ts";

/** MAE's error.data.kind. */
export const NOT_MEMBER = "not_member";

/** The session's state detail (display only: the page decides by the message's `motivo`). */
export const NO_ACCESS_TEXT = "No tienes acceso a esta KB, o no existe.";

/** The same, for a join waiting to be accepted (kb/join, status "pending"). */
export const JOIN_PENDING_TEXT = "esta identidad no es miembro de la KB (solicitud pendiente)";

export const NO_ACCESS: Readonly<
  Record<Language, { text: string; pending: string; retry: string }>
> = {
  es: {
    text: NO_ACCESS_TEXT,
    pending: "Aún no tienes acceso a esta KB: tu entrada espera a que la acepte quien puede.",
    retry: "Volver a intentar",
  },
  en: {
    text: "You don't have access to this KB, or it doesn't exist.",
    pending:
      "You don't have access to this KB yet: your request to join waits for someone who can to accept it.",
    retry: "Try again",
  },
};

/** Whether it is one of the two (the page shows the notice and «try again» for both). */
export const isNoAccess = (motivo: Motivo | undefined): boolean =>
  motivo === "sin-acceso" || motivo === "pendiente";

/** The notice's sentence for a motivo that isNoAccess. */
export const noAccessSentence = (motivo: Motivo | undefined, idioma: Language): string =>
  motivo === "pendiente" ? NO_ACCESS[idioma].pending : NO_ACCESS[idioma].text;

/**
 * At most one check per this long when the tab is seen again: each check remounts the page and
 * announces the notice again (role=alert), so switching windows back and forth must not repeat it.
 * The «try again» button is never limited.
 */
export const SEEN_CHECK_GAP_MS = 30_000;

/**
 * Calls `seen` when the tab is looked at again (shown, or its window focused), at most once per
 * `gapMs`. `now` is the clock (tests pass their own).
 */
export function onTabSeen(
  doc: EventTarget & { readonly hidden: boolean },
  win: EventTarget,
  seen: () => void,
  gapMs = SEEN_CHECK_GAP_MS,
  now: () => number = () => Date.now(),
): void {
  let last = -Infinity;
  const check = () => {
    if (doc.hidden) return;
    const t = now();
    if (t - last < gapMs) return;
    last = t;
    seen();
  };
  doc.addEventListener("visibilitychange", check);
  win.addEventListener("focus", check);
}
