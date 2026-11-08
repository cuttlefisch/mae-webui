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
  // Las pruebas de pruebas/entorno/ van contra el demonio de verdad: solo con
  // `npm run test:entorno`, que arranca uno de usar y tirar.
  // Contra el demonio de verdad, con las pruebas en paralelo, un saludo TLS o una petición pueden
  // tardar segundos (medido: 4,7 s un saludo, 2 s un ping): los 5 s de omisión dan fallos que no
  // son de la prueba, y un mutante "muerto" por un plazo no prueba nada.
  test: {
    include:
      process.env["MAE_WEB_ENTORNO"] === "1"
        ? ["pruebas/entorno/**/*.test.ts"]
        : ["pruebas/unidad/**/*.test.ts"],
    ...(process.env["MAE_WEB_ENTORNO"] === "1" ? { testTimeout: 60_000, hookTimeout: 60_000 } : {}),
  },
});
