// SPDX-License-Identifier: GPL-3.0-or-later
// La huella de un WASM antes de instanciarlo: lo comparten los cargadores de mae-org y de mae-crypto
// (src/mae-org/cargar.ts, src/mae-crypto/cargar.ts), con una sola clase de error para los dos.

export class HuellaIncorrecta extends Error {
  override readonly name = "HuellaIncorrecta";
}

async function sha256(bytes: ArrayBuffer): Promise<string> {
  const resumen = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(resumen), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Lanza HuellaIncorrecta si el SHA-256 de `bytes` (hexadecimal, en minúsculas) no es `expected`.
 * `moduleName` solo sale en el mensaje. Quien llama instancia los mismos bytes que pasa aquí: una
 * copia suya, que nadie más pueda cambiar entre las dos cosas.
 */
export async function checkWasmDigest(
  bytes: ArrayBuffer,
  expected: string,
  moduleName: string,
): Promise<void> {
  const digest = await sha256(bytes);
  if (digest !== expected) {
    throw new HuellaIncorrecta(
      `el WASM de ${moduleName} tiene la huella ${digest}, no la fijada ${expected}`,
    );
  }
}
