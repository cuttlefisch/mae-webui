// SPDX-License-Identifier: GPL-3.0-or-later
// La batería de paridad (pruebas/paridad/, ADR-0019): contra un sitio construido (PARIDAD_SITIO_DIR) o
// servido (PARIDAD_SITIO_URL), en Chromium y Firefox, sin pantalla y con los navegadores de Playwright.
import { defineConfig, devices } from "@playwright/test";
import { trabajadoresPlaywright } from "./desarrollo/recursos.ts";

export default defineConfig({
  testDir: "pruebas/paridad",
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  workers: trabajadoresPlaywright(),
  reporter: [["list"]],
  use: { headless: true },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    {
      name: "firefox",
      use: {
        ...devices["Desktop Firefox"],
        // Sin la protección contra la huella digital: mete ruido en los lienzos (color.ts).
        launchOptions: { firefoxUserPrefs: { "privacy.resistFingerprinting": false } },
      },
    },
  ],
});
