// SPDX-License-Identifier: GPL-3.0-or-later
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { conversorUtf8aUtf16 } from "../../src/mae-org/posiciones";

const utf8 = (s: string): number => new TextEncoder().encode(s).length;
// Cadenas con caracteres de 1 a 4 bytes en UTF-8 (unit "binary": cualquier punto de código válido),
// y cadenas de unidades UTF-16 cualesquiera (sustitutos sueltos en cualquier sitio, también al final).
const texto = fc.oneof(
  fc.string({ unit: "binary", maxLength: 40 }),
  fc
    .array(fc.integer({ min: 0, max: 0xffff }), { maxLength: 40 })
    .map((us) => String.fromCharCode(...us)),
);

describe("conversión de bytes UTF-8 a unidades UTF-16", () => {
  it("cada límite de carácter va a su índice UTF-16 (oráculo: TextEncoder)", () => {
    fc.assert(
      fc.property(texto, (s) => {
        const aUtf16 = conversorUtf8aUtf16(s);
        let i = 0;
        for (const c of s) {
          expect(aUtf16(utf8(s.slice(0, i)))).toBe(i);
          i += c.length;
        }
        expect(aUtf16(utf8(s))).toBe(s.length);
      }),
    );
  });

  it("un byte en mitad de un carácter o fuera del texto es un error", () => {
    fc.assert(
      fc.property(texto, (s) => {
        const aUtf16 = conversorUtf8aUtf16(s);
        const limites = new Set<number>();
        let i = 0;
        for (const c of s) {
          limites.add(utf8(s.slice(0, i)));
          i += c.length;
        }
        limites.add(utf8(s));
        for (let b = 0; b <= utf8(s); b++) {
          if (!limites.has(b)) expect(() => aUtf16(b)).toThrow(RangeError);
        }
        expect(() => aUtf16(-1)).toThrow(RangeError);
        expect(() => aUtf16(utf8(s) + 1)).toThrow(RangeError);
      }),
    );
  });

  it("casos fijos con 2, 3 y 4 bytes", () => {
    const aUtf16 = conversorUtf8aUtf16("añ€𝄞b");
    expect([0, 1, 3, 6, 10, 11].map(aUtf16)).toEqual([0, 1, 2, 3, 5, 6]);
  });

  it("límites de cada tamaño de carácter, sustitutos sueltos, CRLF, BOM y texto vacío", () => {
    // Los puntos de código justo a cada lado de 1/2, 2/3 y 3/4 bytes: fast-check casi nunca cae en
    // ellos. Oráculo: TextEncoder (que codifica un sustituto suelto como U+FFFD, 3 bytes, igual que
    // lo que mae-org recibe).
    const casos = [
      "\u007f\u0080",
      "\u07ff\u0800",
      "\uffff\u{10000}",
      "a\ud800b",
      "a\udc00b",
      "a\ud800",
      "\ud800",
      "\udc00\udc00",
      "\udbff\udfff",
      "\udc00\ud800\udc00",
      "* A\r\n[[id:x]]\r\n",
      "\ufeff* A\n",
      "",
    ];
    for (const s of casos) {
      const aUtf16 = conversorUtf8aUtf16(s);
      let i = 0;
      for (const c of s) {
        expect(aUtf16(utf8(s.slice(0, i))), JSON.stringify(s)).toBe(i);
        i += c.length;
      }
      expect(aUtf16(utf8(s))).toBe(s.length);
    }
  });

  it("un byte que no es un entero (0,5, NaN, Infinity) es un error, con texto ASCII y sin él", () => {
    for (const s of ["abc", "añb"]) {
      const aUtf16 = conversorUtf8aUtf16(s);
      for (const b of [0.5, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        expect(() => aUtf16(b), `${JSON.stringify(s)} ${String(b)}`).toThrow(RangeError);
      }
    }
  });
});
