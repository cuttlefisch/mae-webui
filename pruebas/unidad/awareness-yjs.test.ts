// SPDX-License-Identifier: GPL-3.0-or-later
// La presencia de y-protocols (src/editor/awareness-yjs.ts) contra lib0, la codificación de la que sale
// (y-protocols escribe con ella): lo mismo byte a byte, y lo de lib0 se lee igual. Y lo que viene de
// otros, acotado.
import * as fc from "fast-check";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { describe, expect, it } from "vitest";
import {
  codificarAwareness,
  descodificarAwareness,
  MAX_CLIENTES_AWARENESS,
  type ClienteAwareness,
} from "../../src/editor/awareness-yjs.ts";

/** Como y-protocols (encodeAwarenessUpdate): con lib0. */
function conLib0(clientes: readonly ClienteAwareness[]): Uint8Array {
  const e = encoding.createEncoder();
  encoding.writeVarUint(e, clientes.length);
  for (const c of clientes) {
    encoding.writeVarUint(e, c.cliente);
    encoding.writeVarUint(e, c.reloj);
    encoding.writeVarString(e, JSON.stringify(c.estado ?? null));
  }
  return encoding.toUint8Array(e);
}

/** Como y-protocols (applyAwarenessUpdate), solo la lectura: con lib0. */
function leerConLib0(u: Uint8Array): ClienteAwareness[] {
  const d = decoding.createDecoder(u);
  const n = decoding.readVarUint(d);
  const r: ClienteAwareness[] = [];
  for (let i = 0; i < n; i++) {
    const cliente = decoding.readVarUint(d);
    const reloj = decoding.readVarUint(d);
    r.push({ cliente, reloj, estado: JSON.parse(decoding.readVarString(d)) as unknown });
  }
  return r;
}

const cliente = fc.record({
  // lib0 escribe varUint de hasta 2^53 sin perder (los de y-protocols son de 32 bits).
  cliente: fc.oneof(
    fc.integer({ min: 0, max: 2 ** 32 - 1 }),
    fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }),
  ),
  reloj: fc.nat(),
  estado: fc.oneof(
    fc.constant(null),
    fc.record({
      user_name: fc.string({ unit: "grapheme" }),
      cursor_row: fc.nat(),
      cursor_col: fc.nat(),
    }),
  ),
});

describe("la presencia de y-protocols", () => {
  it("codifica lo mismo que lib0, byte a byte, y lee lo de lib0", () => {
    fc.assert(
      fc.property(fc.array(cliente, { maxLength: MAX_CLIENTES_AWARENESS }), (clientes) => {
        const nuestro = codificarAwareness(clientes);
        expect([...nuestro]).toEqual([...conLib0(clientes)]);
        expect(descodificarAwareness(conLib0(clientes))).toEqual(leerConLib0(nuestro));
      }),
    );
  });

  it("los números que necesitan varios bytes (más de 7 bits), en su orden", () => {
    const u = codificarAwareness([{ cliente: 300, reloj: 2 ** 35 + 5, estado: { a: "ñ" } }]);
    expect([...u.subarray(0, 3)]).toEqual([1, 0xac, 0x02]);
    expect(descodificarAwareness(u)).toEqual([
      { cliente: 300, reloj: 2 ** 35 + 5, estado: { a: "ñ" } },
    ]);
  });

  it("lo que viene de otros, acotado: más clientes de la cuenta, cortado, con bytes de más, un número que no cabe, un estado que no es JSON o no es UTF-8", () => {
    const bien = conLib0([{ cliente: 1, reloj: 1, estado: { x: 1 } }]);
    const demasiados = conLib0(
      Array.from({ length: MAX_CLIENTES_AWARENESS + 1 }, (_, i) => ({
        cliente: i,
        reloj: 1,
        estado: null,
      })),
    );
    expect(() => descodificarAwareness(demasiados)).toThrow(/demasiados/);
    expect(() => descodificarAwareness(bien.subarray(0, bien.length - 1))).toThrow(/a medias/);
    expect(() => descodificarAwareness(Uint8Array.from([...bien, 0]))).toThrow(/de más/);
    // Un varUint de 9 bytes con todos los bits: más de 2^53.
    const enorme = Uint8Array.from([1, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f, 1, 0]);
    expect(() => descodificarAwareness(enorme)).toThrow(/más grande/);
    const noJson = Uint8Array.from([1, 1, 1, 1, 0x7b]);
    expect(() => descodificarAwareness(noJson)).toThrow();
    const noUtf8 = Uint8Array.from([1, 1, 1, 3, 0x22, 0xff, 0x22]);
    expect(() => descodificarAwareness(noUtf8)).toThrow();
    // Las que sí: dieciséis clientes, y ninguno.
    expect(
      descodificarAwareness(
        conLib0(
          Array.from({ length: MAX_CLIENTES_AWARENESS }, (_, i) => ({
            cliente: i,
            reloj: 1,
            estado: null,
          })),
        ),
      ),
    ).toHaveLength(MAX_CLIENTES_AWARENESS);
    expect(descodificarAwareness(Uint8Array.from([0]))).toEqual([]);
  });

  it("no codifica lo que no es un natural", () => {
    expect(() => codificarAwareness([{ cliente: -1, reloj: 0, estado: null }])).toThrow(RangeError);
    expect(() => codificarAwareness([{ cliente: 1.5, reloj: 0, estado: null }])).toThrow(
      RangeError,
    );
  });
});
