// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que dice el editor de la clave (src/editor/textos-clave.ts): qué parece una copia (antes de
// mandarla a abrir) y el mensaje de una copia de otra clave.
import { describe, expect, it } from "vitest";
import {
  huellaCorta,
  KEY_TEXT,
  pareceCopia,
  textoOtraCuenta,
} from "../../src/editor/textos-clave.ts";

describe("pareceCopia", () => {
  it("el sobre v1 de mae-crypto, sí; una clave PGP, otro JSON o una versión desconocida, no", () => {
    const sobre = { v: 1, fingerprint: "SHA256:abc", kdf: "argon2id", ct: "x" };
    expect(pareceCopia(JSON.stringify(sobre))).toBe(true);
    expect(pareceCopia("-----BEGIN PGP " + "PRIVATE " + "KEY BLOCK-----\n…")).toBe(false);
    expect(pareceCopia(JSON.stringify({ ...sobre, v: 2 }))).toBe(false);
    expect(pareceCopia(JSON.stringify({ v: 1 }))).toBe(false);
    expect(pareceCopia(JSON.stringify([sobre]))).toBe(false);
    expect(pareceCopia("null")).toBe(false);
    expect(pareceCopia("")).toBe(false);
  });
});

describe("textoOtraCuenta", () => {
  const copia = "SHA256:" + "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const vinculada = "SHA256:" + "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
  it("empieza por el mensaje de siempre y dice las dos huellas, cortas, y qué hacer", () => {
    const t = textoOtraCuenta("No es la tuya.", copia, vinculada);
    expect(t.startsWith("No es la tuya. ")).toBe(true);
    expect(t).toContain(huellaCorta(copia));
    expect(t).toContain(huellaCorta(vinculada));
    // Qué hacer: quien administra mae-web la desvincula (en el idioma por omisión, el inglés).
    expect(t).toContain(KEY_TEXT.en.otraCuenta(huellaCorta(copia), huellaCorta(vinculada)));
    expect(t).toContain("unbind");
  });
  it("sin la vinculada aún (la conexión no ha empezado), lo dice", () => {
    const t = textoOtraCuenta("No es la tuya.", copia, undefined);
    expect(t).toContain(KEY_TEXT.en.otraCuentaSinVinculada);
    expect(t).not.toContain(huellaCorta(copia));
  });
  it("la huella corta: 15 caracteres y puntos suspensivos; una corta, entera", () => {
    expect(huellaCorta(copia)).toBe("SHA256:AAAAAAAA…");
    expect(huellaCorta("SHA256:x")).toBe("SHA256:x");
  });
});
