// SPDX-License-Identifier: GPL-3.0-or-later
// Los ejemplos del contrato de componentes (§3.18) de la lista de paridad: la página de cambios del
// sitio (P-160), la insignia del estado (P-161), copiar el enlace (P-162), y el enlace a novedades,
// el pie de versión y la línea de la última actualización (P-163). Lo que se espera sale de la
// fijación: :STATE:, :UPDATED:, data/version/ y whats_new de site.yaml.
//
//   PARIDAD_FIJACION=<fijación> PARIDAD_SITIO_DIR=<su sitio construido> [PARIDAD_CANDIDATO=1] …
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { leerFijacion, type Fijacion, type Pagina } from "./fijacion.ts";
import { nombres } from "./nombres.ts";
import { sitio } from "./sitio.ts";

const DIR_FIJACION = process.env["PARIDAD_FIJACION"];
const N = nombres();
let fij: Fijacion;
let version = "";
let versiones: { version: string; date: string }[] = [];
let novedades = "";
let origen = "";
let parar: () => Promise<void> = () => Promise.resolve();

test.beforeAll(async () => {
  if (!DIR_FIJACION) return;
  fij = leerFijacion(DIR_FIJACION);
  const dir = join(DIR_FIJACION, "data", "version");
  version = (JSON.parse(readFileSync(join(dir, "version.json"), "utf8")) as { version: string })
    .version;
  versiones = (
    JSON.parse(readFileSync(join(dir, "changes.json"), "utf8")) as {
      versions: { version: string; date: string }[];
    }
  ).versions;
  novedades =
    /^whats_new:\s*(\S+)/m.exec(readFileSync(join(DIR_FIJACION, "site.yaml"), "utf8"))?.[1] ?? "";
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
}
const estado = (p: Pagina) => /^\s*:STATE:\s*(\S+)/m.exec(p.texto)?.[1] ?? null;
/** El enlace del pie de versión: el que lleva la versión del sitio. */
const pieDeVersion = (page: Page) =>
  page.getByRole("link").filter({ hasText: version }).filter({ visible: true });

test("P-160: la página de cambios del sitio, desde el pie de versión, con cada versión, la más reciente primero, y su fecha", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await abrir(page, `/${pagina("index.org").id}`);
  // La navegación es del enrutador: networkidle ya se cumple antes de que cambie la página, así
  // que se espera a que cambie el h1.
  const antes = await page.getByRole("heading", { level: 1 }).textContent();
  await pieDeVersion(page).first().click();
  await page.waitForFunction((t) => document.querySelector("h1")?.textContent !== t, antes);
  const r = await page.evaluate(() => ({
    texto: document.querySelector("main, article")?.textContent ?? "",
    fechas: [...document.querySelectorAll("time[datetime]")].map((t) => t.getAttribute("datetime")),
  }));
  const orden = [...versiones].sort((a, b) => b.date.localeCompare(a.date));
  const posiciones = orden.map((v) => r.texto.indexOf(v.version));
  expect(
    posiciones.every((x) => x >= 0),
    `P-160: cada versión (${orden.map((v) => v.version).join(", ")})`,
  ).toBe(true);
  expect(
    [...posiciones].sort((a, b) => a - b),
    "P-160: la más reciente primero",
  ).toEqual(posiciones);
  for (const v of orden) expect(r.fechas, `P-160: la fecha de ${v.version}`).toContain(v.date);
});

test("P-161: la insignia del estado, tras el título y antes del texto, solo en las páginas que lo declaran", async ({
  page,
}) => {
  const con = fij.paginas.filter((p) => estado(p) !== null);
  const sin = fij.paginas.filter((p) => estado(p) === null).slice(0, 3);
  expect(con.length, "la fijación tiene una página con :STATE:").toBeGreaterThan(0);
  const zona = (p: Pagina) =>
    page
      .evaluate(() => {
        const h1 = document.querySelector("h1");
        const primero = document.querySelector("article p, main p");
        if (!h1 || !primero) return null;
        const arriba = h1.getBoundingClientRect().bottom - 1;
        const abajo = primero.getBoundingClientRect().top + 1;
        return [...document.querySelectorAll('[role="note"]')]
          .filter((e) => e.checkVisibility())
          .filter((e) => {
            const r = e.getBoundingClientRect();
            return r.top >= arriba && r.bottom <= abajo;
          }).length;
      })
      .then((n) => ({ p: p.archivo, n }));
  for (const p of con) {
    await abrir(page, `/${p.id}`);
    expect((await zona(p)).n, `P-161: la insignia en ${p.archivo}`).toBe(1);
  }
  for (const p of sin) {
    await abrir(page, `/${p.id}`);
    expect((await zona(p)).n, `P-161: ninguna en ${p.archivo}`).toBe(0);
  }
});

