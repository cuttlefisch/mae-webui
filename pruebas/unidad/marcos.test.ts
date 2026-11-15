// SPDX-License-Identifier: GPL-3.0-or-later
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  enmarcar,
  LectorMarcos,
  MarcoInvalido,
  MAX_CUERPO,
  MAX_RECIBIDO,
  TOPE_NODO_MAE,
} from "../../src/demonio/marcos.ts";
import { aBase64 } from "../../src/comun/base64.ts";
import { docNodo } from "../../src/demonio/kb.ts";

const json = fc.jsonValue({ maxDepth: 3 });

/** Parte `datos` en trozos por los cortes dados (los repetidos o fuera de rango no cuentan). */
function trocear(datos: Buffer, cortes: number[]): Buffer[] {
  const puntos = [...new Set(cortes.map((c) => c % (datos.length + 1)))].sort((a, b) => a - b);
  const trozos: Buffer[] = [];
  let desde = 0;
  for (const p of [...puntos, datos.length]) {
    trozos.push(datos.subarray(desde, p));
    desde = p;
  }
  return trozos;
}

describe("marcos Content-Length", () => {
  it("cualquier secuencia de mensajes, partida por cualquier sitio, sale entera y en orden", () => {
    fc.assert(
      fc.property(
        fc.array(json, { maxLength: 6 }),
        fc.array(fc.nat(), { maxLength: 12 }),
        (ms, cortes) => {
          const flujo = Buffer.concat(ms.map(enmarcar));
          const lector = new LectorMarcos();
          const salida = trocear(flujo, cortes).flatMap((t) => lector.empujar(t));
          // JSON.parse(JSON.stringify(x)) es la forma canónica (quita -0, por ejemplo).
          expect(salida).toEqual(ms.map((m) => JSON.parse(JSON.stringify(m)) as unknown));
        },
      ),
    );
  });

  it("la longitud cuenta bytes UTF-8, no caracteres", () => {
    const m = { t: "ñ€𝄞" };
    const b = enmarcar(m);
    // {"t":""} son 8 bytes; ñ, € y 𝄞, 2 + 3 + 4. En unidades UTF-16 serían 12.
    expect(JSON.stringify(m).length).toBe(12);
    expect(b.toString("latin1")).toMatch(/^Content-Length: 17\r\n\r\n/);
    expect(new LectorMarcos().empujar(b)).toEqual([m]);
  });

  it("acepta otras cabeceras y el nombre en cualquier caja", () => {
    const cuerpo = '{"a":1}';
    const marco = `Content-Type: application/json\r\ncontent-length: ${String(cuerpo.length)}\r\n\r\n${cuerpo}`;
    expect(new LectorMarcos().empujar(Buffer.from(marco))).toEqual([{ a: 1 }]);
  });

  it("un marco mal formado es un error", () => {
    const leer = (s: string) => () => new LectorMarcos().empujar(Buffer.from(s));
    expect(leer("X-Otra: 1\r\n\r\n{}")).toThrow(MarcoInvalido);
    expect(leer("X-Otra: 1\r\n\r\n{}")).toThrow(/sin Content-Length/);
    expect(leer("Content-Length: 2x\r\n\r\n{}")).toThrow(/no es un número/);
    expect(leer("Content-Length: -2\r\n\r\n{}")).toThrow(/no es un número/);
    expect(leer("sin dos puntos\r\n\r\n{}")).toThrow(/sin dos puntos/);
    expect(leer("Content-Length: 2\r\n\r\n{x")).toThrow(/no es JSON/);
    expect(leer(`Content-Length: ${String(MAX_RECIBIDO + 1)}\r\n\r\n`)).toThrow(/más de/);
    expect(leer("x".repeat(16 * 1024 + 1))).toThrow(/16 KB/);
    expect(leer(`X-Larga: ${"x".repeat(16 * 1024)}\r\nContent-Length: 2\r\n\r\n{}`)).toThrow(
      /16 KB/,
    );
    expect(leer("Content-Length: 2\r\nContent-Length: 2\r\n\r\n{}")).toThrow(/repetido/);
    expect(() =>
      new LectorMarcos().empujar(
        Buffer.concat([
          Buffer.from("Content-Length: 4\r\n\r\n"),
          Buffer.from([0x22, 0xff, 0xfe, 0x22]),
        ]),
      ),
    ).toThrow(/UTF-8/);
  });

  it("un cuerpo justo en el límite vale; uno más, no (lo que se lee y lo que se manda)", () => {
    expect(
      new LectorMarcos().empujar(Buffer.from(`Content-Length: ${String(MAX_RECIBIDO)}\r\n\r\n`)),
    ).toEqual([]);
    expect(() => enmarcar("x".repeat(MAX_CUERPO))).toThrow(/más de/);
  });

  it("lo que manda el demonio puede pasar del tope de entrada: kb/node_fetch de un nodo en su tope se lee entero", () => {
    // Un nodo con el cuerpo justo en el tope de MAE (ADR-109 D6), como lo da kb/node_fetch.
    const doc = docNodo({
      id: "n1",
      titulo: "Uno",
      cuerpo: "x".repeat(TOPE_NODO_MAE),
      creado: "0",
    });
    const estado = aBase64(Y.encodeStateAsUpdate(doc));
    const cuerpo = Buffer.from(
      JSON.stringify({ jsonrpc: "2.0", id: 1, result: { state: estado } }),
    );
    expect(cuerpo.length).toBeGreaterThan(MAX_CUERPO);
    const marco = Buffer.concat([
      Buffer.from(`Content-Length: ${String(cuerpo.length)}\r\n\r\n`),
      cuerpo,
    ]);
    const leidos = new LectorMarcos().empujar(marco) as { result: { state: string } }[];
    expect(leidos).toHaveLength(1);
    expect(leidos[0]?.result.state.length).toBe(estado.length);
  });
});
