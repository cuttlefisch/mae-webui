// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que dice el editor de la clave (src/editor/textos-clave.ts): qué parece una copia (antes de
// mandarla a abrir) y el mensaje de una copia de otra clave.
import { describe, expect, it } from "vitest";
import { intentosDeAlta } from "../../src/editor/clave-vista.ts";
import { altaDeEstado } from "../../src/editor/oidc.ts";
import {
  huellaCorta,
  KEY_PAGE_TEXT,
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

describe("la espera del alta en la página de la clave", () => {
  it("intentosDeAlta: los que cubren los minutos del servidor, no uno menos; sin ellos, los de omisión", () => {
    expect(intentosDeAlta(undefined, 10_000, 30)).toBe(30);
    expect(intentosDeAlta(20, 10_000, 30)).toBe(120);
    expect(intentosDeAlta(2, 10_000, 30)).toBe(12);
    // 60 s cada 7 s: 8 se quedan en 56 s; hacen falta 9.
    expect(intentosDeAlta(1, 7_000, 30)).toBe(9);
  });

  it("altaDeEstado: solo de un estado de dentro; uno de fuera o de error (un corte) no borra la espera que se sabía", () => {
    const alta = { esperaMin: 60, contacto: "acceso@empresa.example" };
    expect(altaDeEstado({ estado: "dentro", alta })).toEqual(alta);
    expect(altaDeEstado({ estado: "dentro" })).toEqual({});
    expect(altaDeEstado({ estado: "error", mensaje: "x" })).toBeUndefined();
    expect(altaDeEstado({ estado: "fuera", mensaje: "x" })).toBeUndefined();
  });

  it("un minuto, en singular", () => {
    expect(KEY_PAGE_TEXT.es.waitingStopped(1)).toContain("más de 1 minuto,");
    expect(KEY_PAGE_TEXT.en.waitingStopped(1)).toContain("more than 1 minute has passed");
    expect(KEY_PAGE_TEXT.en.waitingStopped(2)).toContain("more than 2 minutes have passed");
  });

  it("los textos: nunca «el propietario» (el alta la da la sincronización); el buzón y los minutos, si se dan", () => {
    for (const idioma of ["es", "en"] as const) {
      const P = KEY_PAGE_TEXT[idioma];
      const textos = [
        P.waiting("kb-a"),
        P.waiting("kb-a", 20),
        P.waitingStopped(),
        P.waitingStopped(20),
        P.waitingStopped(undefined, "acceso@empresa.example"),
        P.waitingStopped(20, "acceso@empresa.example"),
      ];
      for (const t of textos) expect(t, t).not.toMatch(/owner|propietari/i);
      expect(P.waiting("kb-a", 20), idioma).toContain("20");
      expect(P.waiting("kb-a"), idioma).not.toMatch(/\d/);
      expect(P.waitingStopped(20, "acceso@empresa.example"), idioma).toMatch(
        /20.*acceso@empresa\.example/,
      );
      expect(P.waitingStopped(), idioma).not.toContain("@");
    }
    expect(KEY_PAGE_TEXT.es.waiting("kb-a", 15)).toBe(
      "Tu clave está vinculada. El acceso a kb-a llegará por sí solo en unos minutos (hasta 15); esta página lo comprueba sola.",
    );
    expect(KEY_PAGE_TEXT.es.waitingStopped(20, "it@empresa.example")).toBe(
      "Sigue sin acceso. Si han pasado más de 20 minutos, escribe a it@empresa.example con el enlace y pide que revisen tus grupos.",
    );
    // Sin buzón, la misma petición (que revisen los grupos), a quien envió el enlace.
    expect(KEY_PAGE_TEXT.es.waitingStopped(20)).toBe(
      "Sigue sin acceso. Si han pasado más de 20 minutos, pide a quien te envió el enlace que revise tus grupos.",
    );
    expect(KEY_PAGE_TEXT.es.waitingStopped()).toBe(
      "Sigue sin acceso. Pulsa «Comprobar otra vez» dentro de un rato; si sigue igual, pide a quien te envió el enlace que revise tus grupos.",
    );
  });
});
