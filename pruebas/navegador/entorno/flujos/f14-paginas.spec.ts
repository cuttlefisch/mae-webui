// SPDX-License-Identifier: GPL-3.0-or-later
// Flujo 14 — Crear, renombrar y borrar una página (docs/flujos.org; ADR-0021; ADR-036 enmienda 2 de
// MAE): desde el índice, «Nueva página» con su título; se va a ella; se escribe; se renombra (la lista
// sigue al título); y se borra, con su confirmación, de vuelta al índice. En la matriz, con las
// invariantes y la captura de cada paso. Una KB que no firma (la que firma, el flujo 3).
import { expect, test } from "@playwright/test";
import { abrirColumnaIzq } from "../../columnas.ts";
import { origenLector } from "../../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  KB_LECTOR,
  vincular,
} from "../../../../desarrollo/demonio-lector.ts";
import { TODO_GUARDADO } from "../../../../src/editor/estado-conexion.ts";
import { CONTROLS_TEXT } from "../../../../src/editor/textos-controles.ts";
import { probarFlujo } from "../../../flujos/flujo.ts";
import { editar } from "../../editar.ts";
import { montarEntornoServidor, type EntornoServidor } from "../entorno-servidor.ts";
import { entrarComo } from "./sesion.ts";

/** Los textos de los diálogos (en inglés, el idioma por omisión). */
const T = CONTROLS_TEXT.en;

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });

const ORIGEN = origenLector();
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

interface Estado {
  titulo: string;
}
const lista = (page: import("@playwright/test").Page) => page.locator("#nodos [data-nodo] a");

