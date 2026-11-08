// SPDX-License-Identifier: GPL-3.0-or-later
// Base64 sin Buffer: el mismo código corre en Node y en el navegador (el SharedWorker del editor).
// atob rechaza lo que no es base64, en vez de saltárselo como Buffer.

export function aBase64(bytes: Uint8Array): string {
  let binario = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binario += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binario);
}

export function deBase64(b64: string): Uint8Array {
  const binario = atob(b64);
  const bytes = new Uint8Array(binario.length);
  for (let i = 0; i < binario.length; i++) bytes[i] = binario.charCodeAt(i);
  return bytes;
}
