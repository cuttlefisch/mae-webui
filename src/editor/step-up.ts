// SPDX-License-Identifier: GPL-3.0-or-later
// Confirmar que se es quien está dentro (ADR-0005): cuando MAE niega un acto
// de persona porque la entrada es vieja o no trae segundo factor, la negativa lleva un enlace a
// /_/entrar?confirmar=1. El servidor pide al proveedor una entrada nueva (max_age=0) y vuelve a esta
// misma página. Lo que se comprueba (la misma persona, una entrada de ahora) lo hace el servidor; aquí
// solo se arma el enlace.
/** Los kinds de MAE que se arreglan confirmando (review/strength.rs de MAE). */
export const STEP_UP_KINDS: ReadonlySet<string> = new Set([
  "reauthentication_required",
  "mfa_required",
]);

/**
 * El enlace para confirmar ante la negativa `kind`, que vuelve a `path`. El servidor solo admite una
 * ruta suya sin consulta ni ancla (bff/volver.ts); con otra, vuelve a la de inicio. Si `kind` no se
 * arregla confirmando, null.
 */
export function stepUpHref(kind: string, path: string): string | null {
  if (!STEP_UP_KINDS.has(kind)) return null;
  const q = new URLSearchParams({ confirmar: "1", a: path });
  return `/_/entrar?${q.toString()}`;
}

/** Añade a `el` el enlace de confirmar (`text`), si `kind` lo pide: de vuelta a la ruta de esta pestaña. */
export function appendStepUpLink(el: HTMLElement, kind: string, text: string): void {
  const href = stepUpHref(kind, location.pathname);
  if (href === null) return;
  const a = el.ownerDocument.createElement("a");
  a.href = href;
  a.textContent = text;
  el.append(" ", a);
}
