// SPDX-License-Identifier: GPL-3.0-or-later
// Carga de mae-org a partir de los bytes del WASM, comprobando antes su huella: un WASM que no es
// el fijado (una caché vieja, un fichero cambiado, otra versión) no se instancia.
import { instantiate, type MaeOrg } from "mae-org";
import { checkWasmDigest, HuellaIncorrecta } from "../comun/huella-wasm.ts";
import { WASM_SHA256 } from "./huella";

export { HuellaIncorrecta };

export async function cargarMaeOrg(bytes: ArrayBuffer): Promise<MaeOrg> {
  // Se compruebe y se instancie la misma copia: quien pasó los bytes no puede cambiarlos entre las dos
  // cosas.
  const copia = bytes.slice(0);
  await checkWasmDigest(copia, WASM_SHA256, "mae-org");
  return instantiate(copia);
}
