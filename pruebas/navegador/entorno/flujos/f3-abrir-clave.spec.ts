// SPDX-License-Identifier: GPL-3.0-or-later
// Flujo 3 — Abrir la clave y editar en una KB que firma (docs/flujos.org; ADR-0021; ADR-0017, enmienda
// del 2026-12-04). Quien ya tiene su clave vinculada y su copia (clave-prueba.ts: una clave de verdad,
// editora de la KB) entra en un navegador que no la tiene: escribe (lo escrito espera a la clave y se
// dice), la abre con su copia y su frase desde la cabecera (que la guarda en este navegador), y lo
// escrito se firma y llega. Otro día (la página otra vez), editar basta: la clave se abre sola, sin preguntar
// nada. Olvidada en la página de la clave, la edición siguiente vuelve a pedirla. En la matriz, con las
// invariantes y la captura de cada paso.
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
import { huellaCorta, KEY_PAGE_TEXT, TEXTOS_CLAVE } from "../../../../src/editor/textos-clave.ts";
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
/** Un fichero que no es una copia: por ejemplo, una clave PGP. */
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
    "-----BEGIN PGP " +
      "PRIVATE " +
      "KEY BLOCK-----\n\nlQWGBGd...\n-----END PGP " +
      "PRIVATE " +
      "KEY BLOCK-----\n",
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
  /** Lo que escribe otro día (la página otra vez), y tras olvidar la clave. */
  otroDia: string;
  tras: string;
}

/** La cabecera de la clave, en el idioma de la carcasa (el del catálogo): «Key ready» o «Key missing». */
const resumen = (page: Page) => page.locator("#clave-resumen");
const LISTA = `${TEXTOS_CLAVE.prefijo}${TEXTOS_CLAVE.palabraLista}`;
const AUSENTE = `${TEXTOS_CLAVE.prefijo}${TEXTOS_CLAVE.palabraFalta}`;
const abrirBoton = (page: Page) => page.locator("#clave-formulario button[type=submit]");

/** Escribe `texto` al final de la página abierta (en modo editar). */
async function escribir(page: Page, texto: string): Promise<void> {
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(texto);
}

