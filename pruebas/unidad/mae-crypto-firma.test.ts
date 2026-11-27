// SPDX-License-Identifier: GPL-3.0-or-later
// La firma de una operación de contenido con el mae-crypto que lleva el repositorio (vendor/mae-crypto,
// signOp, la operación 18; ADR-0017, enmienda del 2026-11-21): el vector que fija MAE (en Rust, en la
// comparación nativo contra WASM y en su prueba de JS, shared/crypto-wasm/js/test.mjs), byte a byte.
// Si cambia, el demonio rechazaría lo que firme el editor.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { instantiate, MaeCryptoError } from "mae-crypto";

const WASM = readFileSync(new URL("../../vendor/mae-crypto/mae_crypto_wasm.wasm", import.meta.url));
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

/** El vector de MAE: semilla de 32 bytes 0x5a, kb-alpha, concept:buffer, época "7". */
const OP = {
  kb_id: "kb-alpha",
  node_id: "concept:buffer",
  base_sv: b64(Uint8Array.from([1, 2, 0, 255])),
  epoch: "7",
  update: b64(Uint8Array.from([0, 1, 2, 3, 0, 9])),
  issued_at: 1790000000,
};
const FIRMA =
  "f98071fb0ab87e6107a5e0835b3beadc3aa532bee4de847b6dba6a0b1ba67a6f" +
  "c8ee7c45935c5d3cb25143207acb1c39ab20f620bf16d135782318d049a87702";

describe("signOp del mae-crypto del repositorio", () => {
  const m = instantiate(WASM);
  const k = m.importSeed(b64(new Uint8Array(32).fill(0x5a)));

  it("firma el vector de MAE: la misma firma, el autor es la clave y la época, texto", () => {
    const h = m.signOp({ key: k.key, ...OP });
    expect(Buffer.from(h.sig, "base64").toString("hex")).toBe(FIRMA);
    expect(h.author).toBe(k.fingerprint);
    expect(h).toMatchObject({ epoch: "7", issued_at: 1790000000, base_sv: OP.base_sv });
    // Y la verifica como el demonio; otro nodo, no.
    expect(m.verifyOp({ ...OP, author_pubkey: h.author_pubkey, sig: h.sig })).toBe(true);
    expect(
      m.verifyOp({ ...OP, node_id: "concept:other", author_pubkey: h.author_pubkey, sig: h.sig }),
    ).toBe(false);
  });

  it("la época solo como texto decimal canónico: un número o ceros delante, no", () => {
    for (const epoch of ["007", "-7", "7.0", ""] as const)
      expect(() => m.signOp({ key: k.key, ...OP, epoch }), epoch).toThrow(MaeCryptoError);
    expect(() => m.signOp({ key: k.key, ...OP, epoch: 7 as unknown as string })).toThrow(
      MaeCryptoError,
    );
    // Una época de más de 2^53 (las de después de un cambio de rol), tal cual.
    const grande = "18446744073709551615";
    expect(m.signOp({ key: k.key, ...OP, epoch: grande }).epoch).toBe(grande);
  });

  it("un campo con NUL, o vacío, no se firma", () => {
    expect(() => m.signOp({ key: k.key, ...OP, node_id: "a\u0000b" })).toThrow(MaeCryptoError);
    expect(() => m.signOp({ key: k.key, ...OP, kb_id: "" })).toThrow(MaeCryptoError);
  });
});
