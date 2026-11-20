// SPDX-License-Identifier: GPL-3.0-or-later
// La referencia de pruebas/unidad/construccion-clave.test.ts: lo que la construcción de la página de la
// clave lleva sin ser de la página (el cargador de mae-crypto, entero, y el SharedWorker del editor).
// Lo que la página añada a eso es lo que se mira.
import { instantiate } from "mae-crypto";
import wasmUrl from "../../vendor/mae-crypto/mae_crypto_wasm.wasm?url";

const trabajador = new SharedWorker(
  new URL("../../src/editor/trabajador-compartido.ts", import.meta.url),
  { type: "module" },
);
Object.assign(globalThis, { instantiate, wasmUrl, trabajador });
