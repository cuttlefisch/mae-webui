// SPDX-License-Identifier: GPL-3.0-or-later
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkWasmDigest, HuellaIncorrecta } from "../../src/comun/huella-wasm.ts";
import * as cryptoLoader from "../../src/mae-crypto/cargar.ts";
import { WASM_SHA256 as CRYPTO_SHA256 } from "../../src/mae-crypto/huella.ts";
import * as orgLoader from "../../src/mae-org/cargar";
import { WASM_SHA256 as ORG_SHA256 } from "../../src/mae-org/huella";

const bytes = new TextEncoder().encode("unos bytes cualesquiera");
const expected = createHash("sha256").update(bytes).digest("hex");

describe("la comprobación de huella compartida (src/comun/huella-wasm.ts)", () => {
  it("acepta los bytes de la huella fijada", async () => {
    await expect(checkWasmDigest(bytes.buffer, expected, "x")).resolves.toBeUndefined();
  });

  it("rechaza unos bytes cambiados, diciendo las dos huellas", async () => {
    const altered = bytes.slice();
    altered[0] = (altered[0] ?? 0) ^ 1;
    const actual = createHash("sha256").update(altered).digest("hex");
    const error: unknown = await checkWasmDigest(altered.buffer, expected, "x").catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HuellaIncorrecta);
    expect(error).toMatchObject({
      name: "HuellaIncorrecta",
      message: `el WASM de x tiene la huella ${actual}, no la fijada ${expected}`,
    });
  });

  it("los dos cargadores lanzan esa misma clase", async () => {
    expect(orgLoader.HuellaIncorrecta).toBe(HuellaIncorrecta);
    expect(cryptoLoader.HuellaIncorrecta).toBe(HuellaIncorrecta);
    const actual = createHash("sha256").update(bytes).digest("hex");
    for (const [load, name, pinned] of [
      [orgLoader.cargarMaeOrg, "mae-org", ORG_SHA256],
      [cryptoLoader.cargarMaeCrypto, "mae-crypto", CRYPTO_SHA256],
    ] as const) {
      const error: unknown = await load(bytes.slice().buffer).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(HuellaIncorrecta);
      expect(error).toMatchObject({
        message: `el WASM de ${name} tiene la huella ${actual}, no la fijada ${pinned}`,
      });
    }
  });
});
