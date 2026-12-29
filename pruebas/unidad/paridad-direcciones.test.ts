// SPDX-License-Identifier: GPL-3.0-or-later
// Las direcciones de cada motor de pruebas/paridad/direcciones.ts: lo que se acepta, lo que no, y las
// del candidato (el sitio vivo de MAE) según ADR-119 de MAE, enmienda 2.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SITIO } from "../../src/servicio/html.ts";
import { leerDirecciones, REFERENCIA, rutaEtiqueta } from "../paridad/direcciones.ts";

const candidato = leerDirecciones(
  readFileSync(new URL("../paridad/candidato/direcciones.json", import.meta.url), "utf8"),
);

describe("leerDirecciones", () => {
  it("lo que no da, de la referencia", () => {
    expect(leerDirecciones("{}")).toEqual(REFERENCIA);
    expect(leerDirecciones('{"etiquetas": "/t"}')).toEqual({ ...REFERENCIA, etiquetas: "/t" });
  });
  it("una clave que no existe es un error, no se ignora", () => {
    expect(() => leerDirecciones('{"soloExportation": {}}')).toThrow(/soloExportation/);
  });
  it("las rutas, desde la base del sitio: con «/», sin otro origen, consulta ni ancla", () => {
    for (const v of ['"tags"', '"//otro/tags"', '"/tags?x"', '"/tags#x"', '"/t ags"', "1"])
      expect(() => leerDirecciones(`{"etiquetas": ${v}}`)).toThrow();
  });
  it("la página de una etiqueta lleva {etiqueta} una vez", () => {
    expect(() => leerDirecciones('{"etiqueta": "/tags/"}')).toThrow();
    expect(() => leerDirecciones('{"etiqueta": "/{etiqueta}/{etiqueta}"}')).toThrow();
  });
  it("cada fila, con su porqué; y ninguna fuera del motor y pendiente a la vez", () => {
    expect(() => leerDirecciones('{"soloExportacion": {"P-03": ""}}')).toThrow(/porqué/);
    expect(() => leerDirecciones('{"soloExportacion": {"redirecciones": "x"}}')).toThrow();
    expect(() => leerDirecciones('{"soloExportacion": ["P-03"]}')).toThrow();
    expect(() =>
      leerDirecciones('{"soloExportacion": {"P-02": "x"}, "pendientes": {"P-02 secciones": "y"}}'),
    ).toThrow(/a la vez/);
  });
});

describe("la página de no encontrado", () => {
  it("null (la de la fijación) o { idioma, titulo }, sin más claves", () => {
    expect(leerDirecciones('{"noEncontrado": null}').noEncontrado).toBeNull();
    expect(
      leerDirecciones('{"noEncontrado": {"idioma": "es", "titulo": "mae-web"}}').noEncontrado,
    ).toEqual({ idioma: "es", titulo: "mae-web" });
    for (const v of [
      '{"idioma": "es"}',
      '{"idioma": "es", "titulo": ""}',
      '{"idioma": "español", "titulo": "x"}',
      '{"idioma": "es", "titulo": "x", "otro": 1}',
      '"es"',
      "[]",
    ])
      expect(() => leerDirecciones(`{"noEncontrado": ${v}}`)).toThrow(/noEncontrado/);
  });
});

describe("rutaEtiqueta", () => {
  it("la etiqueta, tal cual, aunque lleve lo que replace() leería como patrón", () => {
    expect(rutaEtiqueta(REFERENCIA, "ejemplo")).toBe("/tags/ejemplo");
    expect(rutaEtiqueta(REFERENCIA, "a$&b")).toBe("/tags/a$&b");
  });
});

describe("las del candidato: el sitio vivo de MAE (ADR-119 de MAE, enmienda 2)", () => {
  it("las etiquetas, en /kb/<kb-id>/tags y /kb/<kb-id>/tags/<etiqueta>", () => {
    expect(candidato.etiquetas).toBe("/tags");
    expect(rutaEtiqueta(candidato, "ejemplo")).toBe("/tags/ejemplo");
  });
  it("solo de la exportación: B1 (carpetas) y B2 (redirecciones, canal, mapa del sitio)", () => {
    expect(Object.keys(candidato.soloExportacion).sort()).toEqual(
      ["P-03", "P-04", "P-05", "P-06", "P-08", "P-29", "P-46", "P-72", "P-75", "P-76"].sort(),
    );
  });
  it("vivas, y por tanto juzgadas: P-01, P-02 (las páginas) y P-07", () => {
    for (const f of ["P-01", "P-02", "P-07"]) expect(candidato.soloExportacion[f]).toBeUndefined();
    expect(Object.keys(candidato.pendientes)).toEqual(["P-02 secciones"]);
  });
  it("la 404 es la de mae-web: en español y con el nombre del paquete, no el de la KB", () => {
    expect(candidato.noEncontrado).toEqual({ idioma: "es", titulo: SITIO });
  });
});
