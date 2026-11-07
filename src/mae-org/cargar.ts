// SPDX-License-Identifier: GPL-3.0-or-later
// Carga de mae-org a partir de los bytes del WASM, comprobando antes su huella: un WASM que no es
// el fijado (una caché vieja, un fichero cambiado, otra versión) no se instancia.
import { instantiate, type MaeOrg } from "mae-org";
import { WASM_SHA256 } from "./huella";

export class HuellaIncorrecta extends Error {
  override readonly name = "HuellaIncorrecta";
}

async function sha256(bytes: ArrayBuffer): Promise<string> {
  const resumen = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(resumen), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function cargarMaeOrg(bytes: ArrayBuffer): Promise<MaeOrg> {
  // Se compruebe y se instancie la misma copia: quien pasó los bytes no puede cambiarlos entre las dos
  // cosas.
  const copia = bytes.slice(0);
  const huella = await sha256(copia);
  if (huella !== WASM_SHA256) {
    throw new HuellaIncorrecta(
      `el WASM de mae-org tiene la huella ${huella}, no la fijada ${WASM_SHA256}`,
    );
  }
  return instantiate(copia);
}
