// SPDX-License-Identifier: GPL-3.0-or-later
// La prueba de los flujos de la clave contra una instancia de pruebas (pruebas/lab/; npm run test:lab): un solo
// navegador, uno a la vez, sin reintentos, y sin trazas, capturas ni vídeo (podrían llevar un secreto
// tecleado); al acabar, lab-teardown.ts busca que no haya quedado ninguno. Todo lo de la instancia, del
// entorno (pruebas/lab/lab-env.ts).
import { defineConfig, devices } from "@playwright/test";

/**
 * Las huellas SPKI (base64 de SHA-256) de los certificados de la instancia, si su CA no es de confianza
 * en el navegador de las pruebas: LAB_SPKI_PINS, separadas por comas. ignoreHTTPSErrors vale para la
 * página, pero no para el SharedWorker del editor, que abre el WebSocket: sin esto, Chromium rechaza el
 * certificado antes de la petición y el editor se queda «sin conexión» (1006). Solo esas claves, no
 * cualquier certificado. Del entorno: nada de la instancia va en el repositorio.
 */
const spki = (process.env["LAB_SPKI_PINS"] ?? "").trim();
const SPKI_RE = /^[A-Za-z0-9+/]{43}=(,[A-Za-z0-9+/]{43}=)*$/;
if (spki !== "" && !SPKI_RE.test(spki))
  throw new Error(
    "LAB_SPKI_PINS: huellas SPKI en base64 (44 caracteres cada una), separadas por comas",
  );

export default defineConfig({
  testDir: "pruebas/lab",
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  globalTeardown: "./pruebas/lab/lab-teardown.ts",
  use: {
    headless: true,
    trace: "off",
    screenshot: "off",
    video: "off",
    // El certificado de la instancia de pruebas lo firma su CA de prueba.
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
