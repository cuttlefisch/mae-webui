// SPDX-License-Identifier: GPL-3.0-or-later
// El almacén del navegador (src/editor/almacen-navegador.ts): ninguna ayuda lanza, aunque acceder,
// leer, escribir o borrar fallen.
import { describe, expect, it } from "vitest";
import {
  readStorage,
  removeStorage,
  storageOrNone,
  writeStorage,
} from "../../src/editor/almacen-navegador.ts";

const lanza = (name: string) => (): never => {
  throw new DOMException("no", name);
};
const roto = {
  getItem: lanza("SecurityError"),
  setItem: lanza("QuotaExceededError"),
  removeItem: lanza("SecurityError"),
};

describe("storageOrNone", () => {
  it("da el almacén; si no lo hay o acceder lanza, undefined", () => {
    expect(storageOrNone(() => roto)).toBe(roto);
    expect(storageOrNone<Storage>(() => undefined)).toBeUndefined();
    expect(storageOrNone<Storage>(lanza("SecurityError"))).toBeUndefined();
  });
});

describe("readStorage", () => {
  it("da lo guardado, también el texto vacío", () => {
    expect(readStorage({ getItem: () => "x" }, "k")).toBe("x");
    expect(readStorage({ getItem: () => "" }, "k")).toBe("");
  });

  it("sin nada guardado, sin almacén o si getItem lanza, null", () => {
    expect(readStorage({ getItem: () => null }, "k")).toBeNull();
    expect(readStorage(undefined, "k")).toBeNull();
    expect(readStorage(roto, "k")).toBeNull();
  });
});

describe("writeStorage y removeStorage", () => {
  it("escriben y borran la clave pedida, y dicen que sí", () => {
    const m = new Map<string, string>();
    const s = {
      setItem: (k: string, v: string) => {
        m.set(k, v);
      },
      removeItem: (k: string) => {
        m.delete(k);
      },
    };
    expect(writeStorage(s, "k", "v")).toBe(true);
    expect([...m]).toEqual([["k", "v"]]);
    expect(removeStorage(s, "k")).toBe(true);
    expect(m.size).toBe(0);
  });

  it("sin almacén, false", () => {
    expect(writeStorage(undefined, "k", "v")).toBe(false);
    expect(removeStorage(undefined, "k")).toBe(false);
  });

  it("si setItem (lleno) o removeItem lanzan, false y sin error", () => {
    expect(writeStorage(roto, "k", "v")).toBe(false);
    expect(removeStorage(roto, "k")).toBe(false);
  });
});
