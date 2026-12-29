// SPDX-License-Identifier: GPL-3.0-or-later
// El texto de un formulario que aún no se mandó (el título de una página nueva, un comentario de
// revisión, un motivo): al entrar otra vez, la pestaña no se va si lo hay (ClienteSesion.irAEntrar), y
// entrar se abre en una ventana aparte, como con los cambios sin mandar del cuerpo de la página.
//
// Solo cuentan los campos marcados con UNSENT_TEXT_ATTR: los que guardan su texto hasta que se pulsa
// mandar. Los que mandan al escribir (el título de la página, las propiedades existentes) no lo llevan:
// su texto ya se fue, y contarlos abriría ventanas sin motivo. Un campo cuenta si su valor no es el de
// partida (defaultValue): quien rellena un campo desde el código lo pone también en defaultValue si ese
// texto ya está mandado.

/** El atributo que marca un campo cuyo texto espera a mandarse. */
export const UNSENT_TEXT_ATTR = "data-unsent-text";

/** Lo que se mira de un campo (un HTMLInputElement o HTMLTextAreaElement; las pruebas dan uno de mentira). */
export interface TextField {
  readonly value: string;
  readonly defaultValue: string;
  readonly disabled: boolean;
  readonly readOnly: boolean;
  readonly isConnected: boolean;
  closest(selector: string): unknown;
}

/** Fuera de la vista: un diálogo cerrado (nativo o de Web Awesome) o un antepasado oculto. */
const HIDDEN_ANCESTOR = "dialog:not([open]), wa-dialog:not([open]), [hidden]";

/** Si este campo marcado tiene texto que se perdería al irse la pestaña. */
export function holdsUnsentText(field: TextField): boolean {
  if (!field.isConnected || field.disabled || field.readOnly) return false;
  if (field.value === field.defaultValue) return false;
  return field.closest(HIDDEN_ANCESTOR) === null;
}

/** Los campos marcados, para querySelectorAll. */
export const UNSENT_FIELDS = `input[${UNSENT_TEXT_ATTR}], textarea[${UNSENT_TEXT_ATTR}]`;

/** Si alguno de estos campos (los de UNSENT_FIELDS) tiene texto sin mandar. */
export function hasUnsentText(fields: Iterable<TextField>): boolean {
  for (const f of fields) {
    if (holdsUnsentText(f)) return true;
  }
  return false;
}

/** Si esta página tiene texto sin mandar; sin documento (el SharedWorker, las pruebas en Node), no. */
export function pageHasUnsentText(): boolean {
  if (typeof document === "undefined") return false;
  return hasUnsentText(
    document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(UNSENT_FIELDS),
  );
}
