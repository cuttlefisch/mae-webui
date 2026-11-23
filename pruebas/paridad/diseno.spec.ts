// SPDX-License-Identifier: GPL-3.0-or-later
// La disposición (§3.11) y lo que se puede comprobar del tema sin el menú de paletas (§3.12) de la
// lista de paridad, en el navegador. Los paneles se encuentran por sus controles (las asas, papel
// separator, y los que los ocultan) y por las regiones del explorador, del grafo y de los enlaces
// entrantes (nombres.ts); nunca por una clase de un motor.
//
//   PARIDAD_FIJACION=<fijación> PARIDAD_SITIO_DIR=<su sitio construido> npx playwright test …
import { landmark } from "./regiones.ts";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { leerColor, luminanciaDe, luminanciaDelFondo } from "./color.ts";
import { leerFijacion, type Fijacion } from "./fijacion.ts";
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

const id = (archivo: string) => {
  const p = fij.paginas.find((x) => x.archivo === archivo);
  if (!p) throw new Error(`la fijación no tiene ${archivo}`);
  return p.id;
};
async function abrir(page: Page, archivo: string): Promise<void> {
  await page.goto(`${origen}/${id(archivo)}`);
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(() => !document.querySelector('meta[http-equiv="refresh" i]'));
}
/**
 * Si se ve: visible para el navegador y con área tras recortarla con cada antepasado que recorta
 * (la referencia «oculta» un panel dejándolo en 1 px de ancho, con su contenido dentro).
 */
const visible = (l: Locator) =>
  l.evaluate((e) => {
    if (!e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    let r = e.getBoundingClientRect();
    let x0 = r.left,
      y0 = r.top,
      x1 = r.right,
      y1 = r.bottom;
    for (let a = e.parentElement; a; a = a.parentElement) {
      const c = getComputedStyle(a);
      if (c.overflowX === "visible" && c.overflowY === "visible") continue;
      r = a.getBoundingClientRect();
      x0 = Math.max(x0, r.left);
      y0 = Math.max(y0, r.top);
      x1 = Math.min(x1, r.right);
      y1 = Math.min(y1, r.bottom);
    }
    return x1 - x0 >= 2 && y1 - y0 >= 2;
  });
/**
 * La región que lleva el encabezado `nombre` (o el landmark con ese nombre): el primer antepasado que
 * no es un botón (la referencia pone el encabezado del explorador dentro de su control) y que tiene
 * enlaces, o, para el grafo (`svg`), un dibujo que no es el icono de un botón.
 */
function region(page: Page, nombre: string, svg = false): Locator {
  // local-name(): un svg está en el espacio de nombres de SVG, y la prueba de nombre de XPath no lo ve.
  const dentro = svg ? ".//*[local-name()='svg'][not(ancestor::button)]" : ".//a[@href]";
  return landmark(page, nombre, ["navigation", "region"])
    .or(
      page
        // Oculto también: en el móvil, el encabezado del explorador está en un control escondido.
        .getByRole("heading", { name: nombre, exact: true, includeHidden: true })
        .locator(`xpath=ancestor::*[not(self::button)][${dentro}][1]`),
    )
    .first();
}
// Oculta también: en tableta, el asa del panel derecho está, escondida (P-89).
const asa = (page: Page, nombre: string) =>
  page.getByRole("separator", { name: nombre, exact: true, includeHidden: true });
const valor = async (l: Locator) => Number(await l.getAttribute("aria-valuenow"));

test("P-83: a 1920 px, los paneles en los bordes y el texto en una columna centrada de 104ch como mucho", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1000 });
  await abrir(page, "guides/getting-started.org");
  const r = await page.evaluate(() => {
    const a = document.querySelector("article");
    if (!a) return null;
    const ch = document.createElement("span");
    ch.textContent = "0";
    ch.style.setProperty("position", "absolute");
    ch.style.setProperty("visibility", "hidden");
    a.appendChild(ch);
    const ancho = ch.getBoundingClientRect().width;
    ch.remove();
    const b = a.getBoundingClientRect();
    return { x: b.x, w: b.width, ch: ancho };
  });
  expect(r, "hay un artículo").not.toBeNull();
  const izq = await asa(page, N.asaIzquierda).boundingBox();
  const der = await asa(page, N.asaDerecha).boundingBox();
  const ex = await region(page, N.explorador).boundingBox();
  const gr = await region(page, N.grafo, true).boundingBox();
  if (!r || !izq || !der || !ex || !gr) throw new Error("faltan cajas");
  expect(ex.x, "P-83: el panel izquierdo, en el borde").toBeLessThanOrEqual(48);
  expect(1920 - (gr.x + gr.width), "P-83: el derecho, en el borde").toBeLessThanOrEqual(48);
  expect(
    r.w,
    `P-83: el artículo, ${String(r.w)} px, como mucho 104ch (${String(104 * r.ch)} px)`,
  ).toBeLessThanOrEqual(104 * r.ch + 1);
  const entre = (izq.x + izq.width + der.x) / 2;
  expect(Math.abs(r.x + r.w / 2 - entre), "P-83: centrado entre los paneles").toBeLessThanOrEqual(
    2,
  );
});

