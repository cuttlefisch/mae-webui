// SPDX-License-Identifier: GPL-3.0-or-later
// El catálogo de la cabecera (src/editor/textos-cabecera.ts): los dos idiomas con los mismos textos, y
// ninguno vacío (tampoco lo que dicen las funciones).
import { describe, expect, it } from "vitest";
import { HEADER_TEXT } from "../../src/editor/textos-cabecera.ts";

const claves = (o: object): string[] =>
  Object.entries(o).flatMap(([k, v]: [string, unknown]) =>
    typeof v === "object" && v !== null ? claves(v).map((c) => `${k}.${c}`) : [k],
  );

const vacios = (o: object): string[] =>
  Object.entries(o).flatMap(([k, v]: [string, unknown]) => {
    if (typeof v === "string") return v.trim() === "" ? [k] : [];
    if (typeof v === "function") {
      const dicho = (v as (n: number) => unknown)(3);
      return typeof dicho === "string" && dicho.includes("3") ? [] : [k];
    }
    return typeof v === "object" && v !== null ? vacios(v).map((c) => `${k}.${c}`) : [];
  });

describe("el catálogo de la cabecera", () => {
  it("los dos idiomas tienen los mismos textos", () => {
    expect(claves(HEADER_TEXT.en).sort()).toEqual(claves(HEADER_TEXT.es).sort());
  });
  it("ninguno vacío, y las funciones dicen su número", () => {
    expect(vacios(HEADER_TEXT.en)).toEqual([]);
    expect(vacios(HEADER_TEXT.es)).toEqual([]);
  });
  it("el inglés no se quedó con el español (salvo lo que es igual en los dos)", () => {
    const iguales = claves(HEADER_TEXT.en).filter((k) => {
      const de = (o: object) =>
        k.split(".").reduce<unknown>((v, p) => (v as Record<string, unknown>)[p], o);
      const a = de(HEADER_TEXT.en);
      return typeof a === "string" && a === de(HEADER_TEXT.es);
    });
    expect(iguales).toEqual([]);
  });
});
