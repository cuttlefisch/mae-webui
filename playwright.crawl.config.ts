// SPDX-License-Identifier: GPL-3.0-or-later
// El rastreo de lo servido (pruebas/crawl/): una sesión de lector recorre la KB y lo servido va a
// unas comprobaciones externas. Un navegador (Chromium), uno a la vez, sin reintentos (un
// fallo es un fallo: no se repite hasta que salga limpio), y sin trazas, capturas ni vídeo (llevarían
// lo servido y lo tecleado fuera del volcado). Todo lo de la instancia, del entorno (crawl-env.ts).
import { defineConfig, devices } from "@playwright/test";

/** Las huellas SPKI de la instancia, si su CA no es de confianza en el navegador (como LAB_SPKI_PINS). */
const spki = (process.env["CRAWL_SPKI_PINS"] ?? "").trim();
const SPKI_RE = /^[A-Za-z0-9+/]{43}=(,[A-Za-z0-9+/]{43}=)*$/;
if (spki !== "" && !SPKI_RE.test(spki))
  throw new Error(
    "CRAWL_SPKI_PINS: huellas SPKI en base64 (44 caracteres cada una), separadas por comas",
  );

export default defineConfig({
  testDir: "pruebas/crawl",
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  use: {
    headless: true,
    trace: "off",
    screenshot: "off",
    video: "off",
    ignoreHTTPSErrors: true,
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        ...(spki === ""
          ? {}
          : { launchOptions: { args: [`--ignore-certificate-errors-spki-list=${spki}`] } }),
      },
    },
  ],
});
