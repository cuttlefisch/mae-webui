// SPDX-License-Identifier: GPL-3.0-or-later
// El menú de paletas y de énfasis (P-93 a P-96, P-99) de la lista de paridad, por su modelo de ARIA:
// un botón de menú (nombres.ts) abre un menú de menuitemradio, una paleta con énfasis abre su
// submenú con la flecha, y lo elegido es lo que tiene aria-checked. Lo que cambia en la página se lee
// en los colores calculados, nunca en un atributo de un motor.
//
//   PARIDAD_FIJACION=<fijación> PARIDAD_SITIO_DIR=<su sitio construido> …
import { expect, test, type Locator, type Page } from "@playwright/test";
import { leerColor } from "./color.ts";
import { leerFijacion, type Fijacion, type Pagina } from "./fijacion.ts";
import { nombres } from "./nombres.ts";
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
async function abrir(page: Page, archivo: string): Promise<void> {
  await page.goto(`${origen}/${pagina(archivo).id}`);
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(() => !document.querySelector('meta[http-equiv="refresh" i]'));
  await page.evaluate(() => {
    (window as unknown as { __paridad: string }).__paridad = "sigue";
  });
}
const marca = (page: Page) =>
  page.evaluate(() => (window as unknown as { __paridad?: string }).__paridad ?? null);
const boton = (page: Page) =>
  page.getByRole("button", { name: N.paletas, exact: true }).filter({ visible: true }).first();
const enfocado = (page: Page) =>
  page.evaluate(() => {
    const a = document.activeElement;
    return {
      nombre: (a?.getAttribute("aria-label") ?? a?.textContent ?? "").trim(),
      rol: a?.getAttribute("role") ?? "",
      submenu: a?.getAttribute("aria-haspopup") === "menu",
      elegido: a?.getAttribute("aria-checked") === "true",
    };
  });
const menusAbiertos = (page: Page): Locator => page.getByRole("menu").filter({ visible: true });
const fondo = async (page: Page) => (await leerColor(page, "body", "background-color")).rgb.join();

/**
 * Abre el menú por teclado, va al principio (Home: al abrirse, el foco está en la paleta elegida) y
 * baja hasta la paleta `objetivo`: su nombre, o la i-ésima de las que tienen submenú.
 */
async function irAPaletaConSubmenu(page: Page, objetivo: number | string): Promise<string> {
  await boton(page).focus();
  await page.keyboard.press("Enter");
  await expect(menusAbiertos(page), "el menú se abre").toHaveCount(1);
  await page.keyboard.press("Home");
  let vistos = 0;
  for (let k = 0; k < 60; k++) {
    const f = await enfocado(page);
    if (f.rol.startsWith("menuitem") && f.submenu) {
      vistos++;
      if (typeof objetivo === "string" ? f.nombre === objetivo : vistos === objetivo)
        return f.nombre;
    }
    await page.keyboard.press("ArrowDown");
  }
  throw new Error(`no se llega a la paleta ${String(objetivo)}`);
}
/**
 * Los submenús abiertos: un menú a la vista que no es el de las paletas (puede taparlo o, en una
 * ventana estrecha, sustituirlo). Por su aria-label, el nombre que le da la referencia.
 */
const submenus = (page: Page): Locator =>
  page.locator(`[role="menu"]:not([aria-label="${N.paletas}"])`).filter({ visible: true });

test("P-93, P-94: por teclado se elige una paleta, cambia al momento y vale en la página siguiente antes de pintar; su submenú empieza por la de omisión", async ({
  page,
}) => {
  await abrir(page, "guides/getting-started.org");
  const antes = await fondo(page);
  const nombre = await irAPaletaConSubmenu(page, 3);
  // P-94: el submenú, con la de omisión primera y elegida.
  await page.keyboard.press("ArrowRight");
  await expect(submenus(page), "P-94: el submenú se abre").toHaveCount(1);
  const primera = await enfocado(page);
  expect(primera.elegido, `P-94: el primer énfasis de ${nombre}, el de omisión, elegido`).toBe(
    true,
  );
  await page.keyboard.press("Enter");
  await expect(menusAbiertos(page), "el menú se cierra al elegir").toHaveCount(0);
  await expect
    .poll(() => fondo(page), { message: `P-93: ${nombre} cambia la página` })
    .not.toBe(antes);
  expect(await marca(page), "P-93: sin recargar").toBe("sigue");
  const elegida = await fondo(page);
  // En la página siguiente, en el primer fotograma.
  await page.addInitScript(() => {
    requestAnimationFrame(() => {
      (window as unknown as { __fondo: string }).__fondo = getComputedStyle(
        document.body,
      ).backgroundColor;
    });
  });
  await abrir(page, "index.org");
  const primero = await page.evaluate(() => (window as unknown as { __fondo: string }).__fondo);
  expect(await fondo(page), "P-93: la paleta sigue en la página siguiente").toBe(elegida);
  expect(primero, "P-93: ya en el primer fotograma").toBe(
    await page.evaluate(() => getComputedStyle(document.body).backgroundColor),
  );
});

