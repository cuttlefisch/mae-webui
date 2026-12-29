// SPDX-License-Identifier: GPL-3.0-or-later
// Flujo 11 — La página se quita mientras está abierta (docs/flujos.org; ADR-0021): Usuario 1 tiene una página
// abierta y ha escrito en ella; otra sesión la borra (como en el flujo 14: su columna derecha,
// «Delete this page» y la confirmación). La página de Usuario 1 lo dice, con «Back to the index»; lo escrito
// sigue a la vista, de solo lectura. En la matriz, con las invariantes y la captura de cada paso.
//
// Quién la quita: el catálogo dice «otra persona», pero en el entorno solo Usuario 1 pasa las dos puertas
// (Usuario 2 no pasa la de authentik; Usuario 3, la del grupo del demonio: oidc-editor.spec.ts). La quita Usuario 1
// desde otro navegador (otro contexto: sus propias pestañas y su propio SharedWorker, su propia
// conexión con el demonio), que para la página abierta es lo mismo: la colección de la KB cambia
// desde fuera.
//
// Cada combinación quita la suya: una página sembrada por combinación (desarrollo/demonio-lector.ts,
// paginasExtra), con su id y su título.
import { expect, test, type Browser, type Page } from "@playwright/test";
import { origenLector } from "../../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  KB_LECTOR,
  vincular,
} from "../../../../desarrollo/demonio-lector.ts";
import { TODO_GUARDADO } from "../../../../src/editor/estado-conexion.ts";
import { CONTROLS_TEXT } from "../../../../src/editor/textos-controles.ts";
import { MATRIZ, probarFlujo, type Combinacion } from "../../../flujos/flujo.ts";
import { editar, TEXTOS_PAGINA } from "../../editar.ts";
import { montarEntornoServidor, type EntornoServidor } from "../entorno-servidor.ts";
import { entrarComo } from "./sesion.ts";

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });

/** Los textos de los diálogos (en inglés, el idioma por omisión). */
const T = CONTROLS_TEXT.en;
const ORIGEN = origenLector();
const INDICE = `${ORIGEN}/_/editor/${KB_LECTOR}/`;
/** Lo que dice la página de un nodo que ya no está en la KB: el del catálogo (en inglés). */
const RETIRADA = TEXTOS_PAGINA.pageRemoved;
const ESCRITO = "Escrito antes de que la quiten.";

/** La página de cada combinación: su id (un UUID, como las de la KB) y su título. */
function paginaDe(c: Combinacion): { id: string; titulo: string } {
  const n = `${String(c.ancho).padStart(4, "0")}0000000${c.modo === "claro" ? "1" : "2"}`;
  return {
    id: `5e1ec70a-0000-4000-8000-${n}`,
    titulo: `Página del flujo 11, ${String(c.ancho)} ${c.modo}`,
  };
}

let entorno: EntornoServidor | undefined;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  const paginas = Object.fromEntries(
    MATRIZ.map((c) => {
      const p = paginaDe(c);
      return [
        `f11-${String(c.ancho)}-${c.modo}.org`,
        `:PROPERTIES:\n:ID: ${p.id}\n:END:\n#+title: ${p.titulo}\n\nUna página que se va a quitar.\n`,
      ];
    }),
  );
  entorno = await montarEntornoServidor({ origen: ORIGEN, topeSesionS: 600, paginas });
  const d = entorno.demonio;
  if (d.editora === undefined) throw new Error("el demonio no tiene huella editora");
  await vincular(d, await cuentaLector("usuario1"), d.editora);
});
test.afterAll(async () => {
  if (entorno) await desvincular(entorno.demonio, await cuentaLector("usuario1"));
  await entorno?.cerrar();
});

const rutaDe = (id: string) => `${ORIGEN}/_/editor/${KB_LECTOR}/nodo/${encodeURIComponent(id)}`;

/**
 * La otra sesión: otro contexto del mismo navegador, con la sesión de Usuario 1, abre la página y la borra
 * como en el flujo 14; espera a volver al índice y se cierra.
 */
async function borrarDesdeOtraSesion(
  browser: Browser,
  pagina: { id: string; titulo: string },
): Promise<void> {
  const otro = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1920, height: 1080 },
  });
  try {
    const p = await otro.newPage();
    await entrarComo(p, otro, "usuario1", ORIGEN);
    await p.goto(rutaDe(pagina.id));
    await expect(p.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
      timeout: 30_000,
    });
    await expect(p.locator("#titulo")).toHaveValue(pagina.titulo, { timeout: 30_000 });
    const der = p.locator("#plegar-der");
    if ((await der.isVisible()) && (await der.getAttribute("aria-expanded")) === "false")
      await der.click();
    const grupo = p.locator("#propiedades-pagina");
    if ((await grupo.getAttribute("open")) === null) await grupo.locator("[slot=summary]").click();
    const seccion = p.locator("details.seccion", { has: p.locator("#borrar-pagina") });
    if ((await seccion.getAttribute("open")) === null) await seccion.locator("summary").click();
    await p.locator("#borrar-pagina").click();
    const dialogo = p.locator("#dialogo-borrar-pagina");
    await expect(p.getByRole("dialog", { name: T.deletePage.title })).toBeVisible();
    await dialogo.getByRole("button", { name: T.deletePage.confirm, exact: true }).click();
    await expect(p).toHaveURL(INDICE, { timeout: 30_000 });
  } finally {
    await otro.close();
  }
}

