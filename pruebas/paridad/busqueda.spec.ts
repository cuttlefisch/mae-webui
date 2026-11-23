// SPDX-License-Identifier: GPL-3.0-or-later
// La búsqueda (§3.3) de la lista de paridad, en el navegador. Lo que se busca sale de la fijación
// (fijacion.ts, palabrasUnicas): una palabra que solo está en una página, o solo en una sección
// plegada. La lista de resultados se encuentra por su nombre (nombres.ts); un resultado es un enlace
// o una opción dentro de ella.
//
//   PARIDAD_FIJACION=<fijación> PARIDAD_SITIO_DIR=<su sitio construido> [PARIDAD_CANDIDATO=1] …
import { expect, test, type Page } from "@playwright/test";
import { leerFijacion, palabrasUnicas, type Fijacion, type Pagina } from "./fijacion.ts";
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

/** Abre la búsqueda con Ctrl+K y escribe `termino`; devuelve los textos de los resultados. */
async function buscar(page: Page, termino: string): Promise<string[]> {
  await page.keyboard.press("Control+k");
  await page.keyboard.type(termino);
  const lista = page.getByRole("listbox", { name: N.resultados, exact: true });
  const items = lista.getByRole("option").or(lista.getByRole("link"));
  await expect
    .poll(() => items.count(), { message: `resultados de «${termino}»` })
    .toBeGreaterThan(0);
  return (await items.allTextContents()).map((t) => t.trim());
}

/** El texto que se lee de una página de org: sin las líneas #+…, sin cajones y sin enlaces crudos. */
const legible = (t: string) =>
  t
    .split("\n")
    .filter((l) => !/^\s*(#\+|:[A-Z_]+:)/.test(l))
    .join("\n")
    .replace(/\[\[[^\]]*\]\[([^\]]*)\]\]/g, "$1");

test("P-30: Ctrl+K abre la búsqueda con el foco, también con el panel izquierdo oculto; y hay un control a la vista", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await abrir(page, "guides/getting-started.org");
  await expect(
    page.getByRole("button", { name: N.buscar, exact: true }).first(),
    "P-30: un control a la vista",
  ).toBeVisible();
  await page.getByRole("button", { name: N.ocultarIzquierdo, exact: true }).click();
  await page.keyboard.press("Control+k");
  const foco = await page.evaluate(() => {
    const a = document.activeElement;
    if (!a) return null;
    return {
      campo: a.matches('input, textarea, [role="searchbox"], [role="combobox"], [role="textbox"]'),
      visible: a.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
    };
  });
  expect(foco, "P-30: el foco, en el campo de búsqueda, a la vista").toEqual({
    campo: true,
    visible: true,
  });
});

test("P-31, P-32: una palabra de una sola página la da la primera, y Enter lleva a ella sin recargar", async ({
  page,
}) => {
  // Las tres primeras páginas que tienen una palabra suya (las del diario se parecen demasiado).
  const conPalabra = fij.paginas
    .map((p) => {
      const otros = fij.paginas.filter((x) => x.id !== p.id).map((x) => x.texto);
      return { p, w: palabrasUnicas(legible(p.texto), [...otros, p.titulo])[0] };
    })
    .filter((x): x is { p: Pagina; w: string } => x.w !== undefined)
    .slice(0, 3);
  expect(conPalabra.length, "hay tres páginas con una palabra suya").toBe(3);
  for (const { p, w } of conPalabra) {
    await abrir(page, "index.org");
    const r = await buscar(page, w);
    exigir(
      "P-32",
      r[0]?.startsWith(p.titulo) ?? false,
      `«${w}»: el primero, «${p.titulo}» (son ${JSON.stringify(r.slice(0, 3))})`,
    );
    // P-31: el índice tiene el texto de la página: sale entre los resultados.
    expect(
      r.some((t) => t.startsWith(p.titulo)),
      `P-31: «${w}» encuentra «${p.titulo}»`,
    ).toBe(true);
    if (r[0]?.startsWith(p.titulo)) {
      await page.keyboard.press("Enter");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(p.titulo);
      exigir("P-32", (await marca(page)) === "sigue", "Enter, sin recargar");
    }
  }
});

test("P-33 (nuevo): #etiqueta da exactamente las páginas que la llevan", async ({ page }) => {
  const t = "guides";
  const con = fij.paginas
    .filter((p) => p.etiquetas.includes(t))
    .map((p) => p.titulo)
    .sort();
  await abrir(page, "index.org");
  let r: string[] = [];
  try {
    r = await buscar(page, `#${t}`);
  } catch {
    r = [];
  }
  const dados = con.filter((x) => r.some((y) => y.startsWith(x)));
  exigir(
    "P-33",
    dados.length === con.length && r.length === con.length,
    `#${t}: ${JSON.stringify(r)}, no ${JSON.stringify(con)}`,
  );
});

test("P-34: una palabra de una sección plegada abre la sección y la deja a la vista", async ({
  page,
}) => {
  const largo = pagina("reference/long-page.org");
  const seccion = fij.nodos.find(
    (n) => n.archivo === largo.archivo && n.seccion && /folded/i.test(n.titulo),
  );
  if (!seccion) throw new Error("la fijación no tiene una sección plegada con ID en long-page.org");
  const otros = [
    ...fij.paginas.filter((x) => x.id !== largo.id).map((x) => x.texto),
    largo.texto.replace(seccion.cuerpo, ""),
  ];
  const w = palabrasUnicas(seccion.cuerpo, otros)[0];
  if (!w) throw new Error("sin una palabra que solo esté en la sección plegada");
  await page.setViewportSize({ width: 1280, height: 600 });
  await abrir(page, "index.org");
  const r = await buscar(page, w);
  expect(r[0], `«${w}»: el primero, «${largo.titulo}»`).toContain(largo.titulo);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(largo.titulo);
  // La palabra, en un texto a la vista dentro de la ventana.
  await expect
    .poll(
      () =>
        page.evaluate((palabra) => {
          const w = document.createTreeWalker(
            document.querySelector("article") ?? document.body,
            NodeFilter.SHOW_TEXT,
          );
          for (let n = w.nextNode(); n; n = w.nextNode()) {
            if (!n.textContent?.toLowerCase().includes(palabra)) continue;
            const e = n.parentElement;
            if (!e?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
            const r = e.getBoundingClientRect();
            if (r.height > 0 && r.bottom > 0 && r.top < innerHeight) return true;
          }
          return false;
        }, w),
      { message: `P-34: «${w}», a la vista` },
    )
    .toBe(true);
});
