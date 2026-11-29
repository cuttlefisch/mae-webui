// SPDX-License-Identifier: GPL-3.0-or-later
// El idioma de la interfaz (src/editor/idioma.ts; la propuesta de idiomas, con el cambio del 29/11): inglés por omisión.
import { describe, expect, it } from "vitest";
import { LANGUAGE_KEY, uiLanguage } from "../../src/editor/idioma.ts";
import { FLOORS_TEXT } from "../../src/editor/textos-plantas.ts";

const guardado = (v: string | null) => ({
  getItem: (k: string) => (k === LANGUAGE_KEY ? v : null),
});

describe("uiLanguage", () => {
  it("sin elección, inglés; con «es» elegido, español; cualquier otra cosa, inglés", () => {
    expect(uiLanguage(guardado(null))).toBe("en");
    expect(uiLanguage(guardado("es"))).toBe("es");
    expect(uiLanguage(guardado("fr"))).toBe("en");
    expect(uiLanguage(undefined)).toBe("en");
  });
  it("si el almacenamiento falla (privado, bloqueado), inglés, sin romper la página", () => {
    const roto = {
      getItem: () => {
        throw new DOMException("bloqueado", "SecurityError");
      },
    };
    expect(uiLanguage(roto)).toBe("en");
  });
});

describe("el catálogo de las plantas", () => {
  it("los dos idiomas tienen los mismos textos, y ninguno vacío", () => {
    const claves = (o: object): string[] =>
      Object.entries(o).flatMap(([k, v]: [string, unknown]) =>
        typeof v === "object" && v !== null ? claves(v).map((c) => `${k}.${c}`) : [k],
      );
    expect(claves(FLOORS_TEXT.en).sort()).toEqual(claves(FLOORS_TEXT.es).sort());
    const vacios = (o: object): string[] =>
      Object.entries(o).flatMap(([k, v]: [string, unknown]) =>
        typeof v === "string"
          ? v.trim() === ""
            ? [k]
            : []
          : typeof v === "object" && v
            ? vacios(v)
            : [],
      );
    expect(vacios(FLOORS_TEXT.en)).toEqual([]);
    expect(vacios(FLOORS_TEXT.es)).toEqual([]);
  });
});