probarFlujo<Estado>({
  id: "Flujo 14",
  titulo: "Crear, renombrar y borrar una página",
  // Tras borrar, de vuelta en el índice, la página a veces deja de pintar (#10): aparte hasta saber por qué.
  cuarentena: "#10",
  preparar: async ({ page, context, combinacion }) => {
    await entrarComo(page, context, "usuario1", ORIGEN);
    return {
      titulo: `Página del flujo 14, ${test.info().project.name} ${String(combinacion.ancho)} ${combinacion.modo}`,
    };
  },
  pasos: [
    {
      nombre: "el índice de la KB",
      hacer: async ({ page }) => {
        await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/`);
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
          timeout: 30_000,
        });
      },
    },
    {
      nombre: "«Nueva página»: sin título, se dice",
      hacer: async ({ page }) => {
        await abrirColumnaIzq(page, page.locator("#nueva-pagina"));
        await page.locator("#nueva-pagina").click();
        await page.getByRole("button", { name: T.newPage.create, exact: true }).click();
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#error-nueva-pagina")).toHaveText(T.newPage.emptyTitle);
        await expect(page.locator("#titulo-nueva-pagina")).toBeFocused();
      },
    },
    {
      nombre: "con su título: se crea y se va a ella",
      hacer: async ({ page, estado }) => {
        await page.locator("#titulo-nueva-pagina").fill(estado.titulo);
        await page.getByRole("button", { name: T.newPage.create, exact: true }).click();
      },
      esperar: async ({ page, estado }) => {
        await expect(page).toHaveURL(new RegExp(`/_/editor/${KB_LECTOR}/nodo/[0-9a-f-]{36}`), {
          timeout: 30_000,
        });
        await expect(page.locator("#titulo")).toHaveValue(estado.titulo, { timeout: 30_000 });
        await expect(lista(page).filter({ hasText: estado.titulo })).toHaveCount(1, {
          timeout: 30_000,
        });
        // La KB del lector está sembrada de ficheros org (kb seed: org-literal-v1), y la página nace
        // completa (props.ID, org_header, schema_v), aceptada por el demonio de verdad: el editor la
        // trata como de org-literal-v1 y no le pone TODO ni prioridad (fichas.ts). Sin org_header,
        // como las de antes, el selector del TODO se ve. La propiedad, no la visibilidad: en pantalla
        // estrecha el panel está plegado.
        await expect(page.locator("#todo")).toHaveJSProperty("hidden", true, { timeout: 30_000 });
      },
    },
    {
      nombre: "escribir en ella: se guarda",
      hacer: async ({ page }) => {
        // Se abre leyendo: a editar (y la dirección lo dice, ?modo=editar, para renombrarla después).
        await editar(page);
        await page.locator(".cm-content").click();
        await page.keyboard.insertText("Escrito en una página nueva.");
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#estado")).toHaveText(TODO_GUARDADO, { timeout: 30_000 });
      },
    },
    {
      nombre: "renombrarla: el índice sigue al título",
      hacer: async ({ page, estado }) => {
        await page.locator("#titulo").fill(`${estado.titulo} (renombrada)`);
      },
      esperar: async ({ page, estado }) => {
        await expect(lista(page).filter({ hasText: `${estado.titulo} (renombrada)` })).toHaveCount(
          1,
          {
            timeout: 30_000,
          },
        );
      },
    },
    {
      nombre: "borrarla, con su confirmación: al índice, y ya no está",
      hacer: async ({ page, estado }) => {
        // Como lo haría una persona: el panel derecho (en pantalla estrecha, su cajón), su sección
        // «Página», el botón, y el diálogo que dice qué página sale.
        const der = page.locator("#plegar-der");
        if ((await der.isVisible()) && (await der.getAttribute("aria-expanded")) === "false")
          await der.click();
        // Los campos de la página, en su grupo plegado (vista-derecha.ts): se abre si está cerrado, y se
        // espera a que acabe de abrirse (wa-after-show) antes de pulsar dentro: mientras se abre, la
        // columna se mueve con él, y un clic dentro puede caer en su cabecera y plegarlo (dos fallos en
        // ~352 vueltas de este paso, 8/12: el botón «no estable» y luego «no visible»).
        const grupo = page.locator("#propiedades-pagina");
        // Una marca en el elemento (una propiedad, no un atributo): si al fallar ya no la tiene, la
        // columna se volvió a montar debajo del paso.
        await grupo.evaluate((g: HTMLElement & { flujo14?: { abierto: boolean } }) => {
          const marca = { abierto: false };
          g.flujo14 = marca;
          g.addEventListener("wa-after-show", () => (marca.abierto = true), { once: true });
        });
        if ((await grupo.getAttribute("open")) === null) {
          await grupo.locator("[slot=summary]").click();
          await expect
            .poll(() =>
              grupo.evaluate(
                (g: HTMLElement & { flujo14?: { abierto: boolean } }) => g.flujo14?.abierto,
              ),
            )
            .toBe(true);
        }
        const seccion = page.locator("details.seccion", { has: page.locator("#borrar-pagina") });
        if ((await seccion.getAttribute("open")) === null) await seccion.locator("summary").click();
        await expect(seccion).toHaveAttribute("open", "");
        try {
          await page.locator("#borrar-pagina").click();
        } catch (e) {
          // Qué se plegó, y si es el mismo grupo: para la causa, si vuelve a pasar.
          const visto = await page.evaluate(() => {
            const g = document.getElementById("propiedades-pagina");
            return {
              mismoGrupo: g !== null && "flujo14" in g,
              grupoAbierto: g?.hasAttribute("open"),
              seccionAbierta: document.getElementById("borrar-pagina")?.closest("details")?.open,
            };
          });
          throw new Error(
            `${e instanceof Error ? e.message : String(e)}\n${JSON.stringify(visto)}`,
            { cause: e },
          );
        }
        const dialogo = page.locator("#dialogo-borrar-pagina");
        // wa-dialog: lo que se ve es su ventana (role=dialog, con su título), no el elemento, que no
        // ocupa sitio en la página.
        await expect(page.getByRole("dialog", { name: T.deletePage.title })).toBeVisible();
        await expect(dialogo).toContainText(estado.titulo);
        await dialogo.getByRole("button", { name: T.deletePage.confirm, exact: true }).click();
      },
      esperar: async ({ page, estado }) => {
        await expect(page).toHaveURL(`${ORIGEN}/_/editor/${KB_LECTOR}/`, { timeout: 30_000 });
        await expect(lista(page).filter({ hasText: estado.titulo })).toHaveCount(0, {
          timeout: 30_000,
        });
      },
    },
  ],
});
