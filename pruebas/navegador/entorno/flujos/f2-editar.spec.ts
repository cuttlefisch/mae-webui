// SPDX-License-Identifier: GPL-3.0-or-later
// Flujo 2 — Abrir una página y editarla (docs/flujos.org; ADR-0021): en la matriz, con las invariantes y la
// captura de cada paso (pruebas/flujos/flujo.ts).
import { expect, test } from "@playwright/test";
import { abrirColumnaIzq } from "../../columnas.ts";
import { origenLector } from "../../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  KB_LECTOR,
  PAGINAS_LECTOR,
  vincular,
} from "../../../../desarrollo/demonio-lector.ts";
import { TODO_GUARDADO } from "../../../../src/editor/estado-conexion.ts";
import { probarFlujo } from "../../../flujos/flujo.ts";
import { botonEditar, botonHecho, editar } from "../../editar.ts";
import { montarEntornoServidor, type EntornoServidor } from "../entorno-servidor.ts";
import { entrarComo, irAlIndice } from "./sesion.ts";

// No en serie: una combinación que falla no salta las demás (la galería las quiere todas); con un
// solo trabajador, tras un fallo el entorno se monta otra vez para las que quedan.
test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });

const ORIGEN = origenLector();
let entorno: EntornoServidor | undefined;
const elDemonio = () => {
  if (entorno === undefined) throw new Error("el entorno no arrancó");
  return entorno.demonio;
};

test.beforeAll(async () => {
  test.setTimeout(240_000);
  entorno = await montarEntornoServidor({ origen: ORIGEN, topeSesionS: 600 });
  // Usuario 1, editora de la KB (vinculada a la huella editora del demonio).
  const d = elDemonio();
  if (d.editora === undefined) throw new Error("el demonio no tiene huella editora");
  await vincular(d, await cuentaLector("usuario1"), d.editora);
});
test.afterAll(async () => {
  if (entorno) await desvincular(entorno.demonio, await cuentaLector("usuario1"));
  await entorno?.cerrar();
});

const { portada, otra } = PAGINAS_LECTOR;
/** Una palabra del título de una página y de ninguna otra de la KB: el filtro la deja sola. */
const PALABRA = otra.titulo.split(" ").find((p) => !portada.titulo.includes(p)) ?? otra.titulo;
// Las páginas del centro del índice (las filtra el buscador de la columna): a la vista en todos los
// anchos, también en el teléfono, donde la columna es un cajón.
const lista = (page: import("@playwright/test").Page) => page.locator("#indice-paginas li:visible");

probarFlujo<null>({
  id: "Flujo 2",
  titulo: "Abrir una página y editarla",
  preparar: async ({ page, context }) => {
    await entrarComo(page, context, "usuario1", ORIGEN);
    return null;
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
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await expect(lista(page).first()).toBeVisible();
      },
    },
    {
      nombre: "filtrar por una palabra del título",
      hacer: async ({ page }) => {
        // En el teléfono, el buscador está en el cajón de la columna.
        await abrirColumnaIzq(page, page.locator("#filtro"));
        await page.locator("#filtro input").fill(PALABRA);
      },
      esperar: async ({ page }) => {
        await expect(lista(page)).toHaveCount(1);
        await expect(lista(page).first()).toContainText(otra.titulo);
      },
    },
    {
      nombre: "abrir la página con el teclado: Intro en el buscador",
      hacer: async ({ page }) => {
        // Como quien no usa el ratón: en el buscador (donde acaba de escribir), Intro abre la primera
        // página que queda.
        await page.locator("#filtro input").focus();
        await page.keyboard.press("Enter");
      },
      esperar: async ({ page }) => {
        await expect(page).toHaveURL(new RegExp(`/_/editor/${KB_LECTOR}/nodo/`));
        // Se abre leyendo: la página compuesta y «Edit», sin el editor ni su barra.
        await expect(botonEditar(page)).toBeEnabled({ timeout: 30_000 });
        await expect(page.locator("#vista-previa iframe")).toBeVisible();
        await expect(page.locator(".barra")).toBeHidden();
        await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea");
      },
    },
    {
      nombre: "editar: el editor y su barra",
      hacer: async ({ page }) => {
        await editar(page);
      },
      esperar: async ({ page, combinacion }) => {
        await expect(page.locator(".cm-content")).toBeVisible({ timeout: 30_000 });
        // En el teléfono la barra no cabe: dice por qué borde sigue (y se funde por él).
        if (combinacion.ancho <= 760)
          await expect(page.locator(".barra")).toHaveAttribute("data-sigue-derecha", "true");
      },
    },
    {
      nombre: "escribir: se guarda y lo dice",
      hacer: async ({ page }) => {
        // Que la página no se recargue al volver al índice (el paso siguiente): una marca en window.
        await page.evaluate(() => {
          (window as unknown as { marcaF2: boolean }).marcaF2 = true;
        });
        await page.locator(".cm-content").click();
        await page.keyboard.press("ControlOrMeta+End");
        await page.keyboard.insertText(" Escrito en el flujo 2.");
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#estado")).toHaveText(TODO_GUARDADO, { timeout: 30_000 });
        await expect(page.locator(".cm-content")).toContainText("Escrito en el flujo 2.");
      },
    },
    {
      nombre:
        "«Done»: vuelve a leer, en el mismo sitio que «Edit», y la página compuesta trae lo escrito",
      hacer: async ({ page }) => {
        await botonHecho(page).click();
      },
      esperar: async ({ page }) => {
        await expect(page).not.toHaveURL(/[?&]modo=editar/);
        await expect(page.locator(".cm-content")).toBeHidden();
        await expect(botonEditar(page)).toBeVisible();
        await expect(botonHecho(page)).toBeHidden();
        await expect(page.frameLocator("#vista-previa iframe").locator("body")).toContainText(
          "Escrito en el flujo 2.",
          { timeout: 30_000 },
        );
      },
    },
    {
      nombre: "adelante: otra vez editando (la dirección lo dice)",
      hacer: async ({ page }) => {
        await page.goForward();
      },
      esperar: async ({ page }) => {
        await expect(page).toHaveURL(/[?&]modo=editar/);
        await expect(page.locator(".cm-content")).toBeVisible();
        await expect(botonHecho(page)).toBeVisible();
      },
    },
    {
      nombre: "atrás: leyendo",
      hacer: async ({ page }) => {
        await page.goBack();
      },
      esperar: async ({ page }) => {
        await expect(page).not.toHaveURL(/[?&]modo=editar/);
        await expect(page.locator(".cm-content")).toBeHidden();
        await expect(botonEditar(page)).toBeVisible();
      },
    },
    {
      nombre: "Escape, editando, vuelve a leer",
      hacer: async ({ page }) => {
        await editar(page);
        await page.locator(".cm-content").click();
        await page.keyboard.press("Escape");
      },
      esperar: async ({ page }) => {
        await expect(page.locator(".cm-content")).toBeHidden();
        await expect(page).not.toHaveURL(/[?&]modo=editar/);
        await expect(botonEditar(page)).toBeVisible();
      },
    },
    {
      nombre: "volver al índice sin recargar",
      hacer: async ({ page }) => {
        await irAlIndice(page);
      },
      esperar: async ({ page }) => {
        await expect(page).toHaveURL(`${ORIGEN}/_/editor/${KB_LECTOR}/`);
        expect(
          await page.evaluate(() => (window as unknown as { marcaF2?: boolean }).marcaF2),
        ).toBe(true);
      },
    },
  ],
});
