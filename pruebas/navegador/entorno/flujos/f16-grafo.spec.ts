// SPDX-License-Identifier: GPL-3.0-or-later
// Flujo 16 — El grafo y los retroenlaces de una página (docs/flujos.org): en la columna derecha de
// una página (en el teléfono, su cajón), arriba, «Graph» con el dibujo del paquete
// quartz-chord-graph y, debajo, «Backlinks»: las páginas que enlazan con ella. Un clic en una lleva
// a esa página, sin recargar. En el índice, la columna tiene solo el grafo, el de toda la KB. La KB
// es la del lector, tal como se siembra (desarrollo/demonio-lector.ts): la portada enlaza con «La
// otra página», así que la otra tiene un retroenlace, la portada.
import { expect, test, type Page } from "@playwright/test";
import { abrirColumnaIzq } from "../../columnas.ts";
import { origenLector } from "../../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  KB_LECTOR,
  PAGINAS_LECTOR,
  vincular,
} from "../../../../desarrollo/demonio-lector.ts";
import { RIGHT_TEXT } from "../../../../src/editor/textos-derecha.ts";
import { LEFT_TEXT } from "../../../../src/editor/textos-izquierda.ts";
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

/**
 * Una KB cuyas páginas dicen dónde están (:PART_OF:, ADR-0008): la portada, «Procedimientos» (un índice
 * bajo ella), «Accesos» (un índice bajo Procedimientos), una página en Accesos y una suelta. El árbol
 * del explorador y las migas salen de las aristas part_of que da MAE (kb/query.graph, "reading": "all").
 */
const KB_CARPETAS = "carpetas";
const pagina = (id: string, titulo: string, extra = "") =>
  `:PROPERTIES:\n:ID: ${id}\n${extra}:END:\n#+title: ${titulo}\n\nTexto.\n`;
const PAGINAS_CARPETAS: Record<string, string> = {
  // La portada nombra su página de novedades: la cabecera la enlaza con su título.
  "index.org": pagina("index", "Inicio", ":NEWS_PAGE: suelta\n"),
  "proc.org": pagina("proc", "Procedimientos", ":KIND: index\n:PART_OF: [[id:index][Inicio]]\n"),
  "proc-acc.org": pagina(
    "proc-acc",
    "Accesos",
    ":KIND: index\n:PART_OF: [[id:proc][Procedimientos]]\n",
  ),
  "alta.org": pagina("alta", "Dar de alta una cuenta", ":PART_OF: [[id:proc-acc][Accesos]]\n"),
  "suelta.org": pagina("suelta", "Una página suelta"),
};

test.beforeAll(async () => {
  test.setTimeout(240_000);
  entorno = await montarEntornoServidor({
    origen: ORIGEN,
    topeSesionS: 600,
    kbs: [{ kb: KB_CARPETAS, paginas: PAGINAS_CARPETAS, papel: "editor" }],
  });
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
        // Dibujado, su región ya no está ocupada: lo de debajo ya no se mueve (grupos-plegados.ts lo espera).
        await expect(page.locator("#grafo")).toHaveAttribute("aria-busy", "false");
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
        await abrirColumnaIzq(page, page.locator("#nombre-kb"));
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

test("las carpetas de :PART_OF: (ADR-0008): el árbol del explorador y las migas de una página", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  await entrarComo(page, context, "usuario1", ORIGEN);
  await page.goto(`${ORIGEN}/_/editor/${KB_CARPETAS}/nodo/alta`);
  await expect(page.locator("#titulo")).toHaveValue("Dar de alta una cuenta", { timeout: 30_000 });
  // «Novedades»: la portada nombra su página (:NEWS_PAGE:), y el enlace dice el título de ella.
  const novedades = page.locator("#a-novedades");
  await expect(novedades).toHaveText("Una página suelta", { timeout: 30_000 });
  await expect(novedades).toHaveAttribute("href", /\/nodo\/suelta(\?|$)/);
  const arbol = page.locator("#nodos");
  // Arriba, la carpeta de la portada (no la portada con todo dentro) y las páginas sueltas.
  const proc = arbol.locator(':scope > wa-tree-item[data-carpeta="proc"]');
  await expect(proc).toBeAttached({ timeout: 30_000 });
  await expect(arbol.locator(":scope > wa-tree-item[data-nodo]")).toHaveText([
    "Inicio",
    "Una página suelta",
  ]);
  // La página de la vista, dentro de sus carpetas, ya abiertas, y marcada.
  const acc = proc.locator(':scope > wa-tree-item[data-carpeta="proc-acc"]');
  await expect(proc).toHaveAttribute("expanded", "");
  await expect(acc).toHaveAttribute("expanded", "");
  await expect(acc.locator(':scope > wa-tree-item[data-nodo="alta"] a')).toHaveAttribute(
    "aria-current",
    "page",
  );
  // Las migas: la portada y las carpetas, de arriba abajo.
  await expect(page.locator("#migas a")).toHaveText(["Inicio", "Procedimientos", "Accesos"]);
  // El separador no entra en el nombre de los enlaces (lo que oye quien usa un lector de pantalla).
  const migas = page.getByRole("navigation", { name: LEFT_TEXT.en.trailLabel }).getByRole("link");
  await expect(migas.nth(1)).toHaveAccessibleName("Procedimientos");
  await expect(migas.nth(2)).toHaveAccessibleName("Accesos");
  await expect(page.locator("#migas")).toHaveAttribute("aria-label", LEFT_TEXT.en.trailLabel);
  // Una miga lleva a la página índice de su carpeta.
  await page.locator("#migas a", { hasText: "Procedimientos" }).click();
  await expect(page).toHaveURL(/\/nodo\/proc$/, { timeout: 30_000 });
  await expect(page.locator("#titulo")).toHaveValue("Procedimientos", { timeout: 30_000 });
  await expect(page.locator("#migas a")).toHaveText(["Inicio"]);
  // Sin el tope de MAE, nada que decir debajo del árbol.
  await expect(page.locator("#aviso")).toHaveText("");
});
