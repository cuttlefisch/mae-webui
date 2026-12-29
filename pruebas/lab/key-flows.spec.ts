// SPDX-License-Identifier: GPL-3.0-or-later
// Los flujos de la clave contra una instancia de pruebas (ADR-0021; docs/flujos.org, flujos 13 y 3), con una cuenta
// de prueba que solo está en el grupo de pruebas y una KB de pruebas que firma: nunca con la cuenta de
// una persona ni contra contenido de verdad. Dos fases, porque en medio un operador da de alta la
// huella vinculada como editora de la KB de pruebas (y la desvincula antes de la siguiente vuelta):
//   npm run test:lab -- -g bind   flujo 13: preparar la cuenta («Create my key»: crearla, guardarla en
//                                 el navegador y vincularla, en un clic; ADR-0017, enmienda del
//                                 2026-12-04) y descargar su copia (opcional; aquí, para la fase
//                                 siguiente); deja la copia, su frase y su huella en LAB_STATE_DIR
//   npm run test:lab -- -g edit   flujo 3: en otro navegador, abrir la clave con su copia y su frase, y
//                                 editar firmado
// La configuración, del entorno (lab-env.ts). Sin trazas, capturas ni vídeo (playwright.lab.config.ts);
// al acabar, se busca que ningún secreto haya quedado en lo que se guarda (lab-teardown.ts).
import { randomBytes } from "node:crypto";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { KEY_PAGE_TEXT, TEXTOS_CUENTA } from "../../src/editor/textos-clave.ts";
import { botonEditar, editar } from "../navegador/editar.ts";
import { readLabConfig } from "./lab-env.ts";
import { button, fillSecret, signIn } from "./lab-sesion.ts";

/** La página de la clave, en el idioma de la interfaz (inglés, por omisión). */
const P = KEY_PAGE_TEXT.en;

const cfg = readLabConfig();
const COPY = join(cfg.stateDir, "copy.json");
const PHRASE = join(cfg.stateDir, "phrase");
const FINGERPRINT = join(cfg.stateDir, "fingerprint");

test.describe.configure({ mode: "serial" });

test("bind: flujo 13, preparar la cuenta (crear la clave en un clic y descargar su copia)", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await signIn(page, cfg);
  await page.goto(`${cfg.baseUrl}/_/editor/${cfg.kb}/`);
  const notice = page.locator("#preparar-cuenta");
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await notice.getByRole("link", { name: TEXTOS_CUENTA.ir }).click();
  await expect(page).toHaveURL(new RegExp(`/_/editor/${cfg.kb}/clave`));

  await button(page, "Create my key").click();
  // Aún sin ser editora de la KB de pruebas: la página espera el acceso, con la huella a la vista.
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "esperando", {
    timeout: 30_000,
  });
  const fingerprint = (await page.locator("#clave-huella").textContent())?.trim();
  if (fingerprint === undefined || !/^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint))
    throw new Error("no se lee la huella de la clave creada");

  const phrase = randomBytes(18).toString("base64url");
  await fillSecret(page.getByLabel("Backup passphrase"), phrase);
  await fillSecret(page.getByLabel("Repeat the passphrase"), phrase);
  const download = page.waitForEvent("download");
  await button(page, "Download the backup").click();
  await (await download).saveAs(COPY);
  chmodSync(COPY, 0o600);
  writeFileSync(PHRASE, phrase, { mode: 0o600 });
  await expect(page.getByRole("status")).toContainText(P.downloaded("clave-mae-mae-web.json"), {
    timeout: 30_000,
  });
  writeFileSync(FINGERPRINT, `${fingerprint}\n`, { mode: 0o600 });
  // La huella es pública: es lo que un operador da de alta como editora de la KB de pruebas.
  console.log(`huella vinculada: ${fingerprint}`);
});

test("edit: flujo 3, abrir la clave con su copia y su frase, y editar firmado", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const phrase = readFileSync(PHRASE, "utf8");
  await signIn(page, cfg);
  await page.goto(`${cfg.baseUrl}/_/editor/${cfg.kb}/`);
  await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
    timeout: 30_000,
  });
  await page.locator("#indice-paginas li a").first().click();
  // La página se abre leyendo (ADR-0023); se edita con «Edit», una vez abierta la clave.
  await expect(botonEditar(page)).toBeEnabled({ timeout: 30_000 });

  // Otro navegador (este contexto no tiene la clave guardada): con su copia, desde la cabecera.
  await page.locator("#clave-resumen").click();
  await page.locator("#clave-abrir").click();
  await page.locator("#clave-copia").setInputFiles(COPY);
  await fillSecret(page.locator("#clave-frase"), phrase);
  await page.locator("#clave-formulario button[type=submit]").click();
  await expect(page.locator("#clave-editar")).toHaveAttribute("data-estado", "lista", {
    timeout: 30_000,
  });

  const mark = `Prueba en la instancia de pruebas, ${new Date().toISOString()}.`;
  await editar(page);
  await expect(page).toHaveURL(/[?&]modo=editar/);
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(`\n${mark}`);
  // Firmado y aceptado: en línea y sin nada pendiente (una edición sin firma o negada no lo deja así).
  await expect(page.locator("#estado")).toHaveAttribute("data-pendiente", "false", {
    timeout: 30_000,
  });
  await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea");
  await expect(page.locator(".cm-content")).toContainText(mark);
  // Lo que guarda el demonio, no lo que tiene este navegador: el texto no se guarda aquí (solo la clave,
  // en IndexedDB), así que tras recargar se lee lo que MAE aceptó. Una edición negada no estaría.
  await page.reload();
  await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
    timeout: 30_000,
  });
  await expect(page.frameLocator("#vista-previa iframe").locator("body")).toContainText(mark, {
    timeout: 30_000,
  });
});
