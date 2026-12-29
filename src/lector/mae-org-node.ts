// SPDX-License-Identifier: GPL-3.0-or-later
// mae-org en Node (el almacén de lectura), con la misma comprobación de huella que en el navegador
// (src/comun/huella-wasm.ts, la de src/mae-org/cargar.ts): un WASM que no es el fijado no se instancia.
// Una sola comprobación para los dos. En Node no está el alias
// "mae-org" de Vite: el cargador se importa por su ruta.
import { readFileSync } from "node:fs";
import type * as ModuloMaeOrg from "mae-org";
import { checkWasmDigest } from "../comun/huella-wasm.ts";
import { WASM_SHA256 } from "../mae-org/huella.ts";

const VENDOR = new URL("../../vendor/mae-org/", import.meta.url);

/** `leer`: los bytes del WASM (por omisión, los de vendor/; otros, en las pruebas). */
export async function cargarMaeOrgNode(
  leer: () => Uint8Array = () => readFileSync(new URL("mae_org_wasm.wasm", VENDOR)),
): Promise<ModuloMaeOrg.MaeOrg> {
  // Una copia propia: se comprueban y se instancian los mismos bytes.
  const bytes = new Uint8Array(leer()).buffer;
  await checkWasmDigest(bytes, WASM_SHA256, "mae-org");
  const modulo = (await import(new URL("mae-org.mjs", VENDOR).href)) as typeof ModuloMaeOrg;
  return modulo.instantiate(bytes);
}
