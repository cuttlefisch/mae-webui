// SPDX-License-Identifier: GPL-3.0-or-later
// Los bytes del WASM de vendor/, los mismos que carga el navegador. Sin cargarlos: así una prueba de
// la huella puede fallar con su aserción en vez de impedir que el fichero se importe.
import { readFileSync } from "node:fs";

export function bytesWasm(): ArrayBuffer {
  const b = readFileSync(new URL("../../vendor/mae-org/mae_org_wasm.wasm", import.meta.url));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}
