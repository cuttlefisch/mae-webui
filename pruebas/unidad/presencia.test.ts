// SPDX-License-Identifier: GPL-3.0-or-later
// Las posiciones de la presencia de MAE (src/editor/presencia.ts): fila y columna en bytes de UTF-8,
// con los cortes de fila de ropey.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { SUELO_PRESENCIA_MAE, TIEMPOS_PRESENCIA } from "../../src/editor/despacho.ts";
import {
  aFilaColumna,
  dePosicionMae,
  estadoAwareness,
  leerPresencia,
} from "../../src/editor/presencia.ts";
import { veces } from "../comun/casos.ts";

const TROZOS = [
  "a",
  "é",
  "€",
  "𝄞",
  "\n",
  "\r",
  "\r\n",
  " ",
  " ",
  "\u000b",
  "\u000c",
  "\u0085",
  " ",
];
const texto = fc.array(fc.constantFrom(...TROZOS), { maxLength: 40 }).map((t) => t.join(""));

/** Las posiciones que no parten un par sustituto (las únicas que da CodeMirror). */
function posiciones(t: string): number[] {
  const r: number[] = [];
  for (let p = 0; p <= t.length; p++) {
    const u = t.charCodeAt(p - 1);
    if (p > 0 && p < t.length && u >= 0xd800 && u <= 0xdbff) continue;
    r.push(p);
  }
  return r;
}

describe("posiciones de MAE", () => {
  it("cada corte de ropey abre fila; el CRLF, una sola vez, y entre su \\r y su \\n se sigue en la fila", () => {
    expect(aFilaColumna("a\nb", 2)).toEqual({ fila: 1, columna: 0 });
    expect(aFilaColumna("a\rb", 2)).toEqual({ fila: 1, columna: 0 });
    expect(aFilaColumna("a\r\nb", 2)).toEqual({ fila: 0, columna: 2 });
    expect(aFilaColumna("a\r\nb", 3)).toEqual({ fila: 1, columna: 0 });
    for (const c of ["\u000b", "\u000c", "\u0085", " ", " "]) {
      expect(aFilaColumna(`a${c}b`, 3), JSON.stringify(c)).toEqual({ fila: 1, columna: 1 });
    }
    // Un \r\r\n: el primer \r corta, el CRLF corta otra vez.
    expect(aFilaColumna("\r\r\nx", 3)).toEqual({ fila: 2, columna: 0 });
  });

  it("la columna es en bytes de UTF-8 (é 2, € 3, 𝄞 4; un sustituto suelto, 3 como U+FFFD)", () => {
    expect(aFilaColumna("é€𝄞x", 4)).toEqual({ fila: 0, columna: 9 });
    expect(aFilaColumna("\ud834x", 1)).toEqual({ fila: 0, columna: 3 });
    expect(dePosicionMae("é€𝄞x", { fila: 0, columna: 9 })).toBe(4);
  });

  it("ida y vuelta: de una posición a fila y columna y otra vez a la misma posición", () => {
    fc.assert(
      fc.property(texto, (t) => {
        for (const p of posiciones(t)) {
          expect(dePosicionMae(t, aFilaColumna(t, p)), `${JSON.stringify(t)} @ ${String(p)}`).toBe(
            p,
          );
        }
      }),
      { numRuns: veces(500) },
    );
  });

  it("lo que no cuadra con el texto se ajusta: fila de más, al final; columna de más, al final de la fila; en medio de un carácter, a su principio", () => {
    expect(dePosicionMae("ab\ncd", { fila: 9, columna: 0 })).toBe(5);
    expect(dePosicionMae("ab\ncd", { fila: 0, columna: 99 })).toBe(2);
    expect(dePosicionMae("a\r\nb", { fila: 0, columna: 99 })).toBe(2);
    expect(dePosicionMae("𝄞x", { fila: 0, columna: 2 })).toBe(0);
    expect(dePosicionMae("é", { fila: 0, columna: 1 })).toBe(0);
    fc.assert(
      fc.property(texto, fc.nat(50), fc.nat(200), (t, fila, columna) => {
        const p = dePosicionMae(t, { fila, columna });
        expect(posiciones(t)).toContain(p);
      }),
      { numRuns: veces(500) },
    );
  });

  it("una posición fuera del texto es un error", () => {
    expect(() => aFilaColumna("ab", 3)).toThrow(RangeError);
    expect(() => aFilaColumna("ab", -1)).toThrow(RangeError);
    expect(() => aFilaColumna("ab", 0.5)).toThrow(RangeError);
  });
});

describe("el awareness de MAE", () => {
  it("se manda con la forma de MAE y se lee lo que reparte", () => {
    expect(
      estadoAwareness("editor-a", { fila: 2, columna: 5 }, [
        { fila: 2, columna: 1 },
        { fila: 2, columna: 5 },
      ]),
    ).toEqual({
      user_name: "editor-a",
      cursor_row: 2,
      cursor_col: 5,
      selection: [2, 1, 2, 5],
      mode: "insert",
    });
    expect(estadoAwareness("x", { fila: 0, columna: 0 }, undefined)["selection"]).toBeNull();
    // Lo que llegó del demonio de verdad (sonda del 2026-11-08).
    expect(
      leerPresencia({
        client_id: 3,
        cursor_col: 5,
        cursor_row: 2,
        doc_id: "kbn:demo:n01",
        mode: "insert",
        selection: [2, 1, 2, 5],
        user_name: "editor-b",
      }),
    ).toEqual({
      cliente: 3,
      nombre: "editor-b",
      cursor: { fila: 2, columna: 5 },
      seleccion: [
        { fila: 2, columna: 1 },
        { fila: 2, columna: 5 },
      ],
    });
    expect(
      leerPresencia({
        client_id: 1,
        user_name: "b",
        cursor_row: 0,
        cursor_col: 0,
        selection: null,
      }),
    ).toEqual({ cliente: 1, nombre: "b", cursor: { fila: 0, columna: 0 } });
  });

  it("lo que no tiene la forma esperada no se lee", () => {
    const bien = { client_id: 1, user_name: "b", cursor_row: 0, cursor_col: 0 };
    for (const mal of [
      { ...bien, client_id: "1" },
      { ...bien, cursor_row: -1 },
      { ...bien, cursor_col: 1.5 },
      { ...bien, user_name: 7 },
      { ...bien, selection: [1, 2, 3] },
      { ...bien, selection: "x" },
      { ...bien, cursor_row: 2 ** 60 },
    ]) {
      expect(leerPresencia(mal), JSON.stringify(mal)).toBeUndefined();
    }
  });
});

describe("el ritmo de la presencia", () => {
  it("el mínimo entre dos avisos deja margen sobre el suelo de MAE (un aviso a tiempo no se tira), y no baja de 20 por segundo menos un tercio", () => {
    expect(TIEMPOS_PRESENCIA.minimo).toBeGreaterThanOrEqual(SUELO_PRESENCIA_MAE * 1.5);
    // Sin pasarse: un cursor que se mueve sigue viéndose fluido (MAE pide 20 por segundo como mucho).
    expect(TIEMPOS_PRESENCIA.minimo).toBeLessThanOrEqual(100);
    // Se repite antes de que MAE dé a alguien por ido (30 s), y quien lo recibe lo guarda hasta entonces.
    expect(TIEMPOS_PRESENCIA.repetir).toBeLessThan(TIEMPOS_PRESENCIA.caducidad);
  });
});
