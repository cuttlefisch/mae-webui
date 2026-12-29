// SPDX-License-Identifier: GPL-3.0-or-later
// Una sola FormaInvalida para todos los lectores (src/editor/forma-invalida.ts): la del historial era
// otra clase con el mismo nombre, y textoDeError (almacen.ts), que la reconoce por instanceof, no la
// habría visto.
import { describe, expect, it } from "vitest";
import { textoDeError } from "../../src/editor/almacen.ts";
import { FormaInvalida } from "../../src/editor/forma-invalida.ts";
import { FormaInvalida as DelHistorial, leerListaHistorial } from "../../src/editor/historial.ts";
import { FormaInvalida as DeRevisiones } from "../../src/editor/revisiones.ts";
import { REVISION_TEXT } from "../../src/editor/textos-revision.ts";

const R = REVISION_TEXT.es;

describe("FormaInvalida", () => {
  it("la del historial y la de las revisiones son la misma clase", () => {
    expect(DelHistorial).toBe(FormaInvalida);
    expect(DeRevisiones).toBe(FormaInvalida);
  });

  it("una respuesta del historial con otra forma: textoDeError la dice como tal, con su ruta", () => {
    let e: unknown;
    try {
      leerListaHistorial({ versions: "x", next: null });
    } catch (x) {
      e = x;
    }
    expect(e).toBeInstanceOf(FormaInvalida);
    expect(textoDeError(e, R)).toEqual({ texto: R.page.badShape, codigo: "versions" });
  });

  it("su mensaje no dice de qué lector es (la búsqueda lo muestra): solo la ruta", () => {
    const e = new FormaInvalida("kb/query.search");
    expect(e.message).toBe("respuesta con otra forma: kb/query.search");
    expect(e.name).toBe("FormaInvalida");
    expect(e.ruta).toBe("kb/query.search");
  });
});
