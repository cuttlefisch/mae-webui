// SPDX-License-Identifier: GPL-3.0-or-later
// El grafo (§3.7) de la lista de paridad, en el navegador, lo que se ve desde fuera: el grafo es un
// grupo con su nombre (nombres.ts) y cada nota, un elemento con su nombre accesible dentro. Lo que
// depende de cómo pinte un motor (las clases de los papeles, el orden de pintado) no se mira aquí.
//
//   PARIDAD_FIJACION=<fijación> PARIDAD_SITIO_DIR=<su sitio construido> [PARIDAD_CANDIDATO=1] …
import { expect, test, type Locator, type Page } from "@playwright/test";
import { direcciones } from "./direcciones.ts";
import { leerFijacion, type Fijacion, type Pagina } from "./fijacion.ts";
import { nombres } from "./nombres.ts";
import { exigir } from "./nuevos.ts";
import { sitio } from "./sitio.ts";

const DIR_FIJACION = process.env["PARIDAD_FIJACION"];
const N = nombres();
let fij: Fijacion;
let origen = "";
let parar: () => Promise<void> = () => Promise.resolve();

test.beforeAll(async () => {
  if (!DIR_FIJACION) return;
  fij = leerFijacion(DIR_FIJACION);
  const s = await sitio();
  if (s === null) throw new Error("falta PARIDAD_SITIO_DIR o PARIDAD_SITIO_URL");
  origen = s.origen;
  parar = s.parar;
});
test.afterAll(async () => {
  await parar();
});
test.beforeEach(() => {
  test.skip(!DIR_FIJACION, "solo con PARIDAD_FIJACION");
});

const pagina = (archivo: string): Pagina => {
  const p = fij.paginas.find((x) => x.archivo === archivo);
  if (!p) throw new Error(`la fijación no tiene ${archivo}`);
  return p;
};
async function abrir(page: Page, ruta: string): Promise<void> {
  await page.goto(origen + ruta);
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(() => !document.querySelector('meta[http-equiv="refresh" i]'));
  await page.evaluate(() => {
    (window as unknown as { __paridad: string }).__paridad = "sigue";
  });
}
const marca = (page: Page) =>
  page.evaluate(() => (window as unknown as { __paridad?: string }).__paridad ?? null);

/** El grafo del panel: el primer grupo a la vista con el nombre del grafo. */
const grafo = (page: Page): Locator =>
  page.getByRole("group", { name: N.grafo, exact: true }).filter({ visible: true }).first();
/** Las notas de un grafo: lo que tiene nombre accesible dentro (enlaces u otros papeles). */
const notas = (g: Locator) => g.locator("[aria-label]");
const nombresDe = async (g: Locator) =>
  (await notas(g).evaluateAll((es) => es.map((e) => e.getAttribute("aria-label") ?? ""))).filter(
    Boolean,
  );

test("P-53, P-54: un grafo en cada página, con cada página publicada, y un control para ampliarlo", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const p of fij.paginas) {
    await abrir(page, `/${p.id}`);
    await expect(grafo(page), `P-53: el grafo en ${p.archivo}`).toBeVisible();
  }
  const n = await nombresDe(grafo(page));
  for (const p of fij.paginas) {
    expect(n, `P-54: «${p.titulo}» en el grafo`).toContain(p.titulo);
  }
  await expect(
    page.getByRole("button", { name: N.ampliarGrafo, exact: true }).filter({ visible: true }),
    "P-53: el control para ampliarlo",
  ).toHaveCount(1);
});

test("P-59, P-60: el grafo, una parada del tabulador, con flechas y Enter; cada nota con nombre y sin tooltips nativos", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await abrir(page, `/${pagina("guides/getting-started.org").id}`);
  const g = grafo(page);
  // P-60: cada nota con nombre; ningún <title> ni atributo title en las notas.
  const sinNombre = await notas(g).evaluateAll(
    (es) => es.filter((e) => !(e.getAttribute("aria-label") ?? "").trim()).length,
  );
  expect(sinNombre, "P-60: notas sin nombre").toBe(0);
  const tooltipsNotas = await g.evaluate(
    (e) => e.querySelectorAll("title, [aria-label][title]").length,
  );
  expect(tooltipsNotas, "P-60: sin <title> ni title en las notas").toBe(0);
  // Los controles del grafo, aparte: la fila los cuenta, y la referencia les pone title (preguntado).
  const tooltipsTodos = await page.evaluate((nombre) => {
    const g = [...document.querySelectorAll('[role="group"]')].find(
      (e) => e.getAttribute("aria-label") === nombre,
    );
    let c: Element | null | undefined = g;
    while (c && !c.querySelector("button")) c = c.parentElement;
    if (!c) return { titles: 0, sinNombre: 0 };
    // Los controles con nombre accesible: aria-label, o su texto.
    const sinNombre = [...c.querySelectorAll('button, [role="button"], [role="switch"]')].filter(
      (b) => !(b.getAttribute("aria-label") ?? b.textContent).trim(),
    ).length;
    return { titles: c.querySelectorAll("title, [title]").length, sinNombre };
  }, N.grafo);
  exigir(
    "P-60",
    tooltipsTodos.titles === 0,
    `${String(tooltipsTodos.titles)} title en el grafo y sus controles`,
  );
  exigir(
    "P-60",
    tooltipsTodos.sinNombre === 0,
    `${String(tooltipsTodos.sinNombre)} controles del grafo sin nombre`,
  );
  // P-59: una sola parada.
  const paradas = await g.evaluate(
    (e) =>
      [...e.querySelectorAll("a[href], [tabindex]")].filter(
        (x) => x.getAttribute("tabindex") !== "-1",
      ).length,
  );
  expect(paradas, "P-59: una parada del tabulador").toBe(1);
  const primera = g.locator('a[href]:not([tabindex="-1"]), [tabindex="0"]').first();
  await primera.focus();
  const enfocada = () =>
    page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
  const n0 = await enfocada();
  await page.keyboard.press("ArrowRight");
  const n1 = await enfocada();
  expect(n1, "P-59: una flecha mueve el foco a otra nota").not.toBe(n0);
  expect(
    await g.evaluate((e) => e.contains(document.activeElement)),
    "P-59: dentro del grafo",
  ).toBe(true);
  await page.keyboard.press("End");
  const nFin = await enfocada();
  await page.keyboard.press("Home");
  const nIni = await enfocada();
  expect(nFin, "P-59: End y Home, notas distintas").not.toBe(nIni);
  await page.keyboard.press("ArrowRight");
  const destino = await enfocada();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(destino);
  expect(await marca(page), "P-59: Enter navega sin recargar").toBe("sigue");
});

