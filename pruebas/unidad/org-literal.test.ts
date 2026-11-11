// SPDX-License-Identifier: GPL-3.0-or-later
// La cabecera de org-literal-v1 rehecha desde los campos (src/lector/org-literal.ts), contra los
// vectores de ida y vuelta compartidos con MAE (pruebas/datos/org-literal-v1.json): MAE prueba con
// los mismos bytes que el fichero se parte en esos campos y ese cuerpo, y nosotros, que con ellos se
// rehace N(f).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  cabeceraOrgLiteral,
  textoOrgLiteral,
  type CamposOrgLiteral,
} from "../../src/lector/org-literal";

interface Vector {
  nombre: string;
  canonico: boolean;
  f: string;
  n: string;
  campos: CamposOrgLiteral;
  body: string;
}

const datos = JSON.parse(
  readFileSync(new URL("../datos/org-literal-v1.json", import.meta.url), "utf-8"),
) as {
  formato: string;
  vectores: Vector[];
  rechazos: { nombre: string; f: string; motivo: string }[];
};

const vectores = datos.vectores;

function primero(): Vector {
  const v = vectores[0];
  if (!v) throw new Error("sin vectores");
  return v;
}

describe("los vectores de org-literal-v1", () => {
  it("son de org-literal-v1 y tienen canónicos y no canónicos, con y sin salto final, y UTF-8 de 2, 3 y 4 bytes", () => {
    expect(datos.formato).toBe("org-literal-v1");
    expect(vectores.some((v) => v.canonico)).toBe(true);
    expect(vectores.some((v) => !v.canonico)).toBe(true);
    expect(vectores.some((v) => v.f.endsWith("\n"))).toBe(true);
    expect(vectores.some((v) => v.f !== "" && !v.f.endsWith("\n"))).toBe(true);
    const todo = vectores.map((v) => v.f).join("");
    expect(todo).toMatch(/ñ/u); // 2 bytes
    expect(todo).toMatch(/€/u); // 3 bytes
    expect(todo).toMatch(/𝄞/u); // 4 bytes
    // Lo que MAE rechaza al planificar no está.
    expect(todo).not.toMatch(/\r|\uFEFF/u);
  });

  it("traen los ficheros que MAE rechaza, cada uno con su motivo, y ninguno entre los vectores", () => {
    expect(datos.rechazos.length).toBeGreaterThan(0);
    for (const r of datos.rechazos) {
      expect(r.motivo, r.nombre).toMatch(/^[a-z_]+$/);
      expect(vectores.map((v) => v.f)).not.toContain(r.f);
    }
  });

  it("un fichero canónico vuelve igual; uno que no lo es, distinto", () => {
    for (const v of vectores) expect(v.n === v.f, v.nombre).toBe(v.canonico);
  });
});

describe("textoOrgLiteral", () => {
  for (const v of vectores) {
    it(`rehace N(f): ${v.nombre}`, () => {
      expect(textoOrgLiteral(v.campos, v.body)).toBe(v.n);
    });
  }

  it("sigue property_order, no el orden de las claves del objeto", () => {
    const v = primero();
    const al_reves = Object.fromEntries(Object.entries(v.campos.properties).reverse());
    expect(Object.keys(al_reves)).not.toEqual(v.campos.property_order);
    expect(textoOrgLiteral({ ...v.campos, properties: al_reves }, v.body)).toBe(v.n);
  });
});

describe("cabeceraOrgLiteral rechaza campos que no salen de un fichero sembrado", () => {
  const base: CamposOrgLiteral = {
    properties: { ID: "x" },
    property_order: ["ID"],
    title: "T",
    has_title_line: true,
    tags: ["a"],
    has_filetags_line: true,
  };

  it("los campos de base son válidos", () => {
    expect(cabeceraOrgLiteral(base)).toBe(
      ":PROPERTIES:\n:ID: x\n:END:\n#+title: T\n#+filetags: :a:\n",
    );
  });

  const casos: [string, Partial<CamposOrgLiteral>, RegExp][] = [
    ["un salto de línea en un valor", { properties: { ID: "x\n#+title: Otro" } }, /ID falta/],
    ["un retorno de carro en un valor", { properties: { ID: "x\rotro" } }, /ID falta/],
    ["una clave del orden que no está", { property_order: ["ID", "KIND"] }, /KIND falta/],
    [
      "una clave del orden que solo está en el prototipo",
      { property_order: ["ID", "constructor"] },
      /constructor falta/,
    ],
    ["una clave que no está en el orden", { properties: { ID: "x", KIND: "k" } }, /KIND no está/],
    ["una clave repetida", { property_order: ["ID", "ID"] }, /dos veces/],
    ["una clave con espacio", { properties: { "I D": "x" }, property_order: ["I D"] }, /no válida/],
    ["un salto de línea en el título", { title: "T\n#+filetags: :b:" }, /título/],
    ["una etiqueta con dos puntos", { tags: ["a:b"] }, /etiqueta/],
    ["una etiqueta con espacio", { tags: ["a b"] }, /etiqueta/],
  ];
  for (const [que, cambio, error] of casos) {
    it(que, () => {
      expect(() => cabeceraOrgLiteral({ ...base, ...cambio })).toThrow(error);
    });
  }

  it("sin línea de título ni de etiquetas, no escribe ni el título ni las etiquetas que dé MAE", () => {
    expect(cabeceraOrgLiteral({ ...base, has_title_line: false, has_filetags_line: false })).toBe(
      ":PROPERTIES:\n:ID: x\n:END:\n",
    );
  });
});
