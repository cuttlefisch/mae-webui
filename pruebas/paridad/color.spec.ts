// SPDX-License-Identifier: GPL-3.0-or-later
// Las guardas de color.ts, en cada navegador: que lea bien un color conocido, que un lienzo con ruido
// falle en vez de torcer una medida, y que un color fuera de sRGB se diga (donde hay lienzos P3).
import { expect, test } from "@playwright/test";
import { leerColor, luminanciaDe, luminanciaDelFondo } from "./color.ts";

test("lee un color en sRGB, sea cual sea cómo se escribió", async ({ page }) => {
  await page.setContent(
    '<p id="a" style="color: oklch(0.5 0 0)">x</p><p id="b" style="color: rgb(0, 128, 255)">y</p>',
  );
  const a = await leerColor(page, "#a", "color");
  const b = await leerColor(page, "#b", "color");
  expect(b.rgb).toEqual([0, 128, 255]);
  // oklch(0.5 0 0) es un gris medio: sus tres canales, iguales.
  expect(new Set(a.rgb).size).toBe(1);
  expect(luminanciaDe([255, 255, 255])).toBeCloseTo(1);
});

test("un lienzo con ruido hace fallar la lectura, no la tuerce", async ({ page }) => {
  await page.setContent('<p id="a" style="color: rgb(0, 128, 255)">x</p>');
  await page.evaluate(() => {
    // El método del prototipo, a propósito: se envuelve y se llama con su `this` (apply, abajo).
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const leer = CanvasRenderingContext2D.prototype.getImageData;
    CanvasRenderingContext2D.prototype.getImageData = function (...a: Parameters<typeof leer>) {
      const d = leer.apply(this, a);
      d.data[0] = (d.data[0] ?? 0) ^ 1; // un bit de ruido, como la protección contra la huella
      return d;
    };
  });
  await expect(leerColor(page, "#a", "color")).rejects.toThrow(/ruido/);
});

test("un color fuera de sRGB se dice, donde el navegador tiene lienzos display-p3", async ({
  page,
}) => {
  await page.setContent(
    '<p id="dentro" style="color: rgb(0, 128, 255)">x</p><p id="fuera" style="color: color(display-p3 0 1 0)">y</p>',
  );
  const dentro = await leerColor(page, "#dentro", "color");
  const fuera = await leerColor(page, "#fuera", "color");
  test.skip(
    fuera.recortado === null,
    "este navegador no tiene lienzos display-p3: el recorte no se puede ver",
  );
  expect(dentro.recortado).toBe(false);
  expect(fuera.recortado).toBe(true);
});

test("sin fondo en el cuerpo ni en la raíz, el fondo es el del lienzo (Canvas), no negro", async ({
  page,
}) => {
  // Lo que daba 2,23:1 en P-102: el azul de los enlaces del navegador contra «transparente = negro».
  await page.emulateMedia({ colorScheme: "light" });
  await page.setContent('<p><a id="a" href="#x">x</a></p>');
  expect((await luminanciaDelFondo(page)).y).toBeCloseTo(1);
  // Con color-scheme: dark en la raíz, el lienzo es el oscuro del navegador.
  await page.setContent('<html style="color-scheme: dark"><body><p>x</p></body></html>');
  expect((await luminanciaDelFondo(page)).y).toBeLessThan(0.1);
  // El elemento de la medida no se queda en la página.
  expect(await page.locator("[data-paridad-lienzo]").count()).toBe(0);
  // Y un fondo propio manda.
  await page.setContent('<body style="background: rgb(0, 0, 0)"><p>x</p></body>');
  expect((await luminanciaDelFondo(page)).y).toBeCloseTo(0);
});
