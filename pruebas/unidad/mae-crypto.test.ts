// SPDX-License-Identifier: GPL-3.0-or-later
// mae-crypto, el WASM de vendor/mae-crypto/ (la criptografía de MAE para el navegador): que los
// bytes son los que fija vendor/mae-crypto/fijado.env, la huella canónica de la etiqueta, y que el
// módulo, cargado con su cargador, es esa versión y cumple lo que la página de claves va a usar de
// él. Que esos bytes salen de la etiqueta lo comprueba scripts/construir-mae-crypto.sh, compilándolos
// otra vez (vendor/mae-crypto/PROCEDENCIA.org).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { instantiate, MaeCryptoError } from "mae-crypto";

const fijado = readFileSync(new URL("../../vendor/mae-crypto/fijado.env", import.meta.url), "utf8");
const campo = (nombre: string): string | undefined =>
  new RegExp(`^${nombre}=(.+)$`, "m").exec(fijado)?.[1];

// Sin cargarlos: así la prueba de la huella falla con su aserción en vez de impedir que el fichero
// se importe.
function bytesWasm(): Uint8Array {
  return new Uint8Array(
    readFileSync(new URL("../../vendor/mae-crypto/mae_crypto_wasm.wasm", import.meta.url)),
  );
}

describe("mae-crypto (vendor/mae-crypto)", () => {
  it("el WASM tiene los bytes y la huella de vendor/mae-crypto/fijado.env", () => {
    const bytes = bytesWasm();
    expect(String(bytes.byteLength)).toBe(campo("WASM_BYTES"));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(campo("WASM_SHA256"));
  });

  it("cargado con su cargador, es la versión de la etiqueta fijada", () => {
    const m = instantiate(bytesWasm());
    try {
      const v = m.version();
      expect(`mae-crypto-v${v.version}`).toBe(campo("ETIQUETA"));
      expect(v.backup_version).toBe(1);
      expect(v.challenge_domain).toBe("mae-identity-binding-v1");
    } finally {
      m.dispose();
    }
  });

  it("la huella de una clave nueva es SHA256: y la SHA-256 de su clave pública en base64 sin relleno, la del demonio; y una clave olvidada ya no está", () => {
    const m = instantiate(bytesWasm());
    try {
      const k = m.generate();
      const publica = Buffer.from(k.public_key, "base64");
      expect(publica.byteLength).toBe(32);
      const esperada =
        "SHA256:" + createHash("sha256").update(publica).digest("base64").replace(/=+$/, "");
      expect(k.fingerprint).toBe(esperada);
      expect(m.fingerprint(k.public_key)).toBe(esperada);
      expect(m.forget(k.key)).toBe(true);
      expect(() => m.keyInfo(k.key)).toThrow(MaeCryptoError);
    } finally {
      m.dispose();
    }
  });
});
