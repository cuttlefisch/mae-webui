// SPDX-License-Identifier: GPL-3.0-or-later
// asentar (pruebas/flujos/flujo.ts) con una página que deja de pintar: falla a su plazo, no a los 3
// minutos de la prueba, y dice qué JavaScript no soltaba el hilo (parada.ts). Solo en Chromium: la pila
// sale de su depurador.
import { expect, test } from "@playwright/test";
import { existsSync } from "node:fs";
import { asentar, trasFallo } from "../flujos/flujo.ts";

test.skip(
  ({ browserName }) => browserName !== "chromium",
  "la pila sale del depurador de Chromium",
);

test("una página que pinta se asienta", async ({ page }) => {
  await page.setContent("<!doctype html><title>bien</title><p>hola</p>");
  await asentar(page, 2_000);
});

test("una página que no suelta el hilo: falla a su plazo y dice qué función corría", async ({
  page,
}) => {
  await page.setContent(
    "<!doctype html><title>parada</title><p>hola</p><script>" +
      "function buclePlantado() { for (;;) {} }" +
      "</script>",
  );
  // Como en los flujos, la página ya pasó por asentar antes de pararse (y así enciende el depurador).
  await asentar(page, 2_000);
  // Sin esperar: no vuelve nunca. Lo que la prueba pida después llega a la página detrás de él, así
  // que el bucle ya corre cuando asentar pide sus fotogramas (sin esperas fijas).
  const bucle = page.evaluate(() => {
    (window as unknown as { buclePlantado: () => void }).buclePlantado();
  });
  bucle.catch(() => undefined);
  const error = await asentar(page, 2_000).then(
    () => undefined,
    (e: unknown) => (e instanceof Error ? e.message : String(e)),
  );
  // Si asentar esperase a los 3 minutos de antes, la prueba caería por su plazo antes de llegar aquí.
  expect(error).toContain("la página no pinta en 2 s");
  expect(error).toContain("razón=");
  expect(error).toContain("buclePlantado");
});

// Tras un paso que falló (trasFallo): la conexión, la parada y la captura, dentro del plazo de la prueba.
test("tras un fallo, una página viva: su conexión, sin parada, y su captura", async ({ page }) => {
  await page.setContent(
    '<!doctype html><title>viva</title><p>hola</p><span id="estado" data-estado="desconectado" title="Offline: 1006"></span>',
  );
  const captura = test.info().outputPath("viva.png");
  const r = await trasFallo(page, captura, []);
  expect(r.conexion).toBe("desconectado: Offline: 1006");
  expect(r.parada).toBeUndefined();
  expect(r.problemas?.h1).toBe(0);
  expect(existsSync(captura)).toBe(true);
});

test("tras un fallo, una página parada: lo dice, con lo que corría, antes del plazo de la prueba", async ({
  page,
}) => {
  // Con el plazo de antes (60 s para pintar), no llegaba: la prueba caía antes.
  test.setTimeout(45_000);
  await page.setContent(
    '<!doctype html><title>parada</title><p>hola</p><span id="estado" data-estado="en-linea" title="Online"></span><script>' +
      "function buclePlantado() { for (;;) {} }" +
      "</script>",
  );
  await asentar(page, 2_000);
  const bucle = page.evaluate(() => {
    (window as unknown as { buclePlantado: () => void }).buclePlantado();
  });
  bucle.catch(() => undefined);
  const r = await trasFallo(page, test.info().outputPath("parada.png"), []);
  expect(r.conexion).toBe("sin respuesta de la página");
  expect(r.parada).toContain("la página no pinta en 10 s");
  expect(r.parada).toContain("buclePlantado");
  expect(r.problemas).toBeUndefined();
});
