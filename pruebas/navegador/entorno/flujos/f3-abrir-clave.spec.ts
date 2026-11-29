// SPDX-License-Identifier: GPL-3.0-or-later
// Flujo 3 — Abrir la clave y editar en una KB que firma (docs/flujos.org; ADR-0021). Quien ya tiene
// su clave vinculada y su copia guardada (clave-prueba.ts: una clave de verdad, editora de la KB) entra,
// escribe (lo escrito espera a la clave y se dice), abre la clave con su copia y su frase desde la
// cabecera, y lo escrito se firma y llega. En la matriz, con las invariantes y la captura de cada paso.
import { expect, test, type Page } from "@playwright/test";
import { origenLector } from "../../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  KB_LECTOR,
  PAGINAS_LECTOR,
  vincular,
} from "../../../../desarrollo/demonio-lector.ts";
import { ABRE_TU_CLAVE, TODO_GUARDADO } from "../../../../src/editor/estado-conexion.ts";
import { MENSAJE_OTRA_CUENTA } from "../../../../src/editor/llavero.ts";
import { huellaCorta, TEXTOS_CLAVE } from "../../../../src/editor/textos-clave.ts";
import { clavePrueba, ficheroPrueba, type ClavePrueba } from "../../../flujos/clave-prueba.ts";
import { probarFlujo } from "../../../flujos/flujo.ts";
import { botonEditar, editar } from "../../editar.ts";
import { montarEntornoServidor, type EntornoServidor } from "../entorno-servidor.ts";
import { entrarComo } from "./sesion.ts";

// No en serie: una combinación que falla no salta las demás (la galería las quiere todas); con un
// solo trabajador, tras un fallo el entorno se monta otra vez para las que quedan.
test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });

const ORIGEN = origenLector();
const FRASE = "una frase de prueba bastante larga";
let entorno: EntornoServidor | undefined;
let clave: ClavePrueba | undefined;
/** La copia de otra clave (no vinculada a nadie), con la misma frase. */
let otra: ClavePrueba | undefined;
/** Un fichero que no es una copia: lo que se probó en la instancia de pruebas el 28/11, una clave PGP. */
let asc = "";
/** Un JSON enorme (más que MAX_COPIA): no se lee. */
let enorme = "";
const laClave = () => {
  if (clave === undefined) throw new Error("sin la clave de prueba");
  return clave;
};
const laOtra = () => {
  if (otra === undefined) throw new Error("sin la otra clave");
  return otra;
};

test.beforeAll(async () => {
  test.setTimeout(240_000);
  clave = await clavePrueba(FRASE);
  otra = await clavePrueba(FRASE, "otra");
  enorme = ficheroPrueba(
    "clave-mae-enorme.json",
    JSON.stringify({ v: 1, relleno: "x".repeat(40_000) }),
  );
  asc = ficheroPrueba(
    "mi-clave.asc",
    "-----BEGIN PGP " + "PRIVATE " + "KEY BLOCK-----\n\nlQWGBGd...\n-----END PGP " + "PRIVATE " + "KEY BLOCK-----\n",
  );
  entorno = await montarEntornoServidor({
    origen: ORIGEN,
    topeSesionS: 600,
    firmar: [KB_LECTOR],
    editoras: [clave.huella],
  });
  // Usuario 1, con su clave vinculada (lo hizo otro día, en la página de la clave).
  await vincular(entorno.demonio, await cuentaLector("usuario1"), clave.huella);
});
test.afterAll(async () => {
  if (entorno) await desvincular(entorno.demonio, await cuentaLector("usuario1"));
  await entorno?.cerrar();
});

const PAGINA = PAGINAS_LECTOR.otra;
/** Lo que se lee de la página por el lector (lo que llegó al demonio). */
const enElLector = async (page: Page) => {
  const r = await page.context().request.get(`${ORIGEN}/kb/${KB_LECTOR}/${PAGINA.id}`);
  return r.ok() ? await r.text() : "";
};

/** Lo que escribe cada combinación: distinto en cada una (comparten el demonio). */
interface Estado {
  texto: string;
}

