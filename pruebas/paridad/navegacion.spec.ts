// SPDX-License-Identifier: GPL-3.0-or-later
// La navegación (§3.2), los enlaces entrantes (§3.4) y el explorador (§3.5) de la lista de paridad, en
// el navegador: se busca cada región por su papel y su nombre (nombres.ts), y el contenido de la
// fijación (fijacion.ts) dice qué tiene que haber. Una marca en `window` dice si una navegación fue
// del enrutador (sigue ahí) o una recarga (se pierde).
//
//   PARIDAD_FIJACION=<repositorio de la fijación> PARIDAD_SITIO_DIR=<su sitio construido> \
//     [PARIDAD_CANDIDATO=1] npx playwright test -c playwright.paridad.config.ts pruebas/paridad/navegacion.spec.ts
import { landmark } from "./regiones.ts";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { entrantes, leerFijacion, type Fijacion } from "./fijacion.ts";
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

const pagina = (archivo: string) => {
  const p = fij.paginas.find((x) => x.archivo === archivo);
  if (!p) throw new Error(`la fijación no tiene ${archivo}`);
  return p;
};

/** Carga /<id> (sus refrescos incluidos) y deja la marca del enrutador. */
async function abrir(page: Page, id: string, ancla = ""): Promise<void> {
  await page.goto(`${origen}/${id}${ancla}`);
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(() => !document.querySelector('meta[http-equiv="refresh" i]'));
  await page.evaluate(() => {
    (window as unknown as { __paridad: string }).__paridad = "sigue";
  });
}
const marca = (page: Page) =>
  page.evaluate(() => (window as unknown as { __paridad?: string }).__paridad ?? null);

/** El contenido de la página: main, [role=main], o el artículo. */
// El contenido de la página: su <article> si lo hay (un <main> puede llevar también los enlaces
// entrantes, como en el motor de MAE), y si no, <main>.
const contenido = (page: Page) =>
  page.locator('article, main:not(:has(article)), [role="main"]:not(:has(article))').first();

/**
 * Una región por su nombre: un landmark con ese nombre, o lo que contiene el encabezado que lo lleva.
 * null si no hay ninguna (la referencia quita los enlaces entrantes de una página que no tiene).
 */
async function region(page: Page, nombre: string): Promise<Locator | null> {
  for (const papel of ["navigation", "region", "complementary"] as const) {
    const l = landmark(page, nombre, [papel]);
    if ((await l.count()) === 1) return l;
  }
  const h = page.getByRole("heading", { name: nombre, exact: true });
  const n = await h.count();
  expect(n, `como mucho una región «${nombre}»`).toBeLessThanOrEqual(1);
  return n === 0 ? null : h.locator("xpath=ancestor::*[.//a[@href]][1]");
}
async function regionQueHay(page: Page, nombre: string): Promise<Locator> {
  const r = await region(page, nombre);
  if (!r) throw new Error(`no hay una región «${nombre}»`);
  return r;
}

const titulos = async (l: Locator | null) =>
  l ? (await l.getByRole("link").allTextContents()).map((t) => t.trim()).filter(Boolean) : [];

