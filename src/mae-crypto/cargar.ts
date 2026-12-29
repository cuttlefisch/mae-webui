// SPDX-License-Identifier: GPL-3.0-or-later
// Carga de mae-crypto a partir de los bytes del WASM, comprobando antes su huella (como mae-org,
// src/mae-org/cargar.ts): un WASM que no es el fijado no se instancia.
//
// Se instancia siempre con el azar del navegador (crypto.getRandomValues, el del cargador): nunca con
// las opciones de prueba del cargador. La construcción de producción no las nombra
// (pruebas/unidad/construccion-clave.test.ts lo comprueba en lo construido).
import { instantiate, type MaeCrypto } from "mae-crypto";
import { checkWasmDigest, HuellaIncorrecta } from "../comun/huella-wasm.ts";
import { WASM_SHA256 } from "./huella.ts";

export { HuellaIncorrecta };

/** Una instancia nueva de mae-crypto, de una copia de `bytes` con la huella fijada. */
export async function cargarMaeCrypto(bytes: ArrayBuffer): Promise<MaeCrypto> {
  // Se compruebe y se instancie la misma copia: quien pasó los bytes no puede cambiarlos entre las dos
  // cosas.
  const copia = bytes.slice(0);
  await checkWasmDigest(copia, WASM_SHA256, "mae-crypto");
  return instantiate(copia);
}
