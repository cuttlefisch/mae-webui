// SPDX-License-Identifier: GPL-3.0-or-later
// Flujo 8 — Cambiar de KB (docs/flujos.org; ADR-0021): el selector de la cabecera dice la KB de la
// página y el papel de quien entró en ella; abierto, sus KB (y, hasta 1499 px, los enlaces de la KB:
// en la cabecera no caben); elegir otra lleva a su índice. Un acceso nuevo aparece solo: al volver a la
// pestaña (pasado el minuto entre dos peticiones) o a los 5 minutos. En la matriz, con las invariantes
// y la captura de cada paso.
//
// Las KB: la del lector (Usuario 1, editora) y otras tres del mismo demonio (desarrollo/demonio-lector.ts,
// kbsExtra): una en la que Usuario 1 es lectora desde el principio y dos en las que no es nada hasta que el
// paso les da el alta, con el demonio en marcha (kb member add, por su socket de operador). MAE las
// nombra por su kb_id (kb seed no pone título), así que el selector dice el kb_id y la cabecera, «This
// KB» (titulo-kb.ts): el título de la nueva se comprueba por su title, el kb_id.
//
// El tiempo: el reloj de Playwright en la página (corre solo, como el de verdad), para no esperar un
// minuto ni cinco: fastForward es «cerrar la tapa y abrirla» (cada temporizador vencido salta una vez).
import { expect, test, type Page } from "@playwright/test";
import { origenLector } from "../../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  KB_LECTOR,
  vincular,
  type DemonioLector,
} from "../../../../desarrollo/demonio-lector.ts";
import { REFRESCO_KBS_FOCO_MS, REFRESCO_KBS_MS } from "../../../../src/editor/sesion.ts";
import { HEADER_TEXT } from "../../../../src/editor/textos-cabecera.ts";
import { CONTROLS_TEXT } from "../../../../src/editor/textos-controles.ts";
import { probarFlujo } from "../../../flujos/flujo.ts";
import { montarEntornoServidor, type EntornoServidor } from "../entorno-servidor.ts";
import { entrarComo } from "./sesion.ts";

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });

/** La interfaz, en inglés (el idioma por omisión, ADR-0022). */
const H = HEADER_TEXT.en;
const ROL = CONTROLS_TEXT.en.session.roles;

const ORIGEN = origenLector();
/** La otra KB de Usuario 1 desde el principio, como lectora. */
const KB_OTRA = "lector-otra";
/** La que le llega con el demonio en marcha y se ve al volver a la pestaña. */
const KB_NUEVA = "lector-nueva";
/** La que le llega con el demonio en marcha y se ve a los 5 minutos, sin tocar nada. */
const KB_TARDE = "lector-tarde";
const PAGINA_OTRA = { id: "5e1ec70a-0000-4000-8000-0000000008a1", titulo: "Página de la otra KB" };

const unaPagina = (id: string, titulo: string) => ({
  "pagina.org": `:PROPERTIES:\n:ID: ${id}\n:END:\n#+title: ${titulo}\n\nUna página de otra KB.\n`,
});

let entorno: EntornoServidor | undefined;
const elDemonio = (): DemonioLector => {
  if (entorno === undefined) throw new Error("el entorno no arrancó");
  return entorno.demonio;
};
const laEditora = (): string => {
  const h = elDemonio().editora;
  if (h === undefined) throw new Error("el demonio no tiene huella editora");
  return h;
};

/** Da a Usuario 1 (su huella, la editora del demonio) el alta en `kb`, como lectora: el acceso nuevo. */
async function darAcceso(kb: string): Promise<void> {
  await elDemonio().cli([
    "kb",
    "member",
    "add",
    "--kb-id",
    kb,
    "--member",
    laEditora(),
    "--role",
    "viewer",
  ]);
}

/** Le quita el alta en `kb`, si la tiene (cada combinación empieza sin ella). */
async function quitarAcceso(kb: string): Promise<void> {
  const d = elDemonio();
  if ((await d.cli(["kb", "member", "list", "--kb-id", kb])).includes(laEditora()))
    await d.cli(["kb", "member", "remove", "--kb-id", kb, "--member", laEditora()]);
}

