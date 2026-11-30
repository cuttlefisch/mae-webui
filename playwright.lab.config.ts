// SPDX-License-Identifier: GPL-3.0-or-later
// La prueba de los flujos de la clave contra el laboratorio (pruebas/lab/; npm run test:lab): un solo
// navegador, uno a la vez, sin reintentos, y sin trazas, capturas ni vídeo (podrían llevar un secreto
// tecleado); al acabar, lab-teardown.ts busca que no haya quedado ninguno. Todo lo del laboratorio, del
// entorno (pruebas/lab/lab-env.ts).
import { defineConfig, devices } from "@playwright/test";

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
    // El certificado del laboratorio lo firma su CA de prueba.
    ignoreHTTPSErrors: true,
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