test("P-95, P-96: un énfasis cambia solo el acento, no enlaces ni avisos; se recuerda por paleta y «de omisión» lo quita", async ({
  page,
}) => {
  // Un enlace del cuerpo (en la portada) y un aviso (la insignia de la página en borrador), cada uno
  // en su página: la paleta y el énfasis se guardan, así que valen al volver a cargar.
  const colores = async () => {
    await abrir(page, "index.org");
    await page
      .locator("article p a[href]")
      .first()
      .evaluate((a) => {
        a.setAttribute("data-paridad-enlace", "");
      });
    const enlace = (await leerColor(page, "[data-paridad-enlace]", "color")).rgb.join();
    await abrir(page, "status/draft.org");
    await page
      .locator('[role="note"]')
      .first()
      .evaluate((n) => {
        n.setAttribute("data-paridad-aviso", "");
      });
    return [
      enlace,
      (await leerColor(page, "[data-paridad-aviso]", "color")).rgb.join(),
      (await leerColor(page, "[data-paridad-aviso]", "background-color")).rgb.join(),
    ];
  };
  await abrir(page, "status/draft.org");
  // La paleta, con su énfasis de omisión.
  const nombre = await irAPaletaConSubmenu(page, 3);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  const base = await colores();
  // Otro énfasis de la misma paleta.
  expect(await irAPaletaConSubmenu(page, nombre)).toBe(nombre);
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  const otro = (await enfocado(page)).nombre;
  await page.keyboard.press("Enter");
  expect(await colores(), `P-95: con «${otro}», enlaces y avisos iguales`).toEqual(base);
  // P-96: se recuerda al volver a cargar.
  const elegidoEn = async () => {
    expect(await irAPaletaConSubmenu(page, nombre)).toBe(nombre);
    await page.keyboard.press("ArrowRight");
    const items = submenus(page).locator('[role="menuitemradio"]');
    const n = await items.count();
    for (let i = 0; i < n; i++)
      if ((await items.nth(i).getAttribute("aria-checked")) === "true")
        return (await items.nth(i).textContent())?.trim() ?? "";
    return "";
  };
  await page.reload();
  await page.waitForLoadState("networkidle");
  expect(await elegidoEn(), "P-96: tras volver a cargar").toBe(otro);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  // Otra paleta y de vuelta: el énfasis de esta, otra vez.
  await irAPaletaConSubmenu(page, 4);
  await page.keyboard.press("Enter");
  expect(await elegidoEn(), "P-96: al volver a la paleta, su énfasis").toBe(otro);
  // «De omisión» (el primero) lo quita.
  const items = submenus(page).locator('[role="menuitemradio"]');
  await items.first().focus();
  await page.keyboard.press("Enter");
  await page.reload();
  await page.waitForLoadState("networkidle");
  const quitado = await elegidoEn();
  expect(quitado, "P-96: de omisión, otra vez").not.toBe(otro);
});

test("P-99: el submenú, por teclado (→, ←, Escape) y dentro de la ventana a 1440, 390 y 320 px", async ({
  page,
}) => {
  for (const ancho of [1440, 390, 320]) {
    await page.setViewportSize({ width: ancho, height: 800 });
    await abrir(page, "guides/getting-started.org");
    const nombre = await irAPaletaConSubmenu(page, 2);
    await page.keyboard.press("ArrowRight");
    await expect(submenus(page), `P-99: → abre el submenú (${String(ancho)} px)`).toHaveCount(1);
    const caja = await submenus(page).boundingBox();
    expect(
      caja && caja.x >= 0 && caja.x + caja.width <= ancho + 0.5,
      `P-99: el submenú dentro de la ventana a ${String(ancho)} px`,
    ).toBe(true);
    const ancho_ = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(ancho_, `P-99: sin desplazamiento horizontal a ${String(ancho)} px`).toBeLessThanOrEqual(
      ancho,
    );
    await page.keyboard.press("ArrowLeft");
    await expect(submenus(page), "P-99: ← cierra el submenú").toHaveCount(0);
    expect((await enfocado(page)).nombre, "P-99: ← vuelve a su paleta").toBe(nombre);
    await page.keyboard.press("Escape");
    await expect(menusAbiertos(page), "P-99: Escape cierra el menú").toHaveCount(0);
    expect((await enfocado(page)).nombre, "P-99: y el foco vuelve al botón").toBe(N.paletas);
  }
});
