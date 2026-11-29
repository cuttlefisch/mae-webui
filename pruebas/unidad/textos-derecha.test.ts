// SPDX-License-Identifier: GPL-3.0-or-later
// El catálogo de la columna derecha de una página (src/editor/textos-derecha.ts): los dos idiomas, con
// los mismos textos y ninguno vacío (como el de las plantas, idioma.test.ts).
import { describe, expect, it } from "vitest";
import { RIGHT_TEXT } from "../../src/editor/textos-derecha.ts";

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
        ? String((v as (n: number) => unknown)(3)).trim() === ""
          ? [k]
          : []
        : typeof v === "object" && v
          ? vacios(v)
          : [],
  );

describe("el catálogo de la columna derecha", () => {
  it("los dos idiomas tienen los mismos textos, y ninguno vacío", () => {
    expect(claves(RIGHT_TEXT.en).sort()).toEqual(claves(RIGHT_TEXT.es).sort());
    expect(vacios(RIGHT_TEXT.en)).toEqual([]);
    expect(vacios(RIGHT_TEXT.es)).toEqual([]);
  });
  it("los de la vista, como se piden (inglés por omisión)", () => {
    expect(RIGHT_TEXT.en.graph).toBe("Graph");
    expect(RIGHT_TEXT.es.graph).toBe("Grafo");
    expect(RIGHT_TEXT.en.backlinks).toBe("Backlinks");
    expect(RIGHT_TEXT.es.backlinks).toBe("Retroenlaces");
    expect(RIGHT_TEXT.en.noBacklinks).toBe("No page links here yet.");
    expect(RIGHT_TEXT.en.properties).toBe("Properties");
    expect(RIGHT_TEXT.es.properties).toBe("Propiedades");
    expect(RIGHT_TEXT.en.truncated).toBe(
      "Showing part of the links: the KB has more than MAE returns in one read.",
    );
    expect(RIGHT_TEXT.en.readFailed("")).not.toContain("()");
  });
});
