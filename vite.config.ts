// SPDX-License-Identifier: GPL-3.0-or-later
// Vite sirve la página de pruebas del navegador (pruebas/navegador/) y resuelve "mae-org" y
// "mae-crypto" a los cargadores que lleva vendor/. Vitest usa esta misma configuración. Al servir, lleva el
// transporte C al demonio del entorno por el mismo origen (desarrollo/pasarela-c.ts): /mae/ws,
// /mae/ws/ticket y los tokens de desarrollo.
import { fileURLToPath } from "node:url";
import { defineConfig, type ViteUserConfig as UserConfig } from "vitest/config";
import { pasarelaC } from "./desarrollo/pasarela-c.ts";
import { rutasEditor } from "./desarrollo/rutas-editor.ts";
import { trabajadoresVitest } from "./desarrollo/recursos.ts";
import { desdeEntorno } from "./src/editor/identidad.ts";

// El puerto se puede cambiar (MAE_WEB_PUERTO) para que dos copias del repositorio, por ejemplo las de
// los mutantes, no choquen.
const puerto = Number(process.env["MAE_WEB_PUERTO"] ?? "5179");
const maeOrg = fileURLToPath(new URL("./vendor/mae-org/mae-org.mjs", import.meta.url));
const maeCrypto = fileURLToPath(new URL("./vendor/mae-crypto/mae-crypto.mjs", import.meta.url));
// La caché de Vite, en otro sitio si se pide (MAE_WEB_VITE_CACHE): las copias de los mutantes
// enlazan el node_modules de la copia de trabajo, y en node_modules/.vite, la de varias a la vez,
// cada una con otra raíz, se pisarían. Sin la variable, la de siempre.
const cacheVite = process.env["MAE_WEB_VITE_CACHE"];

// Las pruebas contra el demonio de verdad, solo contra uno de usar y tirar (scripts/entorno.sh
// pruebas, que pone MAE_WEB_DEMONIO_EFIMERO): el de desarrollo guarda todas las KB de prueba y se
// vuelve lento, y las esperas de las pruebas dejarían de ser fiables.
if (process.env["MAE_WEB_ENTORNO"] === "1" && process.env["MAE_WEB_DEMONIO_EFIMERO"] !== "1") {
  throw new Error(
    "las pruebas del entorno van con `npm run test:entorno` (scripts/entorno.sh pruebas)",
  );
}

// De dónde saca el SharedWorker los tokens (src/editor/identidad.ts): del servidor con
// MAE_WEB_IDENTIDAD=servidor (el token no llega al navegador); sin ella, los tokens de desarrollo del
// propio Vite. El editor no tiene OIDC propio: MAE_WEB_OIDC_* es un error. Una construcción, solo con
// el servidor: nunca sale una aplicación que entre con los tokens de desarrollo, ni que lo elija por
// la URL.
const identidad = desdeEntorno(process.env);

export default defineConfig(({ command }) => {
  // Una construcción, solo para el servidor (el servidor la sirve: estaticos.ts): nunca los tokens de
  // desarrollo.
  if (command === "build" && identidad.tipo !== "servidor") {
    throw new Error(`construir solo con MAE_WEB_IDENTIDAD=servidor (no «${identidad.tipo}»)`);
  }
  return configuracion;
});

const configuracion = {
  ...(cacheVite ? { cacheDir: cacheVite } : {}),
  define: {
    __MAE_WEB_IDENTIDAD__: JSON.stringify(identidad),
    // El origen del servicio de lectura, para «Ver» en el editor (vacío: sin enlace).
    __MAE_WEB_LECTOR__: JSON.stringify(process.env["MAE_WEB_LECTOR_URL"] ?? ""),
    // La versión, para el pie de la columna izquierda (la imagen la pasa: Dockerfile).
    __MAE_WEB_VERSION__: JSON.stringify(process.env["MAE_WEB_VERSION"] ?? "desarrollo"),
  },
  resolve: { alias: { "mae-org": maeOrg, "mae-crypto": maeCrypto } },
  plugins: [rutasEditor(), pasarelaC()],
  // El guion de antes de pintar de MAE (vendor/mae-sitio/PROCEDENCIA.org): un guion clásico que se
  // sirve tal cual en /prepaint.js, sin pasar por el empaquetador.
  publicDir: "vendor/mae-sitio/publico",
  worker: { format: "es" },
  // La construcción del editor (npm run construir:editor), que sirve el servidor (src/servicio/bff/
  // estaticos.ts): sus dos páginas, la carcasa y la de la clave, que el servidor da en las rutas del
  // editor (ADR-0020), y lo demás en /assets/ con su huella en el nombre.
  build: {
    outDir: "dist-editor",
    emptyOutDir: true,
    rolldownOptions: {
      input: {
        app: fileURLToPath(new URL("./src/editor/app.html", import.meta.url)),
        clave: fileURLToPath(new URL("./src/editor/clave.html", import.meta.url)),
      },
    },
  },
  // Lo de .cache (el almacén de lectura reescribe su estado cada segundo; la fuente de MAE) no se vigila.
  server: {
    host: "127.0.0.1",
    port: puerto,
    strictPort: true,
    watch: { ignored: ["**/.cache/**"] },
  },
  // Las pruebas de pruebas/entorno/ van contra el demonio de verdad: solo con
  // `npm run test:entorno`, que arranca uno de usar y tirar.
  // Contra el demonio de verdad, con las pruebas en paralelo, un saludo TLS o una petición pueden
  // tardar segundos (medido contra el de desarrollo cargado de KB: 4,7 s un saludo, 2 s un ping):
  // los 5 s de omisión darían fallos que no son de la prueba, y un mutante "muerto" por un plazo no
  // prueba nada. Los 60 s son un tope contra cuelgues, no lo que se espera que tarde.
  test: {
    // Los procesos de Vitest, de los núcleos del trabajo (desarrollo/recursos.ts); --maxWorkers lo
    // cambia.
    maxWorkers: trabajadoresVitest(),
    include:
      process.env["MAE_WEB_ENTORNO"] === "1"
        ? ["pruebas/entorno/**/*.test.ts"]
        : ["pruebas/unidad/**/*.test.ts"],
    // Los casos de cada propiedad de fast-check (FC_VECES) y su semilla (FC_SEED), para todas:
    // pruebas/comun/casos.ts.
    setupFiles: ["pruebas/comun/casos.ts"],
    // Con FC_VECES, cada propiedad saca n veces más casos y tarda n veces más: el plazo de una prueba
    // (un tope contra cuelgues, no una medida de rapidez) crece igual. Sin FC_VECES, el de siempre.
    // 20 s por cada vez: con FC_VECES=5 (la puerta), 100 s. Medido sin carga: la más lenta,
    // 6,3 s (bff-registro, «ni la cookie…»); la pasada entera, 28 s. Con 5 s por vez (25 s) cayó por
    // plazo con la máquina llena por otra ejecución (la unidad, 251 s). Un cuelgue de verdad sigue
    // fallando.
    ...(process.env["FC_VECES"] !== undefined && process.env["MAE_WEB_ENTORNO"] !== "1"
      ? { testTimeout: 20_000 * Math.max(1, Math.floor(Number(process.env["FC_VECES"])) || 1) }
      : {}),
    ...(process.env["MAE_WEB_ENTORNO"] === "1" ? { testTimeout: 60_000, hookTimeout: 60_000 } : {}),
  },
} satisfies UserConfig;