probarFlujo<Estado>({
  id: "Flujo 3",
  titulo: "Abrir la clave y editar en una KB que firma",
  preparar: async ({ page, context, combinacion }) => {
    await entrarComo(page, context, "usuario1", ORIGEN);
    const quien = `${test.info().project.name} ${String(combinacion.ancho)} ${combinacion.modo}`;
    return {
      texto: ` Flujo 3 ${quien}.`,
      otroDia: ` Flujo 3, otro día, ${quien}.`,
      tras: ` Flujo 3, sin la clave, ${quien}.`,
    };
  },
  pasos: [
    {
      nombre: "la página, sin la clave en este navegador",
      hacer: async ({ page }) => {
        await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/nodo/${PAGINA.id}`);
      },
      esperar: async ({ page, combinacion }) => {
        // Se abre leyendo: «Edit», para escribir en el paso siguiente.
        await expect(botonEditar(page)).toBeEnabled({ timeout: 30_000 });
        await expect(page.locator("#clave-editar")).toBeVisible();
        await expect(resumen(page)).toHaveText(AUSENTE);
        await expect(page.locator("#clave-editar")).toHaveAttribute("data-estado", "falta");
        // Lo que se ve se lee entero: en el teléfono, el candado y la palabra; nunca cortada («Key mis…»).
        // (En el teléfono, con mayúscula por el estilo: «Missing».)
        expect((await resumen(page).innerText()).toLowerCase()).toBe(
          (combinacion.ancho <= 760 ? TEXTOS_CLAVE.palabraFalta : AUSENTE).toLowerCase(),
        );
        expect(await resumen(page).evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
      },
    },
    {
      nombre: "escribir: espera a la clave, y lo dice",
      hacer: async ({ page, estado }) => {
        await editar(page);
        await escribir(page, estado.texto);
      },
      esperar: async ({ page, estado }) => {
        await expect(page.locator("#estado")).toHaveText(ABRE_TU_CLAVE, { timeout: 30_000 });
        expect(await enElLector(page)).not.toContain(estado.texto.trim());
      },
    },
    {
      nombre:
        "el desplegable de la clave: abrirla con su copia, o crearla en la página de la clave",
      hacer: async ({ page }) => {
        await resumen(page).click();
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#clave-abrir")).toBeVisible();
        await expect(page.locator("#clave-abrir")).toHaveText(TEXTOS_CLAVE.abrirDeCopia);
        await expect(page.locator("#clave-a-pagina")).toBeVisible();
        await expect(page.locator("#clave-a-pagina")).toHaveAttribute(
          "href",
          new RegExp(`/_/editor/${KB_LECTOR}/clave\\?volver=`),
        );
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
        await expect(abrirBoton(page)).toHaveText(TEXTOS_CLAVE.abrir);
      },
    },
    {
      nombre: "una clave PGP (.asc) no es la copia: se dice, y cuál es",
      hacer: async ({ page }) => {
        await page.locator("#clave-copia").setInputFiles(asc);
        await page.locator("#clave-frase").fill(FRASE);
        await abrirBoton(page).click();
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#clave-error")).toHaveText(TEXTOS_CLAVE.noEsCopia);
        await expect(page.locator("#clave-copia-elegir")).toBeFocused();
        await expect(resumen(page)).toHaveText(AUSENTE);
      },
    },
    {
      nombre: "un fichero demasiado grande para ser una copia: se dice, sin leerlo",
      hacer: async ({ page }) => {
        await page.locator("#clave-copia").setInputFiles(enorme);
        await page.locator("#clave-frase").fill(FRASE);
        await abrirBoton(page).click();
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#clave-error")).toHaveText(TEXTOS_CLAVE.demasiadoGrande);
        await expect(abrirBoton(page)).toBeEnabled();
      },
    },
    {
      nombre: "sin la frase: se dice",
      hacer: async ({ page }) => {
        await page.locator("#clave-copia").setInputFiles(laClave().fichero);
        await page.locator("#clave-frase").fill("");
        await abrirBoton(page).click();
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
        await abrirBoton(page).click();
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
      nombre: "la copia de otra clave: se dice cuál es la vinculada, y no se guarda",
      hacer: async ({ page }) => {
        await page.locator("#clave-copia").setInputFiles(laOtra().fichero);
        await page.locator("#clave-frase").fill(FRASE);
        await abrirBoton(page).click();
      },
      esperar: async ({ page }) => {
        const error = page.locator("#clave-error");
        await expect(error).toContainText(MENSAJE_OTRA_CUENTA, { timeout: 30_000 });
        await expect(error).toContainText(huellaCorta(laOtra().huella));
        await expect(error).toContainText(huellaCorta(laClave().huella));
        await expect(resumen(page)).toHaveText(AUSENTE);
      },
    },
    {
      nombre:
        "la copia y su frase: se abre, se guarda en este navegador, y lo escrito se firma y llega",
      hacer: async ({ page }) => {
        await page.locator("#clave-copia").setInputFiles(laClave().fichero);
        await page.locator("#clave-frase").fill(FRASE);
        await abrirBoton(page).click();
      },
      esperar: async ({ page, estado }) => {
        await expect(resumen(page)).toHaveText(LISTA, { timeout: 30_000 });
        await expect(page.locator("#clave-editar")).toHaveAttribute("data-estado", "lista");
        await expect(page.locator("#clave-formulario")).toBeHidden();
        await expect(page.locator("#clave-frase")).toHaveValue("");
        await expect(page.locator("#estado")).toHaveText(TODO_GUARDADO, { timeout: 30_000 });
        await expect
          .poll(() => enElLector(page), { timeout: 30_000 })
          .toContain(estado.texto.trim());
      },
    },
    {
      nombre:
        "otro día (la página otra vez): editar basta, la clave se abre sola sin preguntar nada",
      hacer: async ({ page, estado }) => {
        // La página otra vez, desde su enlace (leyendo: recargar conservaría ?modo=editar).
        await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/nodo/${PAGINA.id}`);
        await expect(botonEditar(page)).toBeEnabled({ timeout: 30_000 });
        await editar(page);
        await escribir(page, estado.otroDia);
      },
      esperar: async ({ page, estado }) => {
        await expect(page.locator("#estado")).toHaveText(TODO_GUARDADO, { timeout: 30_000 });
        await expect
          .poll(() => enElLector(page), { timeout: 30_000 })
          .toContain(estado.otroDia.trim());
        await expect(resumen(page)).toHaveText(LISTA);
        // Ni el formulario ni la frase: nada que preguntar.
        await expect(page.locator("#clave-formulario")).toBeHidden();
        await expect(page.locator("#clave-error")).toBeHidden();
      },
    },
    {
      nombre:
        "olvidar la clave de este navegador, en la página de la clave: un aviso que hay que confirmar",
      hacer: async ({ page }) => {
        await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/clave`);
        await expect(page.locator("#clave")).toHaveAttribute("data-fase", "lista", {
          timeout: 30_000,
        });
        await page
          .getByRole("button", { name: "Forget the key on this browser", exact: true })
          .click();
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#clave-olvidar-aviso")).toBeVisible();
        await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
      },
    },
    {
      nombre: "olvidada: ya no está en este navegador",
      hacer: async ({ page }) => {
        await page.getByRole("button", { name: "Yes, forget it", exact: true }).click();
      },
      esperar: async ({ page }) => {
        await expect(page.getByRole("status")).toHaveText(KEY_PAGE_TEXT.en.forgottenHere);
        // Vinculada a la cuenta, y sin ella aquí: lo dice, y abrir la copia sigue a mano.
        await expect(page.locator("#clave")).toHaveAttribute("data-fase", "en-otro");
        await expect(page.locator("#clave-otra")).toBeVisible();
      },
    },
    {
      nombre: "la edición siguiente vuelve a pedir la clave",
      hacer: async ({ page, estado }) => {
        await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/nodo/${PAGINA.id}`);
        await expect(botonEditar(page)).toBeEnabled({ timeout: 30_000 });
        await editar(page);
        await escribir(page, estado.tras);
      },
      esperar: async ({ page, estado }) => {
        await expect(page.locator("#estado")).toHaveText(ABRE_TU_CLAVE, { timeout: 30_000 });
        await expect(resumen(page)).toHaveText(AUSENTE);
        expect(await enElLector(page)).not.toContain(estado.tras.trim());
      },
    },
  ],
});
