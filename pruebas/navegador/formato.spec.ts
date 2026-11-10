// SPDX-License-Identifier: GPL-3.0-or-later
// El formato a la vista (src/editor/formato-cm.ts) en un CodeMirror de verdad, en Chromium y
// Firefox, sin el demonio: el análisis lo pide solo con el modo puesto; lo que se escribe mientras
// mae-org analiza mueve su respuesta; la de antes de recargar no se pone; y lo oculto es atómico para el movimiento del cursor de
// CodeMirror. Lo de la página del editor (el botón, la copia, la coedición) está en
// entorno/editor.spec.ts.
import { expect, test, type Page } from "@playwright/test";
import { abrir, type Pruebas } from "./comun";

const TEXTO = "* Uno\nx *negrita* y\n";

/** Monta el editor de la página de pruebas (queda en globalThis.ed). */
async function montar(page: Page, inicial: boolean): Promise<void> {
  await abrir(page);
  await page.evaluate(
    ({ texto, inicial }) => {
      const g = globalThis as unknown as { pruebas: Pruebas; ed: unknown };
      g.ed = g.pruebas.formato.montar(texto, inicial);
    },
    { texto: TEXTO, inicial },
  );
}

type Global = {
  pruebas: Pruebas;
  ed: ReturnType<Pruebas["formato"]["montar"]>;
};

/** Cuántos análisis se han pedido. */
const pedidos = (page: Page) =>
  page.evaluate(() => (globalThis as unknown as Global).ed.pedidos.length);

/** Contesta el análisis `i` con lo que da mae-org (el Worker) para el texto que se le pidió. */
const contestar = (page: Page, i: number) =>
  page.evaluate(async (i) => {
    const g = globalThis as unknown as Global;
    const p = g.ed.pedidos[i];
    if (!p) throw new Error(`no hay pedido ${String(i)}`);
    p.contestar(await g.pruebas.cliente.formato(p.texto));
  }, i);

const modo = (page: Page, puesto: boolean) =>
  page.evaluate((puesto) => {
    const g = globalThis as unknown as Global;
    g.ed.vista.dispatch({ effects: g.pruebas.formato.cambiarModo.of(puesto) });
  }, puesto);

const escribir = (page: Page, desde: number, texto: string) =>
  page.evaluate(
    ({ desde, texto }) => {
      (globalThis as unknown as Global).ed.vista.dispatch({
        changes: { from: desde, insert: texto },
      });
    },
    { desde, texto },
  );

const linea = (page: Page, n: number) => page.locator(".cm-content .cm-line").nth(n);

test("formato: con el modo quitado no se pide ningún análisis; al ponerlo, sí; al quitarlo, se deja de pedir", async ({
  page,
}) => {
  await montar(page, false);
  await escribir(page, TEXTO.length, "más ");
  expect(await pedidos(page)).toBe(0);
  await expect(linea(page, 1)).toHaveText("x *negrita* y");
  await modo(page, true);
  expect(await pedidos(page)).toBe(1);
  await contestar(page, 0);
  await expect(linea(page, 1)).toHaveText("x negrita y");
  await expect(linea(page, 0)).toHaveText("Uno");
  await modo(page, false);
  await expect(linea(page, 1)).toHaveText("x *negrita* y");
  await escribir(page, 0, "a");
  expect(await pedidos(page)).toBe(1);
});

test("formato: lo escrito mientras mae-org analiza mueve su respuesta, y se pide otra vez", async ({
  page,
}) => {
  await montar(page, true);
  expect(await pedidos(page)).toBe(1);
  // Antes de que llegue la respuesta, se escribe delante (con caracteres de varias unidades).
  await escribir(page, TEXTO.indexOf("x"), "ñ😀 ");
  await contestar(page, 0);
  // Lo oculto es lo de la respuesta, movido: las estrellas, no otros caracteres.
  await expect(linea(page, 1)).toHaveText("ñ😀 x negrita y");
  await expect(linea(page, 1).locator(".cm-fmt-negrita")).toHaveText("negrita");
  expect(await pedidos(page)).toBe(2);
});

test("formato: la respuesta pedida antes de recargar (un estado nuevo) no se pone", async ({
  page,
}) => {
  await montar(page, true);
  expect(await pedidos(page)).toBe(1);
  await page.evaluate(() => {
    (globalThis as unknown as Global).ed.recargar("otro *x* aquí\n");
  });
  expect(await pedidos(page)).toBe(2);
  // La de antes (del texto de antes) llega tarde: no oculta nada del texto nuevo.
  await contestar(page, 0);
  await expect(linea(page, 0)).toHaveText("otro *x* aquí");
  await contestar(page, 1);
  await expect(linea(page, 0)).toHaveText("otro x aquí");
});

test("formato: lo oculto es atómico para el cursor de CodeMirror; lo revelado, no", async ({
  page,
}) => {
  await montar(page, true);
  await contestar(page, 0);
  await expect(linea(page, 0)).toHaveText("Uno");
  // Con el cursor fuera de la línea del encabezado, un paso a la derecha desde su principio salta
  // lo oculto ("* "), en vez de pararse dentro.
  const paso = () =>
    page.evaluate(() => {
      const g = globalThis as unknown as Global;
      const sel = g.pruebas.formato.EditorSelection;
      return g.ed.vista.moveByChar(sel.cursor(0), true).head;
    });
  expect(await paso()).toBe(2);
  // Con el cursor en la línea, el marcado se ve y el paso es de un carácter.
  await page.evaluate(() => {
    (globalThis as unknown as Global).ed.vista.dispatch({ selection: { anchor: 3 } });
  });
  await expect(linea(page, 0)).toHaveText("* Uno");
  expect(await paso()).toBe(1);
});
