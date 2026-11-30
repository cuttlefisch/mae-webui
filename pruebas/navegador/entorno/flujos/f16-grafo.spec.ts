// SPDX-License-Identifier: GPL-3.0-or-later
// Flujo 16 — El grafo y los retroenlaces de una página (docs/flujos.org): en la columna derecha de
// una página (en el teléfono, su cajón), arriba, «Graph» con el dibujo del paquete
// quartz-chord-graph y, debajo, «Backlinks»: las páginas que enlazan con ella. Un clic en una lleva
// a esa página, sin recargar. En el índice, la columna tiene solo el grafo, el de toda la KB. La KB
// es la del lector, tal como se siembra (desarrollo/demonio-lector.ts): la portada enlaza con «La
// otra página», así que la otra tiene un retroenlace, la portada.
import { expect, test, type Page } from "@playwright/test";
import { origenLector } from "../../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  KB_LECTOR,
  PAGINAS_LECTOR,
  vincular,
} from "../../../../desarrollo/demonio-lector.ts";
import { RIGHT_TEXT } from "../../../../src/editor/textos-derecha.ts";
import { META_TEXT } from "../../../../src/editor/textos-meta.ts";
import { probarFlujo } from "../../../flujos/flujo.ts";
import { montarEntornoServidor, type EntornoServidor } from "../entorno-servidor.ts";
import { entrarComo } from "./sesion.ts";

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });

const ORIGEN = origenLector();
/** La interfaz, en inglés (el idioma por omisión). */
const T = RIGHT_TEXT.en;
const M = META_TEXT.en;
const { portada, otra } = PAGINAS_LECTOR;
let entorno: EntornoServidor | undefined;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  entorno = await montarEntornoServidor({ origen: ORIGEN, topeSesionS: 600 });
  const d = entorno.demonio;
  if (d.editora === undefined) throw new Error("el demonio no tiene huella editora");
  await vincular(d, await cuentaLector("usuario1"), d.editora);
});
test.afterAll(async () => {
  if (entorno) await desvincular(entorno.demonio, await cuentaLector("usuario1"));
  await entorno?.cerrar();
});

const rutaDe = (id: string) => `${ORIGEN}/_/editor/${KB_LECTOR}/nodo/${encodeURIComponent(id)}`;

/** La columna derecha a la vista: en pantalla estrecha es un cajón, y se abre con su pestaña. */
async function abrirDerecha(page: Page): Promise<void> {
  const der = page.locator("#plegar-der");
  if ((await der.isVisible()) && (await der.getAttribute("aria-expanded")) === "false")
    await der.click();
  await expect(page.locator("#seccion-grafo")).toBeVisible();
}

