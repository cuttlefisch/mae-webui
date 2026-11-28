// SPDX-License-Identifier: GPL-3.0-or-later
// Flujo 13 — Preparar mi cuenta para editar en una KB que firma (docs/flujos.org; ADR-0021): quien no tiene
// clave la crea en «Tu clave de MAE», guarda su copia (la descarga, con su nombre y dónde guardarla) y,
// solo entonces, la vincula a su cuenta. Editar con ella pide que el propietario la dé de alta: con el
// demonio en marcha, eso llega con la pertenencia en vivo de MAE (0.14.217); hasta entonces, el flujo
// acaba en la vinculación. En la matriz, con las invariantes y la captura de cada paso.
import { expect, test, type Download } from "@playwright/test";
import { origenLector } from "../../../../desarrollo/bff.ts";
import { cuentaLector, desvincular, KB_LECTOR } from "../../../../desarrollo/demonio-lector.ts";
import { TEXTOS_CUENTA } from "../../../../src/editor/textos-clave.ts";
import { probarFlujo } from "../../../flujos/flujo.ts";
import { montarEntornoServidor, type EntornoServidor } from "../entorno-servidor.ts";
import { entrarComo } from "./sesion.ts";

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });

const ORIGEN = origenLector();
const FRASE = "una frase de prueba bastante larga";
let entorno: EntornoServidor | undefined;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  entorno = await montarEntornoServidor({ origen: ORIGEN, topeSesionS: 600, firmar: [KB_LECTOR] });
});
test.afterAll(async () => {
  if (entorno) await desvincular(entorno.demonio, await cuentaLector("usuario1"));
  await entorno?.cerrar();
});

interface Estado {
  descarga?: Download;
}

const boton = (page: import("@playwright/test").Page, nombre: string) =>
  page.getByRole("button", { name: nombre, exact: true });

probarFlujo<Estado>({
  id: "Flujo 13",
  titulo: "Preparar mi cuenta para editar en una KB que firma",
  preparar: async ({ page, context }) => {
    // Cada combinación empieza sin clave vinculada (la anterior vinculó la suya).
    if (entorno) await desvincular(entorno.demonio, await cuentaLector("usuario1"));
    await entrarComo(page, context, "usuario1", ORIGEN);
    return {};
  },
  pasos: [
    {
      nombre: "la KB que firma, sin clave vinculada: «Termina de preparar tu cuenta»",
      hacer: async ({ page }) => {
        await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/`);
      },
      esperar: async ({ page }) => {
        const aviso = page.locator("#preparar-cuenta");
        await expect(aviso).toBeVisible({ timeout: 30_000 });
        await expect(aviso.getByRole("heading")).toHaveText(TEXTOS_CUENTA.titulo);
        await expect(aviso.getByRole("link", { name: TEXTOS_CUENTA.ir })).toBeVisible();
      },
    },
    {
      nombre: "«Tu clave de MAE»: para qué es, y los pasos",
      hacer: async ({ page }) => {
        await page
          .locator("#preparar-cuenta")
          .getByRole("link", { name: TEXTOS_CUENTA.ir })
          .click();
        await expect(page).toHaveURL(new RegExp(`/_/editor/${KB_LECTOR}/clave`));
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#h-que-es")).toBeVisible();
        await expect(page.locator(".clave-aviso")).toContainText("Guarda la copia y su frase");
        await expect(boton(page, "Generar la clave")).toBeEnabled();
        await expect(boton(page, "Vincular a mi cuenta")).toBeDisabled();
        // Sin error, su caja no se ve (era una raya roja sola bajo el estado).
        await expect(page.locator("#clave-error")).toBeEmpty();
        await expect(page.locator("#clave-error")).toBeHidden();
      },
    },
    {
      nombre: "crear la clave: el paso siguiente, su copia; vincular, aún no",
      hacer: async ({ page }) => {
        await boton(page, "Generar la clave").click();
      },
      esperar: async ({ page }) => {
        await expect(page.getByRole("status")).toContainText("Ahora, guarda su copia", {
          timeout: 30_000,
        });
        await expect(page.locator("#h-copia")).toBeFocused();
        await expect(boton(page, "Vincular a mi cuenta")).toBeDisabled();
        await expect(page.locator("#clave-vinculacion")).toContainText("Primero guarda su copia");
      },
    },
    {
      nombre: "la frase, obligatoria, y la copia descargada: su nombre y dónde guardarla",
      hacer: async ({ page, estado }) => {
        await page.getByLabel("Frase de la copia").fill(FRASE);
        await page.getByLabel("Repite la frase").fill(FRASE);
        const d = page.waitForEvent("download");
        await boton(page, "Descargar la copia").click();
        estado.descarga = await d;
      },
      esperar: async ({ page, estado }) => {
        expect(estado.descarga?.suggestedFilename()).toBe("clave-mae-mae-web.json");
        await expect(page.getByRole("status")).toContainText(
          "Copia descargada: clave-mae-mae-web.json",
          { timeout: 30_000 },
        );
        await expect(page.locator("#clave-frase")).toHaveValue("");
      },
    },
    {
      nombre: "confirmar que se guardó: ahora, vincular",
      hacer: async ({ page }) => {
        await page.getByLabel("He guardado la copia y sé su frase").check();
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#h-vincular")).toBeFocused();
        await expect(boton(page, "Vincular a mi cuenta")).toBeEnabled();
      },
    },
    {
      nombre: "vincularla: hecho, y qué falta para editar",
      hacer: async ({ page }) => {
        await boton(page, "Vincular a mi cuenta").click();
      },
      esperar: async ({ page }) => {
        await expect(page.getByRole("status")).toContainText("Clave vinculada", {
          timeout: 30_000,
        });
        await expect(page.getByRole("status")).toContainText(
          "su propietario tiene que darte de alta",
        );
        await expect(page.locator("#h-listo")).toBeFocused();
      },
    },
  ],
});
