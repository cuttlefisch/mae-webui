// SPDX-License-Identifier: GPL-3.0-or-later
// Los bloques de código (§3.13) de la lista de paridad: cada <pre> de la página de código, en orden,
// contra su bloque #+begin_src de la fijación (fijacion.ts, bloquesDe). El resaltado se mira en el
// HTML tal como llega (pedido por HTTP y analizado con DOMParser, sin ejecutar nada): un bloque
// resaltado tiene elementos dentro; uno sin resaltar, solo texto. Qué lenguas no resalta un motor lo
// dice él (PARIDAD_SIN_RESALTE, una lista separada por comas; la referencia: pyhton, la errata de la
// fijación); un bloque sin lengua nunca se resalta.
//
//   PARIDAD_FIJACION=<fijación> PARIDAD_SITIO_DIR=<su sitio construido> [PARIDAD_CANDIDATO=1] …
import { expect, test, type Page } from "@playwright/test";
import { bloquesDe, leerFijacion, type Fijacion, type Pagina } from "./fijacion.ts";
import { nombres } from "./nombres.ts";
import { exigir } from "./nuevos.ts";
import { sitio } from "./sitio.ts";

const DIR_FIJACION = process.env["PARIDAD_FIJACION"];
const SIN_RESALTE = new Set(
  (process.env["PARIDAD_SIN_RESALTE"] ?? "pyhton").split(",").filter(Boolean),
);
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
const codigo = () => pagina("reference/code.org");
const resaltada = (lengua: string) => lengua !== "" && !SIN_RESALTE.has(lengua);
async function abrir(page: Page, p: Pagina): Promise<void> {
  await page.goto(`${origen}/${p.id}`);
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(() => !document.querySelector('meta[http-equiv="refresh" i]'));
}

test("P-105, P-106, P-107, P-108: en el HTML que llega, cada bloque con su texto exacto, resaltado si su lengua lo está, sin estilos en línea", async ({
  page,
  request,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "el HTML que llega no depende del navegador");
  const bloques = bloquesDe(codigo().texto);
  // La URL de la página, siguiendo su /<id>.
  await abrir(page, codigo());
  const html = await (await request.get(page.url())).text();
  const r = await page.evaluate((h) => {
    const d = new DOMParser().parseFromString(h, "text/html");
    return [...d.querySelectorAll("pre")].map((pre) => {
      const c = pre.querySelector("code") ?? pre;
      return {
        texto: c.textContent,
        elementos: c.querySelectorAll("*").length,
        estilos: pre.querySelectorAll("[style]").length + (pre.hasAttribute("style") ? 1 : 0),
      };
    });
  }, html);
  expect(r.length, "un <pre> por bloque de la fijación").toBe(bloques.length);
  // expect.soft: un bloque mal no tapa a los demás.
  r.forEach((b, i) => {
    const f = bloques[i];
    if (!f) return;
    const quien = `bloque ${String(i + 1)} (${f.lengua || "sin lengua"})`;
    expect.soft(b.texto.replace(/\n$/, ""), `P-107: ${quien}, el texto exacto`).toBe(f.texto);
    expect.soft(b.estilos, `P-106: ${quien}, sin style`).toBe(0);
    if (resaltada(f.lengua))
      expect.soft(b.elementos, `P-105: ${quien}, resaltado al construir`).toBeGreaterThan(0);
    else expect.soft(b.elementos, `P-108: ${quien}, sin resaltar`).toBe(0);
  });
});

test("P-107: seleccionar un bloque entero da el texto del autor (tabuladores, espacios finales, líneas en blanco, marcado)", async ({
  page,
}) => {
  const bloques = bloquesDe(codigo().texto);
  await abrir(page, codigo());
  // Los que ponen a prueba la copia: con tabulador, con espacios al final, con líneas en blanco.
  const indices = bloques
    .map((b, i) => ({ b, i }))
    .filter(({ b }) => /\t| \n| $|\n\n|</.test(b.texto))
    .map(({ i }) => i);
  expect(indices.length, "la fijación tiene bloques así").toBeGreaterThan(1);
  for (const i of indices) {
    const sel = await page.evaluate((n) => {
      const pre = document.querySelectorAll("pre")[n];
      const c = pre?.querySelector("code") ?? pre;
      if (!c) return null;
      const r = document.createRange();
      r.selectNodeContents(c);
      const s = getSelection();
      s?.removeAllRanges();
      s?.addRange(r);
      return s?.toString() ?? null;
    }, i);
    expect(sel?.replace(/\n$/, ""), `P-107: bloque ${String(i + 1)}, la selección`).toBe(
      bloques[i]?.texto,
    );
  }
});

test("P-109 (nuevo): un control por bloque copia su texto exacto", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "el portapapeles, con permiso, solo en Chromium");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const bloques = bloquesDe(codigo().texto);
  await abrir(page, codigo());
  const malos: string[] = [];
  // Cada bloque de la fijación, también el de líneas en blanco seguidas.
  for (let i = 0; i < bloques.length; i++) {
    const boton = page
      .locator("pre")
      .nth(i)
      .locator("xpath=ancestor-or-self::*[.//button][1]")
      .getByRole("button", { name: N.copiarCodigo, exact: true, includeHidden: true })
      .first();
    if ((await boton.count()) === 0) {
      malos.push(`bloque ${String(i + 1)}: sin control`);
      continue;
    }
    await boton.evaluate((b) => {
      (b as HTMLElement).click();
    });
    const copiado = await page.evaluate(() => navigator.clipboard.readText());
    if (copiado.replace(/\n$/, "") !== bloques[i]?.texto)
      malos.push(`bloque ${String(i + 1)}: ${JSON.stringify(copiado.slice(0, 60))}`);
  }
  exigir("P-109", malos.length === 0, malos.join("; "));
});

test("P-110 (nuevo): a 390 px, una línea larga se desplaza dentro del bloque, nunca la página, sin cambiar lo copiado", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const bloques = bloquesDe(codigo().texto);
  const i = bloques.findIndex((b) => b.texto.split("\n").some((l) => l.length > 120));
  expect(i, "la fijación tiene un bloque con una línea larga").toBeGreaterThanOrEqual(0);
  await abrir(page, codigo());
  const r = await page.evaluate((n) => {
    const pre = document.querySelectorAll("pre")[n];
    if (!pre) return null;
    const c = pre.querySelector("code") ?? pre;
    const rg = document.createRange();
    rg.selectNodeContents(c);
    const s = getSelection();
    s?.removeAllRanges();
    s?.addRange(rg);
    return {
      // Se desplaza el bloque o algo suyo (la referencia lo hace en su <code>).
      dentro: [pre, ...pre.querySelectorAll("*")].some(
        (e) =>
          e.scrollWidth > e.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(e).overflowX),
      ),
      pagina: document.documentElement.scrollWidth <= innerWidth,
      copia: s?.toString() ?? "",
    };
  }, i);
  exigir("P-110", r?.dentro === true, "el bloque se desplaza por dentro");
  exigir("P-110", r?.pagina === true, "la página, sin desplazamiento horizontal");
  exigir("P-110", r?.copia.replace(/\n$/, "") === bloques[i]?.texto, "lo copiado, igual");
});
