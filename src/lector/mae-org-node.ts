// SPDX-License-Identifier: GPL-3.0-or-later
// mae-org en Node (el almacén de lectura), con la misma comprobación de huella que en el navegador
// (src/mae-org/cargar.ts): un WASM que no es el fijado no se instancia. En Node no está el alias
// "mae-org" de Vite: el cargador se importa por su ruta.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type * as ModuloMaeOrg from "mae-org";
import { WASM_SHA256 } from "../mae-org/huella.ts";

const VENDOR = new URL("../../vendor/mae-org/", import.meta.url);

export async function cargarMaeOrgNode(): Promise<ModuloMaeOrg.MaeOrg> {
  const bytes = readFileSync(new URL("mae_org_wasm.wasm", VENDOR));
  const huella = createHash("sha256").update(bytes).digest("hex");
  if (huella !== WASM_SHA256) {
    throw new Error(`el WASM de mae-org tiene la huella ${huella}, no la fijada ${WASM_SHA256}`);
  }
  const modulo = (await import(new URL("mae-org.mjs", VENDOR).href)) as typeof ModuloMaeOrg;
  return modulo.instantiate(bytes);
}
