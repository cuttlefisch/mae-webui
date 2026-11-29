// SPDX-License-Identifier: GPL-3.0-or-later
// El catálogo de las ayudas de lectura (src/editor/textos-ampliar.ts): los dos idiomas, con los mismos
// textos y ninguno vacío (como el de las plantas, idioma.test.ts).
import { describe, expect, it } from "vitest";
import { READING_AIDS_TEXT } from "../../src/editor/textos-ampliar.ts";

const claves = (o: object): string[] =>
  Object.entries(o).flatMap(([k, v]: [string, unknown]) =>
    typeof v === "object" && v !== null ? claves(v).map((c) => `${k}.${c}`) : [k],
  );
const vacios = (o: object): string[] =>
  Object.entries(o).flatMap(([k, v]: [string, unknown]) =>
    typeof v === "string"
      ? v.trim() === ""
        ? [k]
        : []
      : typeof v === "function"
        ? String((v as (s: string) => unknown)("x")).trim() === ""
          ? [k]
          : []
        : typeof v === "object" && v
          ? vacios(v)
          : [],
  );

describe("el catálogo de las ayudas de lectura", () => {
  it("los dos idiomas tienen los mismos textos, y ninguno vacío", () => {
    expect(claves(READING_AIDS_TEXT.en).sort()).toEqual(claves(READING_AIDS_TEXT.es).sort());
    expect(vacios(READING_AIDS_TEXT.en)).toEqual([]);
    expect(vacios(READING_AIDS_TEXT.es)).toEqual([]);
  });
  it("los botones del diálogo, como en el sitio (inglés por omisión)", () => {
    expect(READING_AIDS_TEXT.en.fit).toBe("Fit");
    expect(READING_AIDS_TEXT.es.fit).toBe("Ajustar");
    expect(READING_AIDS_TEXT.en.actualSize).toBe("100 %");
    expect(READING_AIDS_TEXT.en.close).toBe("Close");
    expect(READING_AIDS_TEXT.es.close).toBe("Cerrar");
    // El nombre accesible empieza por lo que se ve (WCAG 2.5.3) y dice qué diagrama.
    expect(READING_AIDS_TEXT.en.expandDiagram("G").startsWith(READING_AIDS_TEXT.en.expand)).toBe(
      true,
    );
    expect(READING_AIDS_TEXT.es.expandDiagram("G").startsWith(READING_AIDS_TEXT.es.expand)).toBe(
      true,
    );
  });
});