probarFlujo<Record<string, never>>({
  id: "Flujo 16",
  titulo: "El grafo y los retroenlaces de una página",
  preparar: async ({ page, context }) => {
    await entrarComo(page, context, "usuario1", ORIGEN);
    return {};
  },
  pasos: [
    {
      nombre: "una página con un retroenlace",
      hacer: async ({ page }) => {
        await page.goto(rutaDe(otra.id));
        await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
          timeout: 30_000,
        });
        await abrirDerecha(page);
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#titulo")).toHaveValue(otra.titulo, { timeout: 30_000 });
        // Arriba de la columna, el grafo (con lo que dibuja el paquete) y, debajo, los retroenlaces.
        await expect(page.locator("#h-grafo")).toHaveText(T.graph);
        await expect(page.locator("#grafo .grafo-lienzo > *").first()).toBeAttached({
          timeout: 30_000,
        });
        await expect(page.locator("#grafo-aviso")).toHaveText("");
        // Las vistas del grafo, en inglés como en el sitio de la documentación: lo que se dibuja.
        await expect(page.locator("#grafo .chord-graph-layouts button:visible")).toHaveText([
          "Chords",
          "Rings",
          "Bubbles",
        ]);
        await expect(page.locator("#h-retroenlaces")).toHaveText(T.backlinks);
        await expect(page.locator("#retroenlaces li a")).toHaveText([portada.titulo], {
          timeout: 30_000,
        });
        await expect(page.locator("#retroenlaces-todos")).toBeHidden();
        // Debajo, el índice de la página, fuera del grupo de las propiedades (meta-pagina: «Contents»);
        // y al final, plegado, lo de los campos.
        await expect(page.locator("#h-esquema")).toHaveText(M.contents);
        await expect(page.locator("#h-propiedades-pagina")).toHaveText(T.properties);
        await expect(page.locator("#propiedades-pagina")).not.toHaveAttribute("open", "");
        const orden = await page.locator("#col-der > *").evaluateAll((els) => els.map((e) => e.id));
        expect(orden).toEqual([
          "seccion-grafo",
          "seccion-retroenlaces",
          "seccion-esquema",
          "propiedades-pagina",
        ]);
      },
    },
    {
      nombre: "un clic en el retroenlace: a esa página, sin recargar",
      hacer: async ({ page }) => {
        // Una marca en la ventana: si la página se recargara, se perdería.
        await page.evaluate(() => {
          (window as unknown as { sinRecargar?: boolean }).sinRecargar = true;
        });
        await page.locator("#retroenlaces li a", { hasText: portada.titulo }).click();
      },
      esperar: async ({ page }) => {
        await expect(page).toHaveURL(new RegExp(`/nodo/${portada.id}`), { timeout: 30_000 });
        await expect(page.locator("#titulo")).toHaveValue(portada.titulo, { timeout: 30_000 });
        expect(
          await page.evaluate(() => (window as unknown as { sinRecargar?: boolean }).sinRecargar),
          "sin recargar",
        ).toBe(true);
        // Los enlaces de la página, como en el sitio de la documentación: subrayados, con el peso del
        // texto y sin fondo.
        const enlace = page.frameLocator("#vista-previa iframe").locator("a[href]").first();
        await expect(enlace).toBeVisible({ timeout: 30_000 });
        const estilo = await enlace.evaluate((a) => {
          const c = getComputedStyle(a);
          const p = getComputedStyle(a.parentElement ?? a);
          return {
            subrayado: c.textDecorationLine.includes("underline"),
            mismoPeso: c.fontWeight === p.fontWeight,
            fondo: c.backgroundColor,
          };
        });
        expect(estilo).toEqual({ subrayado: true, mismoPeso: true, fondo: "rgba(0, 0, 0, 0)" });
        // La portada: nadie enlaza con ella.
        await abrirDerecha(page);
        await expect(page.locator("#retroenlaces li")).toHaveCount(0);
        await expect(page.locator("#retroenlaces-aviso")).toHaveText(T.noBacklinks, {
          timeout: 30_000,
        });
        await expect(page.locator("#grafo .grafo-lienzo > *").first()).toBeAttached();
      },
    },
    {
      nombre: "al índice: el grafo de toda la KB, sin página actual ni retroenlaces",
      hacer: async ({ page }) => {
        // Como quien lo hace: con el cajón derecho abierto (1024 y 390), lo de detrás está inerte;
        // primero se cierra (Escape) y, en el teléfono, se abre el de las páginas, donde está la KB.
        if ((await page.locator("#plegar-der").getAttribute("aria-expanded")) === "true")
          await page.keyboard.press("Escape");
        if (!(await page.locator("#nombre-kb").isVisible()))
          await page.locator("#plegar-izq").click();
        await page.locator("#nombre-kb").click();
      },
      esperar: async ({ page }) => {
        await expect(page).toHaveURL(new RegExp(`/_/editor/${KB_LECTOR}/?(\\?|$)`), {
          timeout: 30_000,
        });
        expect(
          await page.evaluate(() => (window as unknown as { sinRecargar?: boolean }).sinRecargar),
          "sin recargar",
        ).toBe(true);
        await abrirDerecha(page);
        await expect(page.locator("#titulo-panel")).toHaveText(T.panelTitleIndex);
        await expect(page.locator("#h-grafo")).toHaveText(T.graph);
        await expect(page.locator("#grafo .grafo-lienzo > *").first()).toBeAttached({
          timeout: 30_000,
        });
        // Ninguna página es la actual (la KB del lector no tiene «index»): todos los enlaces a la vista.
        await expect(page.locator("#grafo .has-current")).toHaveCount(0);
        const orden = await page.locator("#col-der > *").evaluateAll((els) => els.map((e) => e.id));
        expect(orden).toEqual(["seccion-grafo"]);
      },
    },
  ],
});
