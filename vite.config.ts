// SPDX-License-Identifier: GPL-3.0-or-later
// Vite sirve la página de pruebas del navegador (pruebas/navegador/) y resuelve "mae-org" al
// cargador que lleva vendor/mae-org/. Vitest usa esta misma configuración.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// El puerto se puede cambiar (MAE_WEB_PUERTO) para que dos copias del repositorio, por ejemplo las de
// los mutantes, no choquen.
const puerto = Number(process.env["MAE_WEB_PUERTO"] ?? "5179");
const maeOrg = fileURLToPath(new URL("./vendor/mae-org/mae-org.mjs", import.meta.url));

export default defineConfig({
  resolve: { alias: { "mae-org": maeOrg } },
  worker: { format: "es" },
  server: { host: "127.0.0.1", port: puerto, strictPort: true },
  test: { include: ["pruebas/unidad/**/*.test.ts"] },
});
