// SPDX-License-Identifier: GPL-3.0-or-later
// La batería de aceptación de la paridad (ADR-0019; la lista de paridad de MAE, §3 y §4): cada prueba
// lleva el identificador P- del requisito que comprueba y vale igual para el sitio de referencia (el
// de Quartz) y para el candidato (el motor de MAE), porque encuentra los controles por su papel y su
// nombre (nombres.ts), nunca por una clase de un motor. Primero tiene que pasar contra la referencia.
//
//   PARIDAD_SITIO_DIR=<sitio construido> npx playwright test -c playwright.paridad.config.ts
//   PARIDAD_SITIO_URL=<origen> …    (un sitio que ya se sirve)
//   PARIDAD_NOMBRES=<json> …        (los nombres de los controles de ese sitio)
//   PARIDAD_PAGINAS="/,/a/b" …      (las páginas que se recorren; por omisión, la portada)
import { expect, test, type Page } from "@playwright/test";
import { luminanciaDelFondo } from "./color.ts";
import { nombres } from "./nombres.ts";
import { sitio } from "./sitio.ts";

let origen = "";
let parar: () => Promise<void> = () => Promise.resolve();
const N = nombres();
const PAGINAS = (process.env["PARIDAD_PAGINAS"] ?? "/").split(",").filter(Boolean);

test.beforeAll(async () => {
  const s = await sitio();
  // Sin sitio no se comprueba nada: eso es un fallo de la ejecución, no una paridad (§4.5).
  if (s === null) throw new Error("falta PARIDAD_SITIO_DIR o PARIDAD_SITIO_URL");
  origen = s.origen;
  parar = s.parar;
});
test.afterAll(async () => {
  await parar();
});

/** Las peticiones a otro origen se cortan y se cuentan (§1: cada una es un fallo). */
async function soloElSitio(page: Page): Promise<string[]> {
  const fuera: string[] = [];
  await page.route("**/*", (ruta) => {
    const u = new URL(ruta.request().url());
    if (u.origin === new URL(origen).origin || u.protocol === "data:" || u.protocol === "blob:")
      return ruta.continue();
    fuera.push(u.href);
    return ruta.abort();
  });
  return fuera;
}

/** Espera a que no haya peticiones en curso y nada visible cambie durante unos fotogramas (§4.5). */
async function quieta(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle");
  await page.evaluate(
    () =>
      new Promise<void>((ok) => {
        let n = 0;
        let antes = document.body.innerHTML.length;
        const paso = () => {
          const ahora = document.body.innerHTML.length;
          n = ahora === antes ? n + 1 : 0;
          antes = ahora;
          if (n >= 5) ok();
          else requestAnimationFrame(paso);
        };
        requestAnimationFrame(paso);
      }),
  );
}

/** La luminancia del fondo; un fondo fuera de sRGB se anota (no se compara recortado sin decirlo). */
async function luminancia(page: Page): Promise<number> {
  const { y, recortado } = await luminanciaDelFondo(page);
  if (recortado === true)
    test.info().annotations.push({ type: "recortado", description: "el fondo está fuera de sRGB" });
  return y;
}

test.describe("paridad", () => {
  test("ninguna petición sale del sitio (§1)", async ({ page }) => {
    const fuera = await soloElSitio(page);
    for (const p of PAGINAS) {
      await page.goto(origen + p);
      await quieta(page);
    }
    expect(fuera).toEqual([]);
  });

  test("P-82: sin desplazamiento horizontal a 320, 390, 1000, 1200 y 1920 px", async ({ page }) => {
    await soloElSitio(page);
    for (const ancho of [320, 390, 1000, 1200, 1920]) {
      await page.setViewportSize({ width: ancho, height: 900 });
      for (const p of PAGINAS) {
        await page.goto(origen + p);
        await quieta(page);
        const r = await page.evaluate(() => ({
          scroll: document.documentElement.scrollWidth,
          ancho: innerWidth,
        }));
        expect(r.scroll, `${p} a ${String(ancho)} px`).toBeLessThanOrEqual(r.ancho);
      }
    }
  });

  test("P-91: el modo sigue al sistema, el control lo cambia y vale antes de pintar al volver", async ({
    page,
  }) => {
    await soloElSitio(page);
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(origen + (PAGINAS[0] ?? "/"));
    await quieta(page);
    const claro = await luminancia(page);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.evaluate(() => {
      localStorage.clear();
    });
    await page.reload();
    await quieta(page);
    const oscuro = await luminancia(page);
    expect(oscuro, "el modo oscuro del sistema da un fondo más oscuro").toBeLessThan(claro);
    // El control (por papel y nombre) cambia al otro modo.
    await page.getByRole("button", { name: N.modo }).first().click();
    await quieta(page);
    const cambiado = await luminancia(page);
    expect(cambiado).toBeGreaterThan(oscuro);
    // Y al volver a cargar, ya en el primer fotograma.
    await page.addInitScript(() => {
      requestAnimationFrame(() => {
        (window as unknown as { __fondo: string }).__fondo = getComputedStyle(
          document.body,
        ).backgroundColor;
      });
    });
    await page.reload();
    await quieta(page);
    const primero = await page.evaluate(() => (window as unknown as { __fondo: string }).__fondo);
    const despues = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(primero, "el modo elegido ya está antes de pintar").toBe(despues);
  });

  test("P-103: los enlaces del cuerpo, con el peso del texto, sin fondo y subrayados", async ({
    page,
  }) => {
    await soloElSitio(page);
    let vistos = 0;
    for (const p of PAGINAS) {
      await page.goto(origen + p);
      await quieta(page);
      const malos = await page.evaluate(() => {
        const out: string[] = [];
        for (const a of document.querySelectorAll("article p a[href]")) {
          const p = a.closest("p");
          if (!p) continue;
          const ca = getComputedStyle(a);
          const cp = getComputedStyle(p);
          const fondo =
            ca.backgroundColor === "rgba(0, 0, 0, 0)" || ca.backgroundColor === "transparent";
          if (
            ca.fontWeight !== cp.fontWeight ||
            !fondo ||
            !ca.textDecorationLine.includes("underline")
          )
            out.push(
              `${a.textContent}: ${ca.fontWeight}/${cp.fontWeight} ${ca.backgroundColor} ${ca.textDecorationLine}`,
            );
        }
        return { out, n: document.querySelectorAll("article p a[href]").length };
      });
      vistos += malos.n;
      expect(malos.out, p).toEqual([]);
    }
    // Sin enlaces que mirar, la prueba no ha comprobado nada (§4.5): las páginas tienen que tenerlos.
    expect(vistos, "hay enlaces en el cuerpo de las páginas recorridas").toBeGreaterThan(0);
  });
});
