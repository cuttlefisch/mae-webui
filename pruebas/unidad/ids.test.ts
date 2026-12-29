// SPDX-License-Identifier: GPL-3.0-or-later
// src/comun/ids.ts: lo que admite y lo que no cada forma de identificador, una vez para todos los que
// la miran.
import { describe, expect, it } from "vitest";
import {
  esHuella,
  esIdentificadorMae,
  esIdNodo,
  esKbId,
  PATRON_KB_ID,
} from "../../src/comun/ids.ts";

describe("esKbId", () => {
  it("minúsculas, cifras y «-» (no al principio), de 1 a 63", () => {
    for (const kb of ["k", "0", "kb-espejo", "a-", "a".repeat(63)])
      expect(esKbId(kb), kb).toBe(true);
    for (const kb of ["", "-a", "A", "a_b", "a.", "a b", "a/b", "ñ", "a\n", "a".repeat(64)])
      expect(esKbId(kb), JSON.stringify(kb)).toBe(false);
  });
  it("PATRON_KB_ID es la misma forma, sin anclas", () => {
    const ruta = new RegExp(`^/${PATRON_KB_ID}/$`);
    expect(ruta.test("/kb-1/")).toBe(true);
    expect(ruta.test("/Kb/")).toBe(false);
  });
});

describe("esIdNodo: valid_id de MAE, hasta 512 bytes", () => {
  it("admite lo que llevan los id de MAE, también los reservados como página", () => {
    for (const id of [
      "8d25f512-a46f-4fa8-9cbc-5f4c1e724a90",
      "kb:titulo/uno",
      "a+b@c#d%e?",
      "ñandú",
      "a\u200Db",
      ".a",
      "site",
      "tags",
    ])
      expect(esIdNodo(id), id).toBe(true);
  });
  it("no: lo que no es texto, vacío, todo puntos, controles, espacios, dirección o U+FEFF", () => {
    for (const v of [
      null,
      undefined,
      1,
      ["a"],
      "",
      ".",
      "..",
      "....",
      "a\nb",
      "a\u0000",
      "a\u007F",
      "a b",
      "a\u00A0b",
      "a\u2028b",
      "a\u061C",
      "a\u200E",
      "a\u200F",
      "a\u202A",
      "a\u202E",
      "a\u2066",
      "a\u2069",
      "a\uFEFF",
    ])
      expect(esIdNodo(v), JSON.stringify(v)).toBe(false);
  });
  it("512 bytes sí, 513 no (bytes, no caracteres)", () => {
    expect(esIdNodo("x".repeat(512))).toBe(true);
    expect(esIdNodo("x".repeat(513))).toBe(false);
    expect(esIdNodo("é".repeat(256))).toBe(true);
    expect(esIdNodo("é".repeat(256) + "a")).toBe(false);
  });
});

describe("esIdentificadorMae", () => {
  it("una minúscula y hasta 63 minúsculas, cifras o «_»", () => {
    for (const t of ["a", "group_required", "http_401", "a".repeat(64)])
      expect(esIdentificadorMae(t), t).toBe(true);
    for (const t of ["", "1a", "_a", "A", "a-b", "a b", "a\n", "texto libre", "a".repeat(65)])
      expect(esIdentificadorMae(t), JSON.stringify(t)).toBe(false);
  });
});

describe("esHuella", () => {
  it("«SHA256:» y 43 de base64 sin relleno", () => {
    expect(esHuella(`SHA256:${"A".repeat(43)}`)).toBe(true);
    expect(esHuella(`SHA256:${"a0+/".repeat(10)}abc`)).toBe(true);
    for (const h of [
      "",
      "A".repeat(43),
      `sha256:${"A".repeat(43)}`,
      `SHA256:${"A".repeat(42)}`,
      `SHA256:${"A".repeat(44)}`,
      `SHA256:${"A".repeat(43)}=`,
      `SHA256:${"-".repeat(43)}`,
      `SHA256:${"A".repeat(43)}\n`,
      ` SHA256:${"A".repeat(43)}`,
    ])
      expect(esHuella(h), JSON.stringify(h)).toBe(false);
  });
});