test.beforeAll(async () => {
  test.setTimeout(240_000);
  entorno = await montarEntornoServidor({
    origen: ORIGEN,
    topeSesionS: 600,
    kbs: [
      { kb: KB_OTRA, paginas: unaPagina(PAGINA_OTRA.id, PAGINA_OTRA.titulo), papel: "viewer" },
      {
        kb: KB_NUEVA,
        paginas: unaPagina("5e1ec70a-0000-4000-8000-0000000008b1", "Página de la KB nueva"),
      },
      {
        kb: KB_TARDE,
        paginas: unaPagina("5e1ec70a-0000-4000-8000-0000000008c1", "Página de la KB de después"),
      },
    ],
  });
  await vincular(entorno.demonio, await cuentaLector("usuario1"), laEditora());
});
test.afterAll(async () => {
  if (entorno) await desvincular(entorno.demonio, await cuentaLector("usuario1"));
  await entorno?.cerrar();
});

const resumen = (page: Page) => page.locator("#kb-actual");
const deLaLista = (page: Page, kb: string) => page.locator(`#mis-kbs li[data-kb="${kb}"]`);

/** Abre el selector (si está cerrado) con un clic en su resumen, como una persona. */
async function abrirSelector(page: Page): Promise<void> {
  if ((await page.locator("#selector-kb").getAttribute("open")) === null)
    await resumen(page).click();
  await expect(page.locator("#mis-kbs")).toBeVisible();
}

/** Lo cierra (si está abierto). */
async function cerrarSelector(page: Page): Promise<void> {
  if ((await page.locator("#selector-kb").getAttribute("open")) !== null)
    await resumen(page).click();
  await expect(page.locator("#mis-kbs")).toBeHidden();
}