probarFlujo<Estado>({
  id: "Flujo 3",
  titulo: "Abrir la clave y editar en una KB que firma",
  preparar: async ({ page, context, combinacion }) => {
    await entrarComo(page, context, "usuario1", ORIGEN);
    return {
      texto: ` Flujo 3 ${test.info().project.name} ${String(combinacion.ancho)} ${combinacion.modo}.`,
    };
  },
  pasos: [
    {
      nombre: "la página, con la clave cerrada",
      hacer: async ({ page }) => {
        await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/nodo/${PAGINA.id}`);
      },
      esperar: async ({ page, combinacion }) => {
        // Se abre leyendo: «Edit», para escribir en el paso siguiente.
        await expect(botonEditar(page)).toBeEnabled({ timeout: 30_000 });
        await expect(page.locator("#clave-editar")).toBeVisible();
        const resumen = page.locator("#clave-resumen");
        await expect(resumen).toHaveText("Clave cerrada");
        // Lo que se ve se lee entero: en el teléfono, el candado y «Cerrada»; nunca «Clave cerr…».
        expect(await resumen.innerText()).toBe(
          combinacion.ancho <= 760 ? "Cerrada" : "Clave cerrada",
        );
        expect(await resumen.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
      },
    },
    {
      nombre: "escribir: espera a la clave, y lo dice",
      hacer: async ({ page, estado }) => {
        await editar(page);
        await page.locator(".cm-content").click();
        await page.keyboard.press("ControlOrMeta+End");
        await page.keyboard.insertText(estado.texto);
      },
      esperar: async ({ page, estado }) => {
        await expect(page.locator("#estado")).toHaveText(ABRE_TU_CLAVE, { timeout: 30_000 });
        expect(await enElLector(page)).not.toContain(estado.texto.trim());
      },
    },
    {
      nombre: "el desplegable de la clave",
      hacer: async ({ page }) => {
        await page.locator("#clave-resumen").click();
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#clave-abrir")).toBeVisible();
      },
    },
    {
      nombre: "abrirla: para qué es, y los campos, obligatorios",
      hacer: async ({ page }) => {
        await page.locator("#clave-abrir").click();
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#clave-que-es")).toHaveText(TEXTOS_CLAVE.queEs);
        await expect(page.locator("#clave-copia-elegir")).toBeFocused();
        // En español, no el control del navegador («Choose File», «No file chosen»).
        await expect(page.locator("#clave-copia-elegir")).toHaveText(TEXTOS_CLAVE.elegirCopia);
        await expect(page.locator("#clave-copia-elegido")).toHaveText(TEXTOS_CLAVE.ningunFichero);
        await expect(page.getByLabel(TEXTOS_CLAVE.etiquetaCopia)).toHaveAttribute(
          "aria-describedby",
          "clave-copia-ayuda",
        );
        await expect(page.locator("#clave-copia-ayuda")).toHaveText(TEXTOS_CLAVE.ayudaCopia);
        await expect(page.locator("#clave-formulario .obligatorio")).toHaveCount(2);
      },
    },
    {
      nombre: "una clave PGP (.asc) no es la copia: se dice, y cuál es",
      hacer: async ({ page }) => {
        await page.locator("#clave-copia").setInputFiles(asc);
        await page.locator("#clave-frase").fill(FRASE);
        await page.getByRole("button", { name: "Abrir", exact: true }).click();
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#clave-error")).toHaveText(TEXTOS_CLAVE.noEsCopia);
        await expect(page.locator("#clave-copia-elegir")).toBeFocused();
        await expect(page.locator("#clave-resumen")).toHaveText("Clave cerrada");
      },
    },
    {
      nombre: "un fichero demasiado grande para ser una copia: se dice, sin leerlo",
      hacer: async ({ page }) => {
        await page.locator("#clave-copia").setInputFiles(enorme);
        await page.locator("#clave-frase").fill(FRASE);
        await page.getByRole("button", { name: "Abrir", exact: true }).click();
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#clave-error")).toHaveText(TEXTOS_CLAVE.demasiadoGrande);
        await expect(page.getByRole("button", { name: "Abrir", exact: true })).toBeEnabled();
      },
    },
    {
      nombre: "sin la frase: se dice",
      hacer: async ({ page }) => {
        await page.locator("#clave-copia").setInputFiles(laClave().fichero);
        await page.locator("#clave-frase").fill("");
        await page.getByRole("button", { name: "Abrir", exact: true }).click();
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#clave-error")).toHaveText(TEXTOS_CLAVE.faltaFrase);
        await expect(page.locator("#clave-frase")).toBeFocused();
      },
    },
    {
      nombre: "una frase que no es: se dice; el fichero se queda",
      hacer: async ({ page }) => {
        await page.locator("#clave-frase").fill("no es la frase de esta copia");
        await page.getByRole("button", { name: "Abrir", exact: true }).click();
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#clave-error")).toHaveText(TEXTOS_CLAVE.fraseNoAbre, {
          timeout: 30_000,
        });
        await expect(page.locator("#clave-frase")).toBeFocused();
        expect(
          await page.locator("#clave-copia").evaluate((e) => (e as HTMLInputElement).files?.length),
        ).toBe(1);
      },
    },
    {
      nombre: "la copia de otra clave: se dice cuál es la vinculada",
      hacer: async ({ page }) => {
        await page.locator("#clave-copia").setInputFiles(laOtra().fichero);
        await page.locator("#clave-frase").fill(FRASE);
        await page.getByRole("button", { name: "Abrir", exact: true }).click();
      },
      esperar: async ({ page }) => {
        const error = page.locator("#clave-error");
        await expect(error).toContainText(MENSAJE_OTRA_CUENTA, { timeout: 30_000 });
        await expect(error).toContainText(huellaCorta(laOtra().huella));
        await expect(error).toContainText(huellaCorta(laClave().huella));
        await expect(page.locator("#clave-resumen")).toHaveText("Clave cerrada");
      },
    },
    {
      nombre: "la copia y su frase; recordarla viene marcado, y su ayuda dice cuándo desmarcarlo",
      hacer: async ({ page }) => {
        await page.locator("#clave-copia").setInputFiles(laClave().fichero);
        await page.locator("#clave-frase").fill(FRASE);
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#clave-frase")).toHaveValue(FRASE);
        // Marcado por omisión (se elige desmarcarlo): cambiarlo es una decisión, y esta prueba lo dice.
        await expect(page.getByLabel(TEXTOS_CLAVE.recordar)).toBeChecked();
        await expect(page.locator("#clave-recordar-ayuda")).toHaveText(TEXTOS_CLAVE.ayudaRecordar);
        await expect(page.locator("#clave-recordar-ayuda")).toContainText(
          "Untick it if this computer is shared",
        );
      },
    },
    {
      nombre: "abrirla: lo escrito se firma y llega",
      hacer: async ({ page }) => {
        await page.getByRole("button", { name: "Abrir", exact: true }).click();
      },
      esperar: async ({ page, estado }) => {
        await expect(page.locator("#clave-resumen")).toHaveText("Clave abierta", {
          timeout: 30_000,
        });
        await expect(page.locator("#estado")).toHaveText(TODO_GUARDADO, { timeout: 30_000 });
        await expect
          .poll(() => enElLector(page), { timeout: 30_000 })
          .toContain(estado.texto.trim());
      },
    },
    {
      nombre: "olvidar la clave (al acabar el día)",
      hacer: async ({ page }) => {
        await page.locator("#clave-resumen").click();
        await page.locator("#clave-olvidar").click();
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#clave-resumen")).toHaveText("Clave cerrada");
      },
    },
    {
      nombre: "otro día: este navegador recuerda la copia; basta la frase",
      hacer: async ({ page }) => {
        await page.locator("#clave-abrir").click();
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#clave-con-recordada")).toHaveText(TEXTOS_CLAVE.abrirConFrase);
        await expect(page.locator("#clave-copia-elegir")).toBeHidden();
        await expect(page.locator("#clave-frase")).toBeFocused();
      },
    },
    {
      nombre: "abrirla con la frase sola",
      hacer: async ({ page }) => {
        await page.locator("#clave-frase").fill(FRASE);
        await page.getByRole("button", { name: "Abrir", exact: true }).click();
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#clave-resumen")).toHaveText("Clave abierta", {
          timeout: 30_000,
        });
      },
    },
    {
      nombre: "olvidar la copia en este navegador: vuelve el fichero",
      hacer: async ({ page }) => {
        await page.locator("#clave-resumen").click();
        await page.locator("#clave-olvidar").click();
        await expect(page.locator("#clave-resumen")).toHaveText("Clave cerrada");
        await page.locator("#clave-abrir").click();
        await page.locator("#clave-olvidar-copia").click();
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#clave-copia-elegir")).toBeVisible();
        await expect(page.locator("#clave-con-recordada")).toBeHidden();
        await expect(page.locator("#clave-olvidar-copia")).toBeHidden();
      },
    },
  ],
});
