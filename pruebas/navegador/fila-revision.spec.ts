// SPDX-License-Identifier: GPL-3.0-or-later
// La fila del estado de la revisión (src/editor/vista-fila-revision.ts) en Chromium y Firefox, con el
// ejemplo de MAE de kb/review.status: su código, su condición, lo que espera y el enlace a las
// revisiones; y sin revisión de documentos (una negativa), no se ve.
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { abrir, type Pruebas } from "./comun";

const ejemplo = (
  JSON.parse(readFileSync(new URL("../datos/revisiones/status.json", import.meta.url), "utf8")) as {
    examples: { name: string; response: unknown }[];
  }
).examples.find((x) => x.name === "in force, with a newer draft in review");

test("la fila: código, condición, lo que espera y el enlace a las revisiones", async ({ page }) => {
  await abrir(page);
  await page.evaluate((r) => {
    (globalThis as unknown as { pruebas: Pruebas }).pruebas.filaRevision.montar(r);
  }, ejemplo?.response);
  const fila = page.locator("#fila-revision");
  await expect(fila).toBeVisible();
  await expect(fila).toContainText("Revisión: PRO-1 · ");
  await expect(fila).toContainText("Una versión en revisión: aprobar: ");
  await expect(fila.getByRole("link", { name: "Ver las revisiones" })).toHaveAttribute(
    "href",
    "/_/editor/kb1/revisiones",
  );
});

test("sin revisión de documentos (o sin poder leerla), la fila no se ve", async ({ page }) => {
  await abrir(page);
  await page.evaluate(() => {
    (globalThis as unknown as { pruebas: Pruebas }).pruebas.filaRevision.montar(null);
  });
  await page.waitForTimeout(200);
  await expect(page.locator("#fila-revision")).toBeHidden();
});
