// SPDX-License-Identifier: GPL-3.0-or-later
// Las tablas de org en el editor (src/editor/tablas-cm.ts), en un CodeMirror de verdad, en Chromium y
// Firefox: se alinean en el texto cuando quien edita sale de la fila (Tab ya alineaba: ordenes.spec.ts),
// deshacer quita la alineación y después lo escrito, un cambio de otro no alinea nada, y sus líneas van
// en letra de ancho fijo sin partirse.
import { expect, test, type Page } from "@playwright/test";
import { abrir, type Pruebas } from "./comun";

type Global = { pruebas: Pruebas; ed: ReturnType<Pruebas["tablas"]["montar"]> };

const TEXTO = "Antes\n| a | b |\n|-\n| c | d |\nDespués\n";

async function montar(page: Page, texto = TEXTO): Promise<void> {
  await abrir(page);
  await page.evaluate((t) => {
    const g = globalThis as unknown as Global;
    g.ed = g.pruebas.tablas.montar(t);
  }, texto);
}
const doc = (page: Page) =>
  page.evaluate(() => (globalThis as unknown as Global).ed.vista.state.doc.toString());
const poner = (page: Page, pos: number) =>
  page.evaluate((p) => {
    const v = (globalThis as unknown as Global).ed.vista;
    v.dispatch({ selection: { anchor: p } });
    v.focus();
  }, pos);

test("tablas: al salir de la fila que se escribió, la tabla se alinea; deshacer lo quita", async ({
  page,
}) => {
  await montar(page);
  // Tras la «a» de la primera fila, se escribe: la fila no se alinea mientras se está en ella.
  await poner(page, TEXTO.indexOf("a |") + 1);
  await page.keyboard.type("lfa");
  expect(await doc(page)).toBe("Antes\n| alfa | b |\n|-\n| c | d |\nDespués\n");
  // Se sale de la fila: la tabla entera, alineada.
  await page.keyboard.press("ArrowDown");
  await expect
    .poll(() => doc(page))
    .toBe("Antes\n| alfa | b |\n|------+---|\n| c    | d |\nDespués\n");
  // Deshacer: primero la alineación, después lo escrito.
  await page.keyboard.press("ControlOrMeta+z");
  expect(await doc(page)).toBe("Antes\n| alfa | b |\n|-\n| c | d |\nDespués\n");
});

test("tablas: un cambio de otro (sin evento de quien edita) no alinea nada", async ({ page }) => {
  await montar(page);
  await page.evaluate(() => {
    const v = (globalThis as unknown as Global).ed.vista;
    v.dispatch({ changes: { from: v.state.doc.toString().indexOf("c |") + 1, insert: "ccc" } });
    v.dispatch({ selection: { anchor: 0 } });
  });
  await page.waitForTimeout(100);
  expect(await doc(page)).toBe("Antes\n| a | b |\n|-\n| cccc | d |\nDespués\n");
});

test("tablas: sus líneas, en letra de ancho fijo y sin partirse; las demás, no", async ({
  page,
}) => {
  const larga = `| ${"x".repeat(300)} | y |`;
  await montar(page, `Texto normal\n${larga}\n`);
  const fila = page.locator(".cm-line.cm-tabla");
  await expect(fila).toHaveCount(1);
  await expect(fila).toHaveCSS("white-space", "pre");
  const fuente = await fila.evaluate((e) => getComputedStyle(e).fontFamily);
  const normal = await page
    .locator(".cm-line")
    .first()
    .evaluate((e) => getComputedStyle(e).fontFamily);
  expect(fuente).not.toBe(normal);
  // Una sola línea en pantalla (no partida): su alto, el de una línea.
  const alto = await fila.evaluate((e) => e.getBoundingClientRect().height);
  const altoNormal = await page
    .locator(".cm-line")
    .first()
    .evaluate((e) => e.getBoundingClientRect().height);
  expect(alto).toBeLessThan(altoNormal * 1.5);
});