test("P-61, P-62: la vista ampliada cubre la página sin pantalla completa ni historial, y Escape y Atrás la cierran", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await abrir(page, `/${pagina("index.org").id}`);
  await page.locator("article").getByRole("link", { name: "Getting started", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Getting started");
  const previa = new URL(page.url()).pathname;
  const largo = await page.evaluate(() => history.length);
  const ampliar = page
    .getByRole("button", { name: N.ampliarGrafo, exact: true })
    .filter({ visible: true });
  /** Si 25 puntos de la ventana dan en un mismo antepasado que no es body ni html y que lleva un grafo. */
  const cubre = () =>
    page.evaluate((nombre) => {
      const hits: Element[] = [];
      for (let i = 0; i < 5; i++)
        for (let j = 0; j < 5; j++) {
          const e = document.elementFromPoint(
            ((i + 0.5) * innerWidth) / 5,
            ((j + 0.5) * innerHeight) / 5,
          );
          if (e) hits.push(e);
        }
      if (hits.length < 25) return false;
      let comun: Element | null = hits[0] ?? null;
      while (comun && !hits.every((h) => comun?.contains(h))) comun = comun.parentElement;
      if (!comun || comun === document.body || comun === document.documentElement) return false;
      // Por encima de la página, no alrededor: lo que cubre no contiene su h1.
      const h1 = document.querySelector("h1");
      if (h1 && comun.contains(h1)) return false;
      let c: Element | null = comun;
      while (
        c &&
        c.getAttribute("aria-label") !== nombre &&
        !c.querySelector(`[role="group"][aria-label="${nombre}"]`)
      )
        c = c.parentElement;
      return c !== null && c !== document.body;
    }, N.grafo);
  await ampliar.click();
  await expect.poll(cubre, { message: "P-61: la vista cubre la página" }).toBe(true);
  expect(
    await page.evaluate(() => document.fullscreenElement),
    "P-61: sin pantalla completa",
  ).toBeNull();
  expect(await page.evaluate(() => history.length), "P-61: sin entrada en el historial").toBe(
    largo,
  );
  await page.keyboard.press("Escape");
  await expect.poll(cubre, { message: "P-62: Escape la cierra" }).toBe(false);
  await ampliar.click();
  await expect.poll(cubre).toBe(true);
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(pagina("index.org").titulo);
  expect(new URL(page.url()).pathname, "P-62: Atrás, a la página anterior").not.toBe(previa);
  expect(await marca(page), "P-62: Atrás, sin recargar").toBe("sigue");
  await expect.poll(cubre, { message: "P-62: Atrás la cierra" }).toBe(false);
});

test("P-65: el interruptor de «estás aquí» cambia y se recuerda al volver a cargar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await abrir(page, `/${pagina("guides/getting-started.org").id}`);
  await page
    .getByRole("button", { name: N.ampliarGrafo, exact: true })
    .filter({ visible: true })
    .click();
  const sw = page.getByRole("switch", { name: N.aqui }).filter({ visible: true }).first();
  const antes = await sw.getAttribute("aria-checked");
  await sw.click();
  const despues = await sw.getAttribute("aria-checked");
  expect(despues, "P-65: cambia").not.toBe(antes);
  await page.reload();
  await page.waitForLoadState("networkidle");
  await page
    .getByRole("button", { name: N.ampliarGrafo, exact: true })
    .filter({ visible: true })
    .click();
  expect(
    await page
      .getByRole("switch", { name: N.aqui })
      .filter({ visible: true })
      .first()
      .getAttribute("aria-checked"),
    "P-65: se recuerda",
  ).toBe(despues);
});

test("P-67: tras una página sin panel derecho (el índice de etiquetas), el grafo de la siguiente responde", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await abrir(page, direcciones().etiquetas);
  const destino = pagina("guides/getting-started.org");
  await page
    .getByRole("link", { name: destino.titulo, exact: true })
    .filter({ visible: true })
    .first()
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(destino.titulo);
  const otra = pagina("index.org").titulo;
  await grafo(page).locator(`[aria-label="${otra}"]`).first().click();
  await expect(page.getByRole("heading", { level: 1 }), "P-67: el grafo navega").toHaveText(otra);
});
