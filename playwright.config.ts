// SPDX-License-Identifier: GPL-3.0-or-later
// Arnés de navegador: lo que corre en el navegador se prueba en Chromium y en Firefox. Corre
// en local antes de cada cambio (docs/contribuir.org).
import { defineConfig, devices } from "@playwright/test";

const base = `http://127.0.0.1:${process.env["MAE_WEB_PUERTO"] ?? "5179"}`;

export default defineConfig({
  testDir: "pruebas/navegador",
  fullyParallel: true,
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