test("P-162: copiar el enlace de la página y de una sección da origen + /<kb>/<id>, también tras navegar, y lo anuncia", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "el portapapeles, con permiso, solo en Chromium");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const kb = fij.sitio.kb_id ?? "";
  const portada = pagina("index.org");
  await abrir(page, `/${portada.id}`);
  const copiar = () =>
    page
      .getByRole("button", { name: N.copiarPagina, exact: true })
      .filter({ visible: true })
      .first();
  const leer = () => page.evaluate(() => navigator.clipboard.readText());
  const vivas = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('[aria-live], [role="status"], [role="alert"]')]
        .map((e) => e.textContent.trim())
        .filter(Boolean),
    );
  const antes = await vivas();
  await copiar().click();
  expect(await leer(), "P-162: la página").toBe(`${origen}/${kb}/${portada.id}`);
  // Lo anuncia: una región viva dice algo que antes no decía.
  await expect
    .poll(async () => (await vivas()).filter((t) => !antes.includes(t)).length, {
      message: "P-162: lo anuncia",
    })
    .toBeGreaterThan(0);
  // Tras navegar, el de la página nueva.
  const destino = pagina("guides/getting-started.org");
  await page.locator("article").getByRole("link", { name: destino.titulo, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(destino.titulo);
  await copiar().click();
  expect(await leer(), "P-162: tras navegar").toBe(`${origen}/${kb}/${destino.id}`);
  // Una sección con ID.
  const largo = pagina("reference/long-page.org");
  const secciones = fij.nodos
    .filter((n) => n.archivo === largo.archivo && n.seccion)
    .map((n) => n.id);
  await abrir(page, `/${largo.id}`);
  // Ocultos también: aparecen al pasar por encima, o están en una sección plegada.
  const s = page.getByRole("button", { name: N.copiarSeccion, exact: true, includeHidden: true });
  const n = await s.count();
  expect(n, "P-162: secciones con su botón").toBeGreaterThan(0);
  await s.first().evaluate((b) => {
    (b as HTMLElement).click();
  });
  const copiado = await leer();
  expect(
    secciones.map((id) => `${origen}/${kb}/${id}`),
    `P-162: una sección (${copiado})`,
  ).toContain(copiado);
});

test("P-163: novedades, el pie de versión (oculto en el móvil) y la última actualización, con <time datetime>", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await abrir(page, `/${pagina("guides/getting-started.org").id}`);
  // Novedades, al nodo configurado.
  const nov = page
    .getByRole("link", { name: N.novedades, exact: true })
    .filter({ visible: true })
    .first();
  await nov.click();
  await expect(page.getByRole("heading", { level: 1 }), "P-163: novedades").toHaveText(
    fij.paginas.find((p) => p.id === novedades)?.titulo ?? "?",
  );
  // El pie de versión, abajo del panel izquierdo (debajo del explorador), y oculto en el móvil.
  const pie = await pieDeVersion(page).last().boundingBox();
  const ex = await page
    .getByRole("heading", { name: N.explorador, exact: true, includeHidden: true })
    .boundingBox();
  expect(
    pie && ex && pie.x < 720 && pie.y > ex.y,
    "P-163: el pie, en el panel izquierdo, debajo del explorador",
  ).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(pieDeVersion(page), "P-163: el pie, oculto en el móvil").toHaveCount(0);
  // La última actualización: <time datetime> con la fecha, y nada con una fecha mal formada.
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const p of fij.paginas) {
    await abrir(page, `/${p.id}`);
    const fechas = await page.evaluate(() =>
      [...document.querySelectorAll("time[datetime]")].map((t) => t.getAttribute("datetime")),
    );
    if (p.actualizada)
      expect(fechas, `P-163: ${p.archivo}, ${p.actualizada}`).toContain(p.actualizada);
    else if (/^\s*:UPDATED:/m.test(p.texto))
      expect(fechas, `P-163: ${p.archivo}, mal formada: sin línea`).toEqual([]);
  }
});
