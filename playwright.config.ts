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
// Con MAE_WEB_OIDC=1 (npm run test:navegador:oidc), solo las pruebas OIDC contra el authentik de
// desarrollo (pruebas/navegador/entorno/oidc-editor.spec.ts y oidc-lector.spec.ts, la sesión del
// servidor del editor y del lector; oidc-componentes.spec.ts, los componentes de MAE por el lector;
// oidc-vinculada.spec.ts, el contrato del demonio sin navegador), de una en una: los dos navegadores
// entran con los mismos usuarios, authentik no acepta dos veces el mismo código TOTP, y la tabla de
// vinculaciones del demonio es una. Sin ella, todo lo demás, sin esas pruebas (las páginas entran con
// los tokens de desarrollo).
const oidc = process.env["MAE_WEB_OIDC"] === "1";
const PRUEBAS_OIDC = /\/oidc-(vinculada|lector|componentes|documentos|editor)\.spec\.ts$/;
// Con MAE_WEB_FLUJOS=1 además (npm run test:flujos), solo los flujos de uso (ADR-0021,
// pruebas/navegador/entorno/flujos/): entran con OIDC como las de arriba, de uno en uno.
const flujos = oidc && process.env["MAE_WEB_FLUJOS"] === "1";
const PRUEBAS_FLUJOS = /\/flujos\/[^/]+\.spec\.ts$/;

export default defineConfig({
  testDir: entorno ? "pruebas/navegador/entorno" : "pruebas/navegador",
  ...(entorno
    ? flujos
      ? { testMatch: PRUEBAS_FLUJOS }
      : oidc
        ? { testMatch: PRUEBAS_OIDC }
        : { testIgnore: [PRUEBAS_OIDC, PRUEBAS_FLUJOS] }
    : { testIgnore: "entorno/**" }),
  fullyParallel: !oidc,
  // Los navegadores a la vez, de lo que tiene el trabajo (núcleos y memoria), no de la máquina:
  // desarrollo/recursos.ts. --workers lo cambia. Con OIDC, de uno en uno (arriba).
  workers: oidc ? 1 : trabajadoresPlaywright(),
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
