// SPDX-License-Identifier: GPL-3.0-or-later
// Flujo 10 — De solo lectura (docs/flujos.org; ADR-0021): quien solo puede leer la KB abre una página y
// la página se lo dice; ni la barra ni el texto cambian nada. En la matriz, con las invariantes y la
// captura de cada paso.
//
// Quién: el catálogo dice Usuario 3, pero en el entorno Usuario 3 está fuera del grupo del demonio (la puerta
// del demonio la para: oidc-editor.spec.ts, group_required) y Usuario 2 no pasa la de authentik. La
// lectora es Usuario 1, vinculada a la huella lectora de la KB (desarrollo/demonio-lector.ts: viewer): lo que
// se prueba es el papel, no la persona.
//
// «Sin la clave en la cabecera»: la KB firma (firmar: en una que no firma, la clave no sale para nadie
// y comprobarlo no probaría nada del papel), y a quien solo lee no le sale (clave-barra.ts,
// keyControlShown); a quien edita, sí (el flujo 3). Tampoco «New page» (newPageShown): lo uno y
// lo otro, con el papel ya sabido (kb/query.my_kbs, en #mis-kbs) y la clave ya pintada (data-estado),
// para que «oculto» no se cumpla solo por no haber llegado aún.
import { expect, test, type Page } from "@playwright/test";
import { origenLector } from "../../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  KB_LECTOR,
  PAGINAS_LECTOR,
  vincular,
} from "../../../../desarrollo/demonio-lector.ts";
import { probarFlujo } from "../../../flujos/flujo.ts";
import { botonEditar, editar, TEXTOS_PAGINA } from "../../editar.ts";
import { montarEntornoServidor, type EntornoServidor } from "../entorno-servidor.ts";
import { entrarComo } from "./sesion.ts";

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });

const ORIGEN = origenLector();
let entorno: EntornoServidor | undefined;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  entorno = await montarEntornoServidor({ origen: ORIGEN, topeSesionS: 600, firmar: [KB_LECTOR] });
  // Usuario 1, lectora de la KB (la huella lectora del demonio).
  await vincular(entorno.demonio, await cuentaLector("usuario1"), entorno.demonio.lectora);
});
test.afterAll(async () => {
  if (entorno) await desvincular(entorno.demonio, await cuentaLector("usuario1"));
  await entorno?.cerrar();
});

const PAGINA = PAGINAS_LECTOR.otra;
/** Lo que dice la página de quien solo lee: el del catálogo (en inglés, el idioma por omisión). */
const SOLO_LECTURA = TEXTOS_PAGINA.readOnly;
/** Lo que se lee de la página por el lector (lo que tiene el demonio). */
const enElLector = async (page: Page) => {
  const r = await page.context().request.get(`${ORIGEN}/kb/${KB_LECTOR}/${PAGINA.id}`);
  return r.ok() ? await r.text() : "";
};

interface Estado {
  texto: string;
}

probarFlujo<Estado>({
  id: "Flujo 10",
  titulo: "De solo lectura",
  preparar: async ({ page, context, combinacion }) => {
    await entrarComo(page, context, "usuario1", ORIGEN);
    return {
      texto: ` Flujo 10 ${test.info().project.name} ${String(combinacion.ancho)} ${combinacion.modo}.`,
    };
  },
  pasos: [
    {
      nombre: "abrir una página: «solo lectura», dicho en la página",
      hacer: async ({ page }) => {
        await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/nodo/${PAGINA.id}`);
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
          timeout: 30_000,
        });
        await expect(page.locator("#modo")).toHaveText(SOLO_LECTURA, { timeout: 30_000 });
        await expect(page.locator("#modo")).toHaveAttribute("data-modo", "solo-lectura");
        await expect(page.locator("#modo")).toBeVisible();
        await expect(botonEditar(page)).toBeVisible();
        // El papel, ya sabido; y la clave, ya pintada: la KB firma.
        await expect(page.locator(`#mis-kbs li[data-kb="${KB_LECTOR}"]`)).toHaveAttribute(
          "data-rol",
          "viewer",
          { timeout: 30_000 },
        );
        await expect(page.locator("#clave-editar")).toHaveAttribute("data-estado", "falta");
        // Ni «New page» (en el teléfono, en el cajón: por eso el atributo) ni la clave.
        await expect(page.locator("#nueva-pagina")).toHaveAttribute("hidden", "");
        await expect(page.locator("#nueva-pagina")).toBeHidden();
        await expect(page.locator("#clave-editar")).toHaveAttribute("hidden", "");
        await expect(page.locator("#clave-editar")).toBeHidden();
      },
    },
    {
      nombre: "«Edit»: la barra no cambia nada (sus órdenes, desactivadas) ni el título",
      hacer: async ({ page }) => {
        await editar(page);
      },
      esperar: async ({ page }) => {
        const ordenes = page.locator("#barra-formato button");
        expect(await ordenes.count()).toBeGreaterThan(0);
        await expect(page.locator("#barra-formato button:not([disabled])")).toHaveCount(0);
        await expect(page.locator("#titulo")).toHaveJSProperty("readOnly", true);
        await expect(page.locator("#titulo")).toHaveAttribute("aria-readonly", "true");
        await expect(page.locator("#modo")).toHaveText(SOLO_LECTURA);
      },
    },
    {
      nombre: "escribir: el texto no cambia, ni en la página ni en el demonio",
      hacer: async ({ page, estado }) => {
        await page.locator(".cm-content").click();
        await page.keyboard.press("ControlOrMeta+End");
        await page.keyboard.insertText(estado.texto);
        await page.keyboard.press("Enter");
        await page.locator("#titulo").focus();
        await page.keyboard.insertText(estado.texto);
      },
      esperar: async ({ page, estado }) => {
        await expect(page.locator(".cm-content")).toContainText(
          "Una página a la que se llega desde la portada.",
        );
        await expect(page.locator(".cm-content")).not.toContainText(estado.texto.trim());
        await expect(page.locator("#titulo")).toHaveValue(PAGINA.titulo);
        expect(await enElLector(page)).not.toContain(estado.texto.trim());
      },
    },
  ],
});
