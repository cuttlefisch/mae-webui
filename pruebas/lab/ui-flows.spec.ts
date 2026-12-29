// SPDX-License-Identifier: GPL-3.0-or-later
// Los flujos de la interfaz contra una instancia de pruebas, con la cuenta de prueba y la KB de pruebas (nunca
// contenido de verdad): el índice, una página con su grafo, buscar, editar firmado y volver a leer, las
// plantas y el cajón del teléfono. Una sola sesión (entrar dos veces seguidas repetiría el código TOTP),
// paso a paso. Va después de `-g bind` (la copia y su frase, en LAB_STATE_DIR) y de que un operador dé
// de alta su huella como editora de la KB de pruebas:
//   npm run test:lab -- -g "ui:"
// LAB_KB_MAPA (opcional): una KB con el mapa de las plantas que la cuenta pueda leer; sin ella, las
// plantas de la KB de pruebas dicen que su mapa no se puede leer, con lo que dijo MAE.
// Sin trazas, capturas ni vídeo (playwright.lab.config.ts); al acabar, lab-teardown.ts busca secretos.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { abrirColumnaIzq } from "../navegador/columnas.ts";
import { RIGHT_TEXT } from "../../src/editor/textos-derecha.ts";
import { FLOORS_TEXT } from "../../src/editor/textos-plantas.ts";
import { botonEditar, botonHecho, editar } from "../navegador/editar.ts";
import { readLabConfig } from "./lab-env.ts";
import { fillSecret, signIn } from "./lab-sesion.ts";

const cfg = readLabConfig();
const COPY = join(cfg.stateDir, "copy.json");
const PHRASE = join(cfg.stateDir, "phrase");
const MAPA = process.env["LAB_KB_MAPA"]?.trim() || undefined;
const editor = (kb: string, resto = "") =>
  `${cfg.baseUrl}/_/editor/${encodeURIComponent(kb)}/${resto}`;
const lista = (page: Page) => page.locator("#indice-paginas li:visible");
const vistaPrevia = (page: Page) => page.frameLocator("#vista-previa iframe").locator("body");

/** El texto del enlace que se escribe al editar, a otra página de la KB de pruebas. */
const ENLACE = "la otra página de la prueba";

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
  // Otra página de la KB: a ella lleva el enlace que se escribe al editar (la ruta de su nodo).
  let otra: { id: string; ruta: string } | undefined;
  await test.step("una página: leyendo, con el grafo y los retroenlaces a la derecha", async () => {
    const segunda = await lista(page).nth(1).locator("a").first().getAttribute("href");
    const id = segunda?.match(/\/nodo\/([^/?#]+)/)?.[1];
    if (segunda === null || id === undefined)
      throw new Error("la KB de pruebas necesita al menos dos páginas (el enlace va a la segunda)");
    otra = { id: decodeURIComponent(id), ruta: new URL(segunda, cfg.baseUrl).pathname };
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
    await abrirColumnaIzq(page, page.locator("#filtro"));
    await page.locator("#filtro input").fill(palabra);
    await expect(page.locator("#buscar-panel .buscar-resultado").first()).toBeVisible({
      timeout: 30_000,
    });
    await page.locator("#filtro input").fill("");
  });

  const marca = `Prueba de la interfaz en la instancia de pruebas, ${new Date().toISOString()}.`;
  await test.step("editar firmado: abrir la clave, escribir, se guarda", async () => {
    await page.locator("#clave-resumen").click();
    await page.locator("#clave-abrir").click();
    await page.locator("#clave-copia").setInputFiles(COPY);
    await fillSecret(page.locator("#clave-frase"), readFileSync(PHRASE, "utf8"));
    await page.locator("#clave-formulario button[type=submit]").click();
    await expect(page.locator("#clave-editar")).toHaveAttribute("data-estado", "lista", {
      timeout: 30_000,
    });
    await editar(page);
    await expect(page).toHaveURL(/[?&]modo=editar/);
    await page.locator(".cm-content").click();
    await page.keyboard.press("ControlOrMeta+End");
    if (otra === undefined) throw new Error("sin otra página a la que enlazar");
    await page.keyboard.insertText(`\n${marca} [[id:${otra.id}][${ENLACE}]]`);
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

  await test.step("un enlace del cuerpo lleva a esa página, en esta pestaña (8/12: llevaba a «no existe» en otra)", async () => {
    if (otra === undefined) throw new Error("sin otra página a la que enlazar");
    const enlace = page
      .frameLocator("#vista-previa iframe")
      .getByRole("link", { name: ENLACE, exact: true })
      .last();
    await expect(enlace).toHaveAttribute("href", otra.ruta);
    const nuevas: Page[] = [];
    page.context().on("page", (p) => nuevas.push(p));
    await enlace.click();
    await expect(page).toHaveURL(
      new RegExp(`${otra.ruta.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
      {
        timeout: 30_000,
      },
    );
    await expect(botonEditar(page)).toBeVisible({ timeout: 30_000 });
    await expect(vistaPrevia(page)).not.toContainText(marca, { timeout: 30_000 });
    expect(nuevas).toEqual([]);
  });

  await test.step("las plantas", async () => {
    await page.goto(editor(MAPA ?? cfg.kb, "plantas"));
    const estado = page.locator("#plantas-estado");
    if (MAPA === undefined) {
      // La KB de pruebas no tiene ni la página del mapa ni un tipo con :MAP: in: MAE (0.14.266 en
      // adelante) contesta no_map_type, y la vista lo dice en palabras, sin dibujar nada a medias.
      await expect(estado).toHaveText(FLOORS_TEXT.en.refusals["no_map_type"] ?? "-", {
        timeout: 30_000,
      });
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
