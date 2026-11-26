// SPDX-License-Identifier: GPL-3.0-or-later
// Las rutas del editor (src/editor/rutas.ts, ADR-0020): de una ruta a su vista y de una vista a su ruta.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { leerRuta, PREFIJO, rutaDe, type Ruta } from "../../src/editor/rutas.ts";
import { veces } from "../comun/casos.ts";

/** Lo que el navegador hace con una ruta antes de dárnosla: la de location.pathname. */
const comoNavegador = (ruta: string) => new URL(ruta, "https://editor.example").pathname;

describe("rutas del editor", () => {
  it("cada vista, a su ruta y de vuelta", () => {
    const vistas: Ruta[] = [
      { vista: "indice", kb: "kb-1" },
      { vista: "nodo", kb: "kb-1", nodo: "n1" },
      { vista: "revisiones", kb: "kb-1" },
      { vista: "clave", kb: "kb-1" },
    ];
    expect(vistas.map(rutaDe)).toEqual([
      "/_/editor/kb-1/",
      "/_/editor/kb-1/nodo/n1",
      "/_/editor/kb-1/revisiones",
      "/_/editor/kb-1/clave",
    ]);
    for (const v of vistas) expect(leerRuta(comoNavegador(rutaDe(v)))).toEqual(v);
  });

  it("un nodo que se llama como una vista sigue siendo un nodo", () => {
    for (const nodo of ["revisiones", "clave", "nodo", "index.html"]) {
      const r: Ruta = { vista: "nodo", kb: "k", nodo };
      expect(leerRuta(comoNavegador(rutaDe(r)))).toEqual(r);
    }
  });

  it("un id con lo que rompe una ruta (/ \\ ? # % y lo demás) vuelve entero, pasando por el navegador", () => {
    for (const nodo of [
      "a/b",
      "a\\b",
      "a?b=c",
      "a#b",
      "a%20b",
      "%",
      "a&b+c",
      "..a",
      "a/../b",
      "ñ𝄞\u200dx",
      "%2e%2e",
    ]) {
      const r: Ruta = { vista: "nodo", kb: "k", nodo };
      expect(leerRuta(comoNavegador(rutaDe(r))), nodo).toEqual(r);
    }
  });

  it("propiedad: cualquier id que MAE acepta vuelve entero, pasando por el navegador", () => {
    // MAE no acepta un id vacío ni uno que sea todo puntos (valid_id: el navegador quita los tramos
    // «.» y «..», también codificados), ni controles ni espacios.
    const deMae = (id: string) => id !== "" && !/^\.+$/.test(id) && !/[\p{Cc}\s]/u.test(id);
    fc.assert(
      fc.property(fc.string({ minLength: 1, unit: "grapheme" }).filter(deMae), (nodo) => {
        const r: Ruta = { vista: "nodo", kb: "k", nodo };
        expect(leerRuta(comoNavegador(rutaDe(r)))).toEqual(r);
      }),
      { numRuns: veces(500) },
    );
  });

  it("el enlace del lector (solo % / \\ ? # codificados) lleva al mismo nodo", () => {
    const delLector = (id: string) =>
      id
        .replaceAll("%", "%25")
        .replaceAll("/", "%2F")
        .replaceAll("\\", "%5C")
        .replaceAll("?", "%3F")
        .replaceAll("#", "%23");
    for (const nodo of ["a&b+c=d", "a/b\\c?d#e%f", "x y", "ñ"]) {
      expect(leerRuta(comoNavegador(`${PREFIJO}k/nodo/${delLector(nodo)}`)), nodo).toEqual({
        vista: "nodo",
        kb: "k",
        nodo,
      });
    }
  });

  it("lo que no es una ruta del editor: null", () => {
    for (const ruta of [
      "/",
      "/_/",
      "/_/editor",
      "/_/editor/",
      "/_/editor/kb",
      "/_/editor/KB/",
      "/_/editor/kb./",
      "/_/editor/kb/nodo/",
      "/_/editor/kb/nodo",
      "/_/editor/kb/nodo/a/b",
      "/_/editor/kb/nodo/%E0%A4%A",
      "/_/editor/kb/otra",
      "/_/editor/kb/revisiones/",
      "/_/editor/kb//",
      "/kb/kb/nodo/n1",
      "/src/editor/editor.html",
    ]) {
      expect(leerRuta(ruta), ruta).toBeNull();
    }
  });
});
