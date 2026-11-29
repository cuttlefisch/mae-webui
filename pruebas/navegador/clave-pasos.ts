// SPDX-License-Identifier: GPL-3.0-or-later
// Los pasos de la página de la clave que repiten las pruebas (en Node, con Playwright).
import { expect, type Page } from "@playwright/test";

/**
 * El paso 2 de la página de la clave: la frase dos veces, descargar la copia y confirmar que se
 * guardó. Desde entonces se puede vincular (la vinculación va tras la copia).
 */
export async function guardarCopia(page: Page, frase: string): Promise<void> {
  await page.getByLabel("Copy passphrase").fill(frase);
  await page.getByLabel("Repeat the passphrase").fill(frase);
  const descarga = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download the copy", exact: true }).click();
  await descarga;
  await expect(page.getByRole("status")).toContainText("Copy downloaded");
  await page.getByLabel("I have saved the copy and know its passphrase").check();
}
