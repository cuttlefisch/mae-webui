// SPDX-License-Identifier: GPL-3.0-or-later
// La semilla TOTP de la cuenta de prueba del laboratorio (pruebas/lab/lab-env.ts): base32 (RFC 4648) a
// hex, con sus vectores de prueba; y el código, con el de la RFC 6238 (SHA-1, el paso 1).
import { describe, expect, it } from "vitest";
import { codigoTotp } from "../../desarrollo/authentik.ts";
import { base32ToHex } from "../lab/lab-env.ts";

const hex = (s: string) => Buffer.from(s, "latin1").toString("hex");

describe("base32ToHex", () => {
  it("los vectores de la RFC 4648, con y sin relleno, en mayúsculas o minúsculas", () => {
    expect(base32ToHex("MY======")).toBe(hex("f"));
    expect(base32ToHex("MZXQ====")).toBe(hex("fo"));
    expect(base32ToHex("MZXW6===")).toBe(hex("foo"));
    expect(base32ToHex("MZXW6YQ=")).toBe(hex("foob"));
    expect(base32ToHex("MZXW6YTB")).toBe(hex("fooba"));
    expect(base32ToHex("mzxw6ytboi")).toBe(hex("foobar"));
  });
  it("lo que no es base32, error (sin decir qué traía)", () => {
    expect(() => base32ToHex("MZXW6YT1")).toThrow("no es base32");
  });
  it("con codigoTotp, el código de la RFC 6238 (la semilla de 20 bytes, en base32)", () => {
    // "12345678901234567890" en base32; en el paso 1 (T = 59 s) da 94287082 (8 cifras): 287082.
    expect(codigoTotp(base32ToHex("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"), 1)).toBe("287082");
  });
});
