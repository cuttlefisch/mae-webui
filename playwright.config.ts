// SPDX-License-Identifier: GPL-3.0-or-later
// Arnés de navegador: lo que corre en el navegador se prueba en Chromium y en Firefox. Corre
// en local antes de cada cambio (docs/contribuir.org).
import { defineConfig, devices } from "@playwright/test";
import { trabajadoresPlaywright } from "./desarrollo/recursos.ts";

// Las pruebas de pruebas/navegador/entorno/ van contra el demonio de verdad, solo contra uno
// de usar y tirar: con `npm run test:navegador:entorno` (scripts/entorno.sh pruebas).
const entorno = process.env["MAE_WEB_ENTORNO"] === "1";
if (entorno && process.env["MAE_WEB_DEMONIO_EFIMERO"] !== "1") {
  throw new Error(
    "las pruebas del entorno van con `npm run test:navegador:entorno` (scripts/entorno.sh pruebas)",
  );
}
const base = `http://127.0.0.1:${process.env["MAE_WEB_PUERTO"] ?? "5179"}`;

export default defineConfig({
  testDir: entorno ? "pruebas/navegador/entorno" : "pruebas/navegador",
  ...(entorno ? {} : { testIgnore: "entorno/**" }),
  fullyParallel: true,
  // Los navegadores a la vez, de lo que tiene el trabajo (núcleos y memoria), no de la máquina:
  // desarrollo/recursos.ts. --workers lo cambia.
  workers: trabajadoresPlaywright(),
  forbidOnly: true,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: base },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
  ],
  webServer: {
    command: "npx vite",
    url: `${base}/pruebas/navegador/pagina.html`,
    reuseExistingServer: false,
    stdout: "ignore",
  },
});