test("P-85: ocultar un panel vale en la página siguiente y, al volver a cargar, antes de pintar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await abrir(page, "index.org");
  const ex = region(page, N.explorador);
  expect(await visible(ex)).toBe(true);
  const ocultar = page.getByRole("button", { name: N.ocultarIzquierdo, exact: true });
  const control = await ocultar.elementHandle();
  await control.click();
  await expect.poll(() => visible(ex), { message: "P-85: oculto" }).toBe(false);
  // Fuera del árbol de accesibilidad y del tabulador, no solo de la vista: getByRole no ve lo que
  // el árbol no tiene.
  expect(
    await ex.getByRole("link").count(),
    "P-85: sus enlaces, fuera del árbol de accesibilidad",
  ).toBe(0);
  expect(await control.getAttribute("aria-expanded"), "P-85: el control dice que está oculto").toBe(
    "false",
  );
  // En la página siguiente (del enrutador).
  await page.locator("article").getByRole("link", { name: "Getting started", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Getting started");
  expect(await visible(ex), "P-85: sigue oculto tras navegar").toBe(false);
  // Al volver a cargar, oculto en el primer fotograma.
  await page.addInitScript(() => {
    requestAnimationFrame(() => {
      const h = [...document.querySelectorAll("h1,h2,h3")].find(
        (e) => e.textContent.trim() === "Explorer",
      );
      // Lo mismo que visible(): con área tras los recortes.
      let v: boolean | null = null;
      if (h) {
        let r = h.getBoundingClientRect();
        let [x0, x1] = [r.left, r.right];
        for (let a = h.parentElement; a; a = a.parentElement) {
          const c = getComputedStyle(a);
          if (c.overflowX === "visible") continue;
          r = a.getBoundingClientRect();
          x0 = Math.max(x0, r.left);
          x1 = Math.min(x1, r.right);
        }
        v = h.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && x1 - x0 >= 2;
      }
      (window as unknown as { __explorador: boolean | null }).__explorador = v;
    });
  });
  await page.reload();
  await page.waitForLoadState("networkidle");
  const primero = await page.evaluate(
    () => (window as unknown as { __explorador: boolean | null }).__explorador,
  );
  expect(primero, "P-85: en el primer fotograma, ya oculto").toBe(false);
});

test("P-86, P-87: las asas, por teclado, por clic y arrastrando, dentro del 40 % y del 30 %", async ({
  page,
}) => {
  for (const ancho of [1000, 1440, 1920]) {
    await page.setViewportSize({ width: ancho, height: 900 });
    await abrir(page, "guides/getting-started.org");
    // La flecha que agranda cada panel: el asa del derecho está en su borde izquierdo, y llevarla a la
    // derecha lo estrecha.
    for (const [nombre, tope, crece, mengua] of [
      [N.asaIzquierda, 0.4, "ArrowRight", "ArrowLeft"],
      [N.asaDerecha, 0.3, "ArrowLeft", "ArrowRight"],
    ] as const) {
      const a = asa(page, nombre);
      if (!(await visible(a))) {
        // En tableta, el panel derecho va debajo y no tiene asa (P-89).
        expect(ancho, `${nombre}: sin asa solo en tableta`).toBeLessThan(1200);
        continue;
      }
      const max = Number(await a.getAttribute("aria-valuemax"));
      const min = Number(await a.getAttribute("aria-valuemin"));
      expect(
        max,
        `P-87: ${nombre} a ${String(ancho)} px, como mucho el ${String(tope * 100)} %`,
      ).toBeLessThanOrEqual(Math.floor(ancho * tope) + 1);
      expect(min, `${nombre}: mínimo por debajo del máximo`).toBeLessThan(max);
      await a.focus();
      await page.keyboard.press("End");
      expect(await valor(a), `P-86: End, al máximo`).toBe(max);
      await page.keyboard.press(crece);
      expect(await valor(a), `P-87: más allá del máximo (${crece}), nada`).toBe(max);
      expect(await a.getAttribute("aria-valuetext"), "P-87: el asa dice su ancho").toContain(
        String(max),
      );
      await page.keyboard.press("Home");
      expect(await valor(a), `P-86: Home, al mínimo`).toBe(min);
      await page.keyboard.press(crece);
      const paso = (await valor(a)) - min;
      expect(paso, `P-86: ${crece}, un paso`).toBeGreaterThan(0);
      await page.keyboard.press(mengua);
      expect(await valor(a), `P-86: ${mengua}, el mismo paso`).toBe(min);
      // Un clic sin arrastrar, al ancho siguiente.
      await a.click();
      expect(await valor(a), "P-86: un clic cambia el ancho").not.toBe(min);
      // Arrastrar.
      const caja = await a.boundingBox();
      if (!caja) throw new Error("el asa no tiene caja");
      const antes = await valor(a);
      const x = caja.x + caja.width / 2;
      const y = caja.y + caja.height / 2;
      const hacia = nombre === N.asaIzquierda ? -40 : 40;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + hacia / 2, y, { steps: 3 });
      await page.mouse.move(x + hacia, y, { steps: 3 });
      await page.mouse.up();
      expect(await valor(a), "P-86: arrastrar cambia el ancho").not.toBe(antes);
    }
  }
});