test("P-22, P-23, P-28: un enlace del cuerpo navega sin recargar, y Atrás también", async ({
  page,
}) => {
  const portada = pagina("index.org");
  const destino = pagina("guides/getting-started.org");
  await abrir(page, portada.id);
  const c = contenido(page);
  // P-28: los enlaces internos del cuerpo, sin target ni rel.
  const internos = await c.locator("a[href]").evaluateAll(
    (as, o) =>
      as
        .map((a) => ({
          href: (a as HTMLAnchorElement).href,
          target: a.getAttribute("target"),
          rel: a.getAttribute("rel"),
        }))
        .filter((a) => new URL(a.href).origin === o && !a.href.includes("#")),
    origen,
  );
  expect(internos.length, "P-28: hay enlaces internos en la portada").toBeGreaterThan(0);
  for (const a of internos) expect([a.target, a.rel], `P-28: ${a.href}`).toEqual([null, null]);
  // P-22
  await c.getByRole("link", { name: destino.titulo, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(destino.titulo);
  expect(await marca(page), "P-22: sin recarga").toBe("sigue");
  expect(await page.title(), "P-22: el título del documento").toContain(destino.titulo);
  expect(new URL(page.url()).pathname).not.toBe("/");
  // P-23
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(portada.titulo);
  expect(await marca(page), "P-23: Atrás, sin recarga").toBe("sigue");
  await page.goForward();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(destino.titulo);
  expect(await marca(page), "P-23: Adelante, sin recarga").toBe("sigue");
});

test("P-22a: tras navegar, el foco va al h1 o a main, se anuncia el título, y Atrás vuelve a su altura", async ({
  page,
}) => {
  // Una ventana baja, para que la página tenga por dónde bajar antes del enlace.
  await page.setViewportSize({ width: 1280, height: 160 });
  const origen_ = pagina("guides/getting-started.org");
  await abrir(page, origen_.id);
  const enlace = contenido(page).getByRole("link", { name: "a deeper guide", exact: true });
  await enlace.evaluate((e) => {
    e.scrollIntoView({ block: "end", behavior: "instant" });
  });
  const y = await page.evaluate(() => window.scrollY);
  await enlace.click();
  await page.waitForFunction(
    (t) => document.querySelector("h1")?.textContent.trim() !== t,
    origen_.titulo,
  );
  const r = await page.evaluate(() => {
    const a = document.activeElement;
    const vivas = [...document.querySelectorAll('[aria-live="polite"], [role="status"]')].map((e) =>
      e.textContent.trim(),
    );
    return {
      foco: a?.tagName.toLowerCase() ?? "",
      rol: a?.getAttribute("role") ?? "",
      vivas,
      titulo: document.title,
    };
  });
  expect(await marca(page), "P-22a: sin recarga").toBe("sigue");
  exigir(
    "P-22a",
    r.foco === "h1" || r.foco === "main" || r.rol === "main",
    `el foco, en el h1 o main (está en <${r.foco}>)`,
  );
  exigir(
    "P-22a",
    r.vivas.some((v) => v !== "" && r.titulo.includes(v)),
    `una región viva educada dice «${r.titulo}» (dicen ${JSON.stringify(r.vivas)})`,
  );
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(origen_.titulo);
  const despues = await page.evaluate(() => window.scrollY);
  expect(y, "la página bajó antes del enlace").toBeGreaterThan(0);
  exigir(
    "P-22a",
    Math.abs(despues - y) <= 2,
    `Atrás vuelve a scrollY ${String(y)} (está en ${String(despues)})`,
  );
});
test("P-25: tras tres navegaciones, un solo ejemplar de cada control", async ({ page }) => {
  await abrir(page, pagina("index.org").id);
  const empezar = pagina("guides/getting-started.org").titulo;
  for (const t of [empezar, "home page", empezar]) {
    const antes = await page.getByRole("heading", { level: 1 }).textContent();
    await contenido(page).getByRole("link", { name: t, exact: true }).first().click();
    await page.waitForFunction((a) => document.querySelector("h1")?.textContent !== a, antes);
  }
  expect(await marca(page), "P-25: las tres, sin recarga").toBe("sigue");
  await expect(page.getByRole("button", { name: N.modo, exact: true })).toHaveCount(1);
  const unaVez = (nombre: string) =>
    page
      .getByRole("heading", { name: nombre, exact: true })
      .or(landmark(page, nombre, ["navigation", "region"]));
  await expect(unaVez(N.explorador), "P-25: un explorador").toHaveCount(1);
  await expect(unaVez(N.entrantes), "P-25: unos enlaces entrantes").toHaveCount(1);
  await expect(page.locator("dialog[open]"), "P-25: ningún diálogo abierto").toHaveCount(0);
});
test("P-27: un enlace a una sección, de otra página y al cargar con el ancla, la deja a la vista", async ({
  page,
}) => {
  const portada = pagina("index.org");
  await page.setViewportSize({ width: 1280, height: 600 });
  await abrir(page, portada.id);
  await contenido(page)
    .getByRole("link", { name: "the folded target section", exact: true })
    .click();
  await page.waitForFunction(() => location.hash !== "");
  const aLaVista = () =>
    page.evaluate(() => {
      const e = document.getElementById(decodeURIComponent(location.hash.slice(1)));
      if (!e) return null;
      // Se mira su encabezado (lo que lee quien llega), o el elemento si no tiene. A la vista de
      // verdad: una sección plegada da una caja de ceros, que «estaría» arriba.
      const h = e.matches("h1,h2,h3,h4,h5,h6") ? e : (e.querySelector("h1,h2,h3,h4,h5,h6") ?? e);
      const r = h.getBoundingClientRect();
      // Entero dentro de la ventana (la lista: «heading box entirely within the viewport»).
      return h.checkVisibility() && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight;
    });
  await expect.poll(aLaVista, { message: "P-27: de otra página" }).toBe(true);
  expect(await marca(page), "P-27: sin recarga").toBe("sigue");
  const url = page.url();
  await page.goto("about:blank");
  await page.goto(url);
  await page.waitForLoadState("networkidle");
  // Al cargar con el ancla, Chromium deja hoy el encabezado 12 px por encima de la ventana
  // (preguntado a MAE): se espera a que se asiente y se juzga una vez.
  await page.waitForTimeout(1000);
  exigir(
    "P-27",
    (await aLaVista()) === true,
    "al cargar con el ancla, el encabezado de la sección a la vista",
  );
});

test("P-36, P-37, P-38: los enlaces entrantes, los de la página, también tras navegar, y sin negrita", async ({
  page,
}) => {
  // P-36 (nuevo para el contenido): los de cada página, los que dice el bundle.
  for (const p of fij.paginas) {
    await abrir(page, p.id);
    const t = (await titulos(await region(page, N.entrantes))).sort();
    exigir(
      "P-36",
      JSON.stringify(t) === JSON.stringify(entrantes(fij, p.id)),
      `${p.archivo}: ${JSON.stringify(t)}, no ${JSON.stringify(entrantes(fij, p.id))}`,
    );
  }
  // P-37: tras navegar, los mismos que al cargarla.
  const destino = pagina("guides/getting-started.org");
  await abrir(page, destino.id);
  const directos = await titulos(await region(page, N.entrantes));
  await abrir(page, pagina("index.org").id);
  await contenido(page).getByRole("link", { name: destino.titulo, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(destino.titulo);
  expect(await marca(page), "P-37: una navegación del enrutador, no una recarga").toBe("sigue");
  await expect
    .poll(async () => titulos(await region(page, N.entrantes)), { message: "P-37" })
    .toEqual(directos);
  // P-38: el peso de un enlace entrante, el del texto.
  const r = await regionQueHay(page, N.entrantes);
  const peso = await r
    .getByRole("link")
    .first()
    .evaluate((a) => getComputedStyle(a).fontWeight);
  const texto = await contenido(page)
    .locator("p")
    .first()
    .evaluate((p) => getComputedStyle(p).fontWeight);
  expect(peso, "P-38").toBe(texto);
});

test("P-39, P-40: en el explorador, solo la página actual, en negrita; las demás, normales y separadas", async ({
  page,
}) => {
  const destino = pagina("guides/getting-started.org");
  await abrir(page, pagina("index.org").id);
  await contenido(page).getByRole("link", { name: destino.titulo, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(destino.titulo);
  const ex = await regionQueHay(page, N.explorador);
  await expect
    .poll(async () => ex.locator('[aria-current="page"]').allTextContents(), {
      message: "P-39: tras navegar, solo la nueva",
    })
    .toEqual([destino.titulo]);
  const entradas = await ex.getByRole("link").evaluateAll((as) =>
    as
      .filter((a) => a.getBoundingClientRect().height > 0)
      .map((a) => {
        const r = a.getBoundingClientRect();
        return {
          actual: a.getAttribute("aria-current") === "page",
          peso: Number(getComputedStyle(a).fontWeight),
          arriba: r.top,
          abajo: r.bottom,
        };
      }),
  );
  expect(entradas.length, "P-40: hay entradas a la vista").toBeGreaterThan(1);
  for (const e of entradas)
    expect(
      e.actual ? e.peso >= 600 : e.peso < 600,
      `P-40: peso ${String(e.peso)}${e.actual ? " (la actual)" : ""}`,
    ).toBe(true);
  const filas = entradas.map((e) => [e.arriba, e.abajo] as const).sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < filas.length; i++) {
    const [arriba] = filas[i] ?? [0];
    const [, abajo] = filas[i - 1] ?? [0, 0];
    expect(
      arriba - abajo,
      `P-40: entre la entrada ${String(i)} y la anterior`,
    ).toBeGreaterThanOrEqual(6);
  }
});

test("P-43, P-44: el explorador sigue a la vista al bajar, y una página honda carga arriba", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await abrir(page, pagina("guides/advanced/deep/deeper/deepest-page.org").id);
  expect(await page.evaluate(() => window.scrollY), "P-44: arriba").toBe(0);
  // La página larga, en una ventana baja: con sus secciones plegadas, a 720 px no siempre baja.
  await page.setViewportSize({ width: 1280, height: 320 });
  await abrir(page, pagina("reference/long-page.org").id);
  // Al momento: con scroll-behavior: smooth (la referencia lo tiene), scrollBy aún no ha bajado al volver.
  await page.evaluate(() => {
    window.scrollBy({ top: 2000, behavior: "instant" });
  });
  expect(await page.evaluate(() => window.scrollY), "la página baja").toBeGreaterThan(0);
  const caja = await (await regionQueHay(page, N.explorador)).boundingBox();
  expect(caja, "P-43: el explorador tiene caja").not.toBeNull();
  const alto = page.viewportSize()?.height ?? 320;
  expect(
    (caja?.y ?? -1) >= -1 && (caja?.y ?? alto) < alto,
    `P-43: arriba en ${String(caja?.y)}`,
  ).toBe(true);
});
