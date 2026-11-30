// SPDX-License-Identifier: GPL-3.0-or-later
// Los flujos de la interfaz contra el laboratorio, con la cuenta de prueba y la KB de pruebas (nunca
// contenido de verdad): el índice, una página con su grafo, buscar, editar firmado y volver a leer, las
// plantas y el cajón del teléfono. Una sola sesión (entrar dos veces seguidas repetiría el código TOTP),
// paso a paso. Va después de `-g bind` (la copia y su frase, en LAB_STATE_DIR) y de que un operador dé
// de alta su huella como editora de la KB de pruebas:
//   npm run test:lab -- -g "ui:"
// LAB_KB_MAPA (opcional): una KB con el mapa de las plantas que la cuenta pueda leer; sin ella, las
// plantas de la KB de pruebas dicen, con sus palabras, que no tiene mapa.
// Sin trazas, capturas ni vídeo (playwright.lab.config.ts); al acabar, lab-teardown.ts busca secretos.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { RIGHT_TEXT } from "../../src/editor/textos-derecha.ts";
import { ErrorDeLectura } from "../../src/editor/pestana.ts";
import { FLOORS_TEXT } from "../../src/editor/textos-plantas.ts";
import { floorsRefusal } from "../../src/editor/vista-plantas.ts";
import { botonEditar, botonHecho, editar } from "../navegador/editar.ts";
import { readLabConfig } from "./lab-env.ts";
import { button, fillSecret, signIn } from "./lab-sesion.ts";

const cfg = readLabConfig();
const COPY = join(cfg.stateDir, "copy.json");
const PHRASE = join(cfg.stateDir, "phrase");
const MAPA = process.env["LAB_KB_MAPA"]?.trim() || undefined;
const editor = (kb: string, resto = "") =>
  `${cfg.baseUrl}/_/editor/${encodeURIComponent(kb)}/${resto}`;
const lista = (page: Page) => page.locator("#indice-paginas li:visible");
const vistaPrevia = (page: Page) => page.frameLocator("#vista-previa iframe").locator("body");

/** Una palabra de la página (cinco letras o más) para buscarla: del texto, no de su título. */
function palabraDe(texto: string): string | undefined {
  return texto.match(/[\p{L}]{5,}/gu)?.find((w) => w.toLowerCase() !== "index");
}

test("ui: índice, página y grafo, buscar, editar y volver, plantas y cajón (KB de pruebas)", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, cfg);

  await test.step("el índice de la KB", async () => {
    await page.goto(editor(cfg.kb));
    await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
      timeout: 30_000,
    });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(lista(page).first()).toBeVisible({ timeout: 30_000 });
  });

  let palabra: string | undefined;
  await test.step("una página: leyendo, con el grafo y los retroenlaces a la derecha", async () => {
    await lista(page).first().locator("a").first().click();
    await expect(page).toHaveURL(/\/nodo\//);
    await expect(botonEditar(page)).toBeEnabled({ timeout: 30_000 });
    await expect(page.locator("#h-grafo")).toHaveText(RIGHT_TEXT.en.graph);
    await expect(page.locator("#grafo .grafo-lienzo > *").first()).toBeAttached({
      timeout: 30_000,
    });
    await expect(page.locator("#h-retroenlaces")).toHaveText(RIGHT_TEXT.en.backlinks);
    // La página compuesta llega después del botón: se espera a que tenga una palabra que buscar.
    await expect(vistaPrevia(page)).toContainText(/\p{L}{5,}/u, { timeout: 30_000 });
    palabra = palabraDe(await vistaPrevia(page).innerText());
  });

  await test.step("buscar una palabra de su texto: la encuentra", async () => {
    if (palabra === undefined) throw new Error("la página no tiene una palabra que buscar");
    if (!(await page.locator("#filtro").isVisible())) await page.locator("#plegar-izq").click();
    await page.locator("#filtro input").fill(palabra);
    await expect(page.locator("#buscar-panel .buscar-resultado").first()).toBeVisible({
      timeout: 30_000,
    });
    await page.locator("#filtro input").fill("");
  });

  const marca = `Prueba de la interfaz en el laboratorio, ${new Date().toISOString()}.`;
  await test.step("editar firmado: abrir la clave, escribir, se guarda", async () => {
    await page.locator("#clave-resumen").click();
    await page.locator("#clave-abrir").click();
    await page.locator("#clave-copia").setInputFiles(COPY);
    await fillSecret(page.locator("#clave-frase"), readFileSync(PHRASE, "utf8"));
    await button(page, "Abrir").click();
    await expect(page.locator("#clave-resumen")).not.toHaveText("Clave cerrada", {
      timeout: 30_000,
    });
    await editar(page);
    await expect(page).toHaveURL(/[?&]modo=editar/);
    await page.locator(".cm-content").click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.insertText(`\n${marca}`);
    // Firmado y aceptado: en línea y sin nada pendiente (sin firma, o negada, no queda así).
    await expect(page.locator("#estado")).toHaveAttribute("data-pendiente", "false", {
      timeout: 30_000,
    });
    await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea");
  });

  await test.step("«Done»: de vuelta a leer, con lo escrito en la página", async () => {
    await botonHecho(page).click();
    await expect(page).not.toHaveURL(/[?&]modo=editar/);
    await expect(page.locator(".cm-content")).toBeHidden();
    await expect(botonEditar(page)).toBeVisible();
    await expect(vistaPrevia(page)).toContainText(marca, { timeout: 30_000 });
  });

  await test.step("las plantas", async () => {
    await page.goto(editor(MAPA ?? cfg.kb, "plantas"));
    const estado = page.locator("#plantas-estado");
    if (MAPA === undefined) {
      // La KB de pruebas no tiene mapa: lo dice, con sus palabras, y no dibuja nada a medias.
      await expect(estado).toHaveText(
        floorsRefusal(new ErrorDeLectura("sin el mapa", "not_found"), FLOORS_TEXT.en),
        { timeout: 30_000 },
      );
    } else {
      await expect(estado).toHaveText(/\d+ floors, \d+ elements\./, { timeout: 60_000 });
    }
  });

  await test.step("el teléfono: el cajón de las páginas lleva a una y se cierra", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(editor(cfg.kb));
    await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
      timeout: 30_000,
    });
    await expect(page.locator("#filtro")).toBeHidden();
    await page.locator("#plegar-izq").click();
    await expect(page.locator("#filtro")).toBeVisible();
    await page.locator('#paginas a[href*="/nodo/"]').first().click();
    await expect(page).toHaveURL(/\/nodo\//, { timeout: 30_000 });
    await expect(page.locator("#filtro")).toBeHidden();
    await expect(botonEditar(page)).toBeVisible({ timeout: 30_000 });
  });
});