test("P-86: cada asa, a cualquier ancho y aunque esté oculta, con aria-valuemin ≤ aria-valuenow ≤ aria-valuemax", async ({
  page,
}) => {
  const malas: string[] = [];
  for (const ancho of [390, 1000, 1440, 1920]) {
    await page.setViewportSize({ width: ancho, height: 900 });
    await abrir(page, "guides/getting-started.org");
    for (const n of [N.asaIzquierda, N.asaDerecha]) {
      const a = asa(page, n);
      if ((await a.count()) === 0) continue;
      const [min, now, max] = await a.evaluate((e) =>
        ["aria-valuemin", "aria-valuenow", "aria-valuemax"].map((k) => Number(e.getAttribute(k))),
      );
      if (!(
        min !== undefined &&
        now !== undefined &&
        max !== undefined &&
        min <= now &&
        now <= max
      ))
        malas.push(`${n} a ${String(ancho)} px: ${String(min)} ≤ ${String(now)} ≤ ${String(max)}`);
    }
  }
  exigir("P-86", malas.length === 0, malas.join("; "));
});

test("P-89: en tableta, el panel izquierdo se oculta, el derecho no tiene control y va debajo", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  await abrir(page, "guides/getting-started.org");
  const ocultarDer = page.getByRole("button", { name: N.ocultarDerecho, exact: true });
  expect(
    (await ocultarDer.count()) === 0 || !(await visible(ocultarDer)),
    "P-89: sin control del panel derecho",
  ).toBe(true);
  const art = await page.locator("article").boundingBox();
  const gr = await region(page, N.grafo, true).boundingBox();
  if (!art || !gr) throw new Error("faltan cajas");
  expect(gr.y, "P-89: el grafo, debajo del artículo").toBeGreaterThanOrEqual(
    art.y + art.height - 1,
  );
  const ex = region(page, N.explorador);
  await page.getByRole("button", { name: N.ocultarIzquierdo, exact: true }).click();
  await expect.poll(() => visible(ex), { message: "P-89: el izquierdo se oculta" }).toBe(false);
});

