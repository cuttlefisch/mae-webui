// SPDX-License-Identifier: GPL-3.0-or-later
// La página se abre leyendo (src/editor/vista-lectura.ts): para escribir, antes se pulsa «Edit». El
// modo va en la dirección (?modo=editar): si ya se edita, no hay nada que pulsar.
import { expect, type Page } from "@playwright/test";
import { PAGE_TEXT } from "../../src/editor/textos-pagina.ts";

/** Los textos del centro en el idioma de las pruebas (el de omisión: inglés). */
export const TEXTOS_PAGINA = PAGE_TEXT.en;

/** El botón «Edit» del centro (no otro «Edit» de la página). */
export const botonEditar = (page: Page) =>
  page.locator("#vista").getByRole("button", { name: TEXTOS_PAGINA.edit, exact: true });

/** El botón «Done» del centro: en el mismo sitio que «Edit», editando. */
export const botonHecho = (page: Page) =>
  page.locator("#vista").getByRole("button", { name: TEXTOS_PAGINA.done, exact: true });

/** Pasa a editar (si no se editaba ya) y espera al editor a la vista. */
export async function editar(page: Page, timeout = 30_000): Promise<void> {
  const editor = page.locator("#vista .cm-content");
  if (!(await editor.isVisible())) await botonEditar(page).click({ timeout });
  await expect(editor).toBeVisible({ timeout });
}
