// SPDX-License-Identifier: GPL-3.0-or-later
// Flujo 17 — Leer un documento desde su enlace /kb/ en una KB con revisión (docs/flujos.org; ADR-0023):
// quien solo lee abre el enlace /kb/<kb>/<id> que le mandaron y llega a la app, a la versión en vigor
// de ese documento; el de la portada, al índice de los documentos en vigor. Contra el demonio de
// verdad con la revisión encendida en la KB (la CLI del operador, `kb review set-policy`): su sitio ya
// no sirve la KB (ADR-119 D8 de MAE) y my_kbs la dice con review_enabled. En la KB no hay nada
// aprobado: sin revisión en vigor se dice, y el texto de trabajo no se ve. (Una revisión en vigor y su
// banda, con los ejemplos de MAE: pruebas/navegador/publicada.spec.ts.)
import { expect, test } from "@playwright/test";
import { origenLector } from "../../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  KB_LECTOR,
  PAGINAS_LECTOR,
  vincular,
} from "../../../../desarrollo/demonio-lector.ts";
import { PUBLISHED_TEXT } from "../../../../src/editor/textos-publicada.ts";
import { LEFT_TEXT } from "../../../../src/editor/textos-izquierda.ts";
import { probarFlujo } from "../../../flujos/flujo.ts";
import { montarEntornoServidor, type EntornoServidor } from "../entorno-servidor.ts";
import { entrarComo } from "./sesion.ts";

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });

/** En inglés, el idioma por omisión de la interfaz. */
const T = PUBLISHED_TEXT.en;
const ORIGEN = origenLector();
const PAGINA = PAGINAS_LECTOR.otra;
/** Una frase del texto de trabajo de PAGINA (sin aprobar): no se ve. */
const DE_TRABAJO = "Una página a la que se llega desde la portada.";
let entorno: EntornoServidor | undefined;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  entorno = await montarEntornoServidor({ origen: ORIGEN, topeSesionS: 600 });
  // Usuario 1, lectora de la KB (la huella lectora del demonio), y la revisión encendida en la KB.
  await vincular(entorno.demonio, await cuentaLector("usuario1"), entorno.demonio.lectora);
  await entorno.demonio.cli([
    "kb",
    "review",
    "set-policy",
    "--kb-id",
    KB_LECTOR,
    "--json",
    JSON.stringify({ review_enabled: true }),
  ]);
});
test.afterAll(async () => {
  if (entorno) await desvincular(entorno.demonio, await cuentaLector("usuario1"));
  await entorno?.cerrar();
});

probarFlujo<Record<string, never>>({
  id: "Flujo 17",
  titulo: "Leer un documento desde su enlace /kb/ en una KB con revisión",
  preparar: async ({ page, context }) => {
    await entrarComo(page, context, "usuario1", ORIGEN);
    return {};
  },
  pasos: [
    {
      nombre: "el enlace /kb/ de un documento: la app, en su versión en vigor (aquí, ninguna)",
      hacer: async ({ page }) => {
        await page.goto(`${ORIGEN}/kb/${KB_LECTOR}/${PAGINA.id}`);
      },
      esperar: async ({ page }) => {
        await expect(page).toHaveURL(`${ORIGEN}/_/editor/${KB_LECTOR}/nodo/${PAGINA.id}`);
        await expect(page.locator("#publicada-sin-vigor h1")).toHaveText(T.page.noneHeading, {
          timeout: 30_000,
        });
        await expect(page.locator("#publicada-sin-vigor")).toContainText(T.page.noneText);
        await expect(page.locator(".banda-publicada")).toHaveCount(0);
        await expect(page.locator(".cm-content")).toHaveCount(0);
        await expect(page.locator("body")).not.toContainText(DE_TRABAJO);
      },
    },
    {
      nombre: "el enlace /kb/ de la portada: el índice de los documentos en vigor",
      hacer: async ({ page }) => {
        await page.goto(`${ORIGEN}/kb/${KB_LECTOR}/`);
      },
      esperar: async ({ page }) => {
        await expect(page).toHaveURL(`${ORIGEN}/_/editor/${KB_LECTOR}/`);
        await expect(page.locator("#publicada-indice h1")).toHaveText(T.index.heading, {
          timeout: 30_000,
        });
        await expect(page.locator("#publicada-aviso")).toHaveText(T.index.none);
        await expect(page.locator(".publicada-lista li")).toHaveCount(0);
        await expect(page.locator("body")).not.toContainText(DE_TRABAJO);
        // El explorador de quien solo lee sale de la misma lista publicada (ADR-0008): sin nada en
        // vigor, vacío y dicho; nunca las páginas de trabajo.
        await expect(page.locator("#aviso")).toHaveText(LEFT_TEXT.en.noPages, { timeout: 30_000 });
        await expect(page.locator("#nodos wa-tree-item")).toHaveCount(0);
        await expect(page.locator("#nodos")).not.toContainText(PAGINA.titulo);
      },
    },
  ],
});