test("P-90: en el móvil, el explorador es un cajón a lo ancho, sin asas ni controles de panel, aunque se ocultara en el escritorio", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await abrir(page, "guides/getting-started.org");
  await page.getByRole("button", { name: N.ocultarIzquierdo, exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await abrir(page, "guides/getting-started.org");
  for (const n of [N.asaIzquierda, N.asaDerecha]) {
    const a = asa(page, n);
    expect((await a.count()) === 0 || !(await visible(a)), `P-90: sin el asa «${n}»`).toBe(true);
  }
  for (const n of [N.ocultarIzquierdo, N.ocultarDerecho]) {
    const b = page.getByRole("button", { name: n, exact: true });
    expect((await b.count()) === 0 || !(await visible(b)), `P-90: sin «${n}»`).toBe(true);
  }
  const abre = page
    .getByRole("button", { name: N.explorador, exact: true })
    .filter({ visible: true });
  await expect(abre, "P-90: un control abre el explorador").toHaveCount(1);
  await abre.click();
  const enlaces = region(page, N.explorador).getByRole("link").filter({ visible: true });
  await expect
    .poll(() => enlaces.count(), { message: "P-90: el cajón, abierto" })
    .toBeGreaterThan(0);
  const cajon = await enlaces.first().evaluate((a) => {
    let e: Element | null = a;
    let ancho = 0;
    while (e && e !== document.body) {
      ancho = Math.max(ancho, e.getBoundingClientRect().width);
      e = e.parentElement;
      if (ancho >= innerWidth * 0.9) break;
    }
    return ancho;
  });
  expect(cajon, "P-90: a lo ancho").toBeGreaterThanOrEqual(390 * 0.9);
});

test("P-97: con el almacenamiento que lanza, la página sale sin errores y el modo sigue funcionando", async ({
  page,
}) => {
  const errores: string[] = [];
  page.on("pageerror", (e) => errores.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errores.push(m.text());
  });
  await page.addInitScript(() => {
    for (const k of ["localStorage", "sessionStorage"])
      Object.defineProperty(window, k, {
        configurable: true,
        get() {
          throw new DOMException("bloqueado", "SecurityError");
        },
      });
  });
  await abrir(page, "guides/getting-started.org");
  const antes = luminanciaDe((await leerColor(page, "body", "background-color")).rgb);
  await page.getByRole("button", { name: N.modo, exact: true }).first().click();
  await page.waitForTimeout(500);
  const despues = luminanciaDe((await leerColor(page, "body", "background-color")).rgb);
  exigir(
    "P-97",
    despues !== antes,
    "con el almacenamiento que lanza, el control de modo cambia el modo",
  );
  exigir("P-97", errores.length === 0, `sin errores: ${errores.join(" | ")}`);
});

test("P-102: el texto de los enlaces, a 4,5:1 contra la página, en los dos modos", async ({
  page,
}) => {
  for (const modo of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: modo });
    await abrir(page, "index.org");
    await page
      .locator("article p a[href]")
      .first()
      .evaluate((a) => {
        a.setAttribute("data-paridad-enlace", "");
      });
    const enlace = luminanciaDe((await leerColor(page, "[data-paridad-enlace]", "color")).rgb);
    const f = (await luminanciaDelFondo(page)).y;
    const c = (Math.max(enlace, f) + 0.05) / (Math.min(enlace, f) + 0.05);
    expect(c, `P-102 (${modo}): ${c.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
  }
});
