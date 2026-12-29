// SPDX-License-Identifier: GPL-3.0-or-later
// El papel en la KB y lo que la carcasa enseña según él (src/editor/papel-kb.ts): «New page» y la
// clave de la cabecera, no a quien solo lee; a quien edita, como siempre.
import { describe, expect, it } from "vitest";
import {
  keyControlShown,
  newPageShown,
  ownsKb,
  policyShown,
  writesKb,
} from "../../src/editor/papel-kb.ts";

const kbs = [
  { kb_id: "calidad", role: "viewer" },
  { kb_id: "procesos", role: "editor" },
  { kb_id: "propia", role: "owner" },
];

describe("writesKb", () => {
  it("owner y editor escriben; viewer no; sin la KB en la lista, no; sin lista, no se sabe", () => {
    expect(writesKb(kbs, "propia")).toBe(true);
    expect(writesKb(kbs, "procesos")).toBe(true);
    expect(writesKb(kbs, "calidad")).toBe(false);
    expect(writesKb(kbs, "otra")).toBe(false);
    expect(writesKb([], "calidad")).toBe(false);
    expect(writesKb(undefined, "calidad")).toBeUndefined();
  });
});

describe("newPageShown", () => {
  it("con la sesión del servidor, solo a quien se sabe que escribe (hasta saberlo, no)", () => {
    expect(newPageShown(true, true)).toBe(true);
    expect(newPageShown(true, false)).toBe(false);
    expect(newPageShown(true, undefined)).toBe(false);
  });
  it("sin ella (los tokens de desarrollo), sale: no hay papel que mirar", () => {
    for (const w of [true, false, undefined]) expect(newPageShown(false, w)).toBe(true);
  });
});

describe("ownsKb y policyShown", () => {
  const kbs = [
    { kb_id: "propia", role: "owner" },
    { kb_id: "editada", role: "editor" },
    { kb_id: "leida", role: "viewer" },
  ];
  it("propietario solo con el papel owner; sin lista, no se sabe", () => {
    expect(ownsKb(kbs, "propia")).toBe(true);
    expect(ownsKb(kbs, "editada")).toBe(false);
    expect(ownsKb(kbs, "leida")).toBe(false);
    expect(ownsKb(kbs, "otra")).toBe(false);
    expect(ownsKb(undefined, "propia")).toBeUndefined();
  });
  it("la política, con la sesión del servidor, solo al propietario (hasta saberlo, no)", () => {
    expect(policyShown(true, true)).toBe(true);
    expect(policyShown(true, false)).toBe(false);
    expect(policyShown(true, undefined)).toBe(false);
  });
  it("sin ella (los tokens de desarrollo), sale", () => {
    for (const o of [true, false, undefined]) expect(policyShown(false, o)).toBe(true);
  });
});

describe("keyControlShown", () => {
  it("a quien edita, como antes: donde se firma o aún no se sabe", () => {
    for (const w of [true, undefined]) {
      expect(keyControlShown(true, w)).toBe(true);
      expect(keyControlShown(undefined, w)).toBe(true);
      expect(keyControlShown(false, w)).toBe(false);
    }
  });
  it("a quien se sabe que solo lee, nunca, firme o no la KB", () => {
    for (const s of [true, false, undefined]) expect(keyControlShown(s, false)).toBe(false);
  });
});
