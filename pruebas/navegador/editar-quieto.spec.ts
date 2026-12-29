// SPDX-License-Identifier: GPL-3.0-or-later
// «Editar» no se mueve entre que se baja y se sube el ratón (issue 67): lo que llega tarde encima de
// él (la presencia, un aviso, las fechas de MAE) no lo baja, y el clic abre el editor.
import { expect, test } from "@playwright/test";
import type { PruebasNodo } from "./pagina-nodo";

type Global = { pruebasNodo: PruebasNodo };

for (const width of [390, 1280]) {
  test(`a ${String(width)} px, «Editar» no se mueve con lo que llega tarde y el clic lo abre`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/pruebas/navegador/pagina-nodo.html");
    await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
    await page.evaluate(() => document.fonts.ready);
    const editar = page.locator("#editar-pagina");
    await expect(editar).toBeEnabled();
    const antes = await editar.boundingBox();
    if (antes === null) throw new Error("«Editar» no se ve");
    await page.mouse.move(antes.x + antes.width / 2, antes.y + antes.height / 2);
    await page.mouse.down();
    // Cada llegada se compara con lo de justo antes: se sabe cuál lo movió.
    let previa = antes;
    const sigueIgual = async (tras: string) => {
      const ahora = await editar.boundingBox();
      expect.soft(ahora, tras).toEqual(previa);
      previa = ahora ?? previa;
    };

    await page.evaluate(() => {
      (globalThis as unknown as Global).pruebasNodo.presencia("Ada");
    });
    await expect(page.locator("#presentes")).toContainText("Ada");
    await sigueIgual("tras la presencia");

    await page.evaluate(() => {
      (globalThis as unknown as Global).pruebasNodo.fechas();
    });
    await expect(page.locator(".meta-fecha")).toHaveCount(2);
    await sigueIgual("tras las fechas");

    // Un aviso de #modo que llega tarde sí lo baja (sigue en su sitio, a la vista): no se mira aquí.

    await page.mouse.up();
    await expect(page.locator("#vista .cm-content")).toBeVisible();
  });
}