probarFlujo<null>({
  id: "Flujo 8",
  titulo: "Cambiar de KB",
  preparar: async ({ page, context }) => {
    // Sin las altas que dio la combinación anterior (recoger ya las quita; esto, si no llegó a hacerlo).
    await quitarAcceso(KB_NUEVA);
    await quitarAcceso(KB_TARDE);
    await entrarComo(page, context, "usuario1", ORIGEN);
    // El reloj de la página, antes de abrir el editor: corre solo hasta que un paso lo adelanta.
    await context.clock.install();
    return null;
  },
  recoger: async () => {
    await quitarAcceso(KB_NUEVA);
    await quitarAcceso(KB_TARDE);
  },
  pasos: [
    {
      nombre: "el selector: la KB y su papel; abierto, las KB de Usuario 1 y los enlaces de la KB",
      hacer: async ({ page }) => {
        await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/`);
        await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
          timeout: 30_000,
        });
        await expect(page.locator("#mis-kbs")).toHaveAttribute("data-estado", "lista", {
          timeout: 30_000,
        });
        await abrirSelector(page);
      },
      esperar: async ({ page, combinacion }) => {
        await expect(resumen(page)).toHaveText(`${KB_LECTOR} · ${ROL["editor"] ?? ""}`);
        await expect(resumen(page)).toHaveAttribute("title", KB_LECTOR);
        // Sus KB (por kb_id, como las da MAE), cada una con su papel; la de esta página, marcada.
        await expect(page.locator("#mis-kbs li")).toHaveCount(2);
        await expect(deLaLista(page, KB_LECTOR).locator("a")).toHaveAttribute(
          "aria-current",
          "page",
        );
        await expect(deLaLista(page, KB_LECTOR).locator(".rol-kb")).toHaveText(ROL["editor"] ?? "");
        await expect(deLaLista(page, KB_OTRA).locator("a")).toHaveText(KB_OTRA);
        await expect(deLaLista(page, KB_OTRA).locator(".rol-kb")).toHaveText(ROL["viewer"] ?? "");
        // Hasta 1499 px la cabecera no tiene sitio para los enlaces de la KB: van al menú del
        // selector (estilos.css). El catálogo dice «en pantalla mediana» y nombra Revisión y Tu clave;
        // son también el teléfono y 1366, y está Plantas.
        if (combinacion.ancho <= 1499) {
          await expect(page.locator("#menu-revision")).toHaveText(H.review);
          await expect(page.locator("#menu-revision")).toBeVisible();
          // Plantas, no: ninguna de sus KB tiene mapa (ni la página ni uno que MAE derive; #12).
          await expect(page.locator("html")).toHaveAttribute("data-plantas", "no");
          await expect(page.locator("#menu-plantas")).toHaveText(H.floors);
          await expect(page.locator("#menu-plantas")).toBeHidden();
          await expect(page.locator("#menu-clave")).toHaveText(H.yourKey);
          await expect(page.locator("#menu-clave")).toBeVisible();
        } else {
          await expect(page.locator("#menu-kb .enlaces-menu-kb")).toBeHidden();
          await expect(page.locator("#a-revision")).toBeVisible();
          await expect(page.locator("#a-clave")).toBeVisible();
          // Plantas, no: ninguna de sus KB tiene mapa (#12).
          await expect(page.locator("html")).toHaveAttribute("data-plantas", "no");
          await expect(page.locator("#a-plantas")).toBeHidden();
        }
      },
    },
    {
      nombre: "elegir otra: su índice; el selector y la KB de la cabecera, los de la nueva",
      hacer: async ({ page }) => {
        await deLaLista(page, KB_OTRA).locator("a").click();
      },
      esperar: async ({ page }) => {
        await expect(page).toHaveURL(`${ORIGEN}/_/editor/${KB_OTRA}/`, { timeout: 30_000 });
        await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
          timeout: 30_000,
        });
        await expect(page.locator("#indice-paginas li:visible").first()).toContainText(
          PAGINA_OTRA.titulo,
          { timeout: 30_000 },
        );
        await expect(resumen(page)).toHaveText(`${KB_OTRA} · ${ROL["viewer"] ?? ""}`, {
          timeout: 30_000,
        });
        await expect(resumen(page)).toHaveAttribute("title", KB_OTRA);
        // La KB de la cabecera: sin título que diga algo (MAE la nombra por su kb_id), «This KB», con
        // el kb_id de la nueva en su title.
        await expect(page.locator("#nombre-kb")).toHaveAttribute("title", KB_OTRA);
        await expect(page.locator("#nombre-kb")).toHaveText(H.kbFallback);
        // Aún sin las KB que llegan en los pasos siguientes.
        await expect(deLaLista(page, KB_NUEVA)).toHaveCount(0);
        await expect(deLaLista(page, KB_TARDE)).toHaveCount(0);
      },
    },
    {
      nombre: "un acceso nuevo aparece solo al volver a la pestaña",
      hacer: async ({ page }) => {
        await darAcceso(KB_NUEVA);
        // Pasado el minuto entre dos peticiones (REFRESCO_KBS_FOCO_MS), la pestaña vuelve a verse. En
        // un navegador sin ventana no se cambia de pestaña: el evento, como lo daría el navegador.
        await page.clock.fastForward(REFRESCO_KBS_FOCO_MS);
        await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
        await abrirSelector(page);
      },
      esperar: async ({ page }) => {
        await expect(deLaLista(page, KB_NUEVA)).toBeVisible({ timeout: 30_000 });
        await expect(deLaLista(page, KB_NUEVA).locator(".rol-kb")).toHaveText(ROL["viewer"] ?? "");
        await expect(deLaLista(page, KB_TARDE)).toHaveCount(0);
      },
    },
    {
      nombre: "otro acceso nuevo aparece solo a los 5 minutos, sin tocar nada",
      hacer: async ({ page }) => {
        await cerrarSelector(page);
        await darAcceso(KB_TARDE);
        await page.clock.fastForward(REFRESCO_KBS_MS);
        await abrirSelector(page);
      },
      esperar: async ({ page }) => {
        await expect(deLaLista(page, KB_TARDE)).toBeVisible({ timeout: 30_000 });
        await expect(page.locator("#mis-kbs li")).toHaveCount(4);
      },
    },
  ],
});