const lista = (page: Page) => page.locator("#nodos [data-nodo] a");

probarFlujo<{ id: string; titulo: string }>({
  id: "Flujo 11",
  titulo: "La página se quita mientras está abierta",
  preparar: async ({ page, context, combinacion }) => {
    await entrarComo(page, context, "usuario1", ORIGEN);
    return paginaDe(combinacion);
  },
  pasos: [
    {
      nombre: "Usuario 1 abre la página y escribe: se guarda",
      hacer: async ({ page, estado }) => {
        await page.goto(rutaDe(estado.id));
        await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
          timeout: 30_000,
        });
        await editar(page);
        await page.locator(".cm-content").click();
        await page.keyboard.press("ControlOrMeta+End");
        await page.keyboard.insertText(` ${ESCRITO}`);
      },
      esperar: async ({ page, estado }) => {
        await expect(page.locator("#titulo")).toHaveValue(estado.titulo);
        await expect(page.locator("#estado")).toHaveText(TODO_GUARDADO, { timeout: 30_000 });
        await expect(page.locator("#modo")).toBeEmpty();
        // La ruta, con el título; y quien edita puede crear páginas (en el teléfono, en el cajón).
        await expect(page.locator("#ruta-actual")).toHaveText(estado.titulo);
        await expect(page.locator("#nueva-pagina")).not.toHaveAttribute("hidden");
      },
    },
    {
      nombre: "otra sesión la quita: se dice, con «Back to the index»; lo escrito sigue a la vista",
      hacer: async ({ context, estado }) => {
        const browser = context.browser();
        if (browser === null) throw new Error("sin el navegador del contexto");
        await borrarDesdeOtraSesion(browser, estado);
      },
      esperar: async ({ page, estado }) => {
        const modo = page.locator("#modo");
        await expect(modo).toHaveAttribute("data-modo", "parado", { timeout: 30_000 });
        await expect(modo).toContainText(RETIRADA);
        await expect(modo).toBeVisible();
        const volver = modo.getByRole("link", { name: TEXTOS_PAGINA.backToIndex, exact: true });
        await expect(volver).toBeVisible();
        await expect(page.locator(".cm-content")).toBeVisible();
        await expect(page.locator(".cm-content")).toContainText(ESCRITO);
        await expect(page.locator("#titulo")).toHaveJSProperty("readOnly", true);
        // Con el índice ya sin la página, la ruta sigue con su último título, no con su id.
        await expect(lista(page).first()).toBeAttached({ timeout: 30_000 });
        await expect(lista(page).filter({ hasText: estado.titulo })).toHaveCount(0, {
          timeout: 30_000,
        });
        await expect(page.locator("#ruta-actual")).toHaveText(estado.titulo);
      },
    },
    {
      nombre: "escribir ya no cambia nada",
      hacer: async ({ page }) => {
        await page.locator(".cm-content").click();
        await page.keyboard.press("ControlOrMeta+End");
        await page.keyboard.insertText(" Escrito después.");
      },
      esperar: async ({ page }) => {
        await expect(page.locator(".cm-content")).toContainText(ESCRITO);
        await expect(page.locator(".cm-content")).not.toContainText("Escrito después.");
      },
    },
    {
      nombre: "«Back to the index»: el índice, ya sin la página",
      hacer: async ({ page }) => {
        await page
          .locator("#modo")
          .getByRole("link", { name: TEXTOS_PAGINA.backToIndex, exact: true })
          .click();
      },
      esperar: async ({ page, estado }) => {
        await expect(page).toHaveURL(INDICE, { timeout: 30_000 });
        // Con la lista ya pintada (si no, «ninguna» se cumpliría antes de que llegue).
        const centro = page.locator("#indice-paginas li");
        await expect(centro.first()).toBeAttached({ timeout: 30_000 });
        await expect(lista(page).first()).toBeAttached({ timeout: 30_000 });
        await expect(centro.filter({ hasText: estado.titulo })).toHaveCount(0);
        await expect(lista(page).filter({ hasText: estado.titulo })).toHaveCount(0);
      },
    },
  ],
});
