// SPDX-License-Identifier: GPL-3.0-or-later
// La pila de una página parada (pruebas/flujos/parada.ts): una línea por marco, legible.
import { describe, expect, it } from "vitest";
import { lineasDePila, MARCOS_ANOTADOS, type Marco } from "../flujos/parada.ts";

const marco = (functionName: string, linea: number, columna: number): Marco => ({
  functionName,
  url: "https://ejemplo.invalid/app.js",
  location: { lineNumber: linea, columnNumber: columna },
});

describe("lineasDePila", () => {
  it("la función y dónde, con línea y columna desde 1 (el depurador cuenta desde 0)", () => {
    expect(lineasDePila([marco("dibujar", 0, 0), marco("bucle", 41, 6)])).toEqual([
      "  dibujar https://ejemplo.invalid/app.js:1:1",
      "  bucle https://ejemplo.invalid/app.js:42:7",
    ]);
  });
  it("una función sin nombre se dice «(anónima)»", () => {
    expect(lineasDePila([marco("", 9, 2)])).toEqual([
      "  (anónima) https://ejemplo.invalid/app.js:10:3",
    ]);
  });
  it("solo los de arriba: no más de MARCOS_ANOTADOS, en su orden", () => {
    const muchos = Array.from({ length: MARCOS_ANOTADOS + 15 }, (_, i) =>
      marco(`f${String(i)}`, i, 0),
    );
    const l = lineasDePila(muchos);
    expect(l).toHaveLength(MARCOS_ANOTADOS);
    expect(l[0]).toContain("f0 ");
    expect(l.at(-1)).toContain(`f${String(MARCOS_ANOTADOS - 1)} `);
  });
  it("sin columna, la 1", () => {
    expect(lineasDePila([{ functionName: "f", url: "u.js", location: { lineNumber: 4 } }])).toEqual(
      ["  f u.js:5:1"],
    );
  });
  it("sin marcos, nada", () => {
    expect(lineasDePila([])).toEqual([]);
  });
});
