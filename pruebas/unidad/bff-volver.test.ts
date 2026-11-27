// SPDX-License-Identifier: GPL-3.0-or-later
// Adónde se vuelve al entrar (src/servicio/bff/volver.ts): solo una página nuestra, en la forma que
// arma nuestro analizador, sin consulta ni ancla, y que el analizador de URL deja igual. Lo que llega en
// /_/entrar?a= lo escribe cualquiera: un enlace de otro sitio.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { rutaDelEditor } from "../../src/servicio/bff/estaticos.ts";
import { entrarDesde, RUTA_PROPIA, VOLVER_MAX, volverA } from "../../src/servicio/bff/volver.ts";
import { veces } from "../comun/casos.ts";

const conEditor = { editor: rutaDelEditor };

describe("volverA", () => {
  it("las páginas del lector, en su forma canónica", () => {
    for (const [a, esperada] of [
      ["/kb/k/", "/kb/k/"],
      ["/kb/k/n", "/kb/k/n"],
      ["/kb/k/%6E", "/kb/k/n"],
      ["/kb/k/a%2Fb", "/kb/k/a%2Fb"],
      ["/kb/k/tags", "/kb/k/tags"],
      ["/kb/k/tags/t", "/kb/k/tags/t"],
      ["/kb/k/site/changes", "/kb/k/site/changes"],
    ] as const)
      expect(volverA(a), a).toBe(esperada);
  });
  it("hasta el tope, sí", () => {
    const a = `/_/editor/demo/nodo/${"n".repeat(VOLVER_MAX - "/_/editor/demo/nodo/".length)}`;
    expect(a.length).toBe(VOLVER_MAX);
    expect(volverA(a, conEditor)).toBe(a);
  });
  it("las rutas del editor, solo si el servidor lo sirve", () => {
    for (const a of ["/_/editor/demo/", "/_/editor/demo/revisiones", "/_/editor/demo/clave"]) {
      expect(volverA(a), a).toBeNull();
      expect(volverA(a, conEditor), a).toBe(a);
    }
    expect(volverA("/_/editor/demo/nodo/%61", conEditor)).toBe("/_/editor/demo/nodo/a");
  });
  it("nada que no sea una página nuestra", () => {
    for (const a of [
      "",
      "kb/k/n",
      "//otro.example/kb/k/n",
      "/\\otro.example",
      "https://otro.example/",
      "javascript:alert(1)",
      "/kb/k/n?x=1",
      "/kb/k/n#x",
      "/kb/k/ n",
      "/kb/k/n\n",
      "/kb/k/né",
      "/kb/K/n",
      "/kb/k/a/b/c",
      "/kb/k/..",
      "/kb/k/%2e%2e",
      "/kb/k/explorer.json",
      "/kb/k",
      "/site-assets/palette-0000000000000000.css",
      "/_/",
      "/_/entrar",
      "/_/vuelta",
      "/_/salir",
      "/_/editor/Demo/",
      "/_/editor/demo/nodo/",
      "/_/editor/demo/nodo/%",
      "/_/editor/demo/nodo/..",
      "/_/editor/demo/nodo/%2e%2e",
      `/kb/k/${"n".repeat(VOLVER_MAX)}`,
      // El tope es de volverA: una ruta del editor no tiene otro.
      `/_/editor/demo/nodo/${"n".repeat(VOLVER_MAX)}`,
    ])
      expect(volverA(a, conEditor), JSON.stringify(a)).toBeNull();
  });
  it("propiedad: lo que devuelve es una ruta propia, sin consulta ni ancla, que el analizador de URL deja igual, y se devuelve a sí misma", () => {
    const tramo = fc.oneof(
      fc.constantFrom(
        "kb",
        "k",
        "_",
        "editor",
        "demo",
        "nodo",
        "tags",
        "site",
        "",
        ".",
        "..",
        "%2e",
      ),
      fc.string({ maxLength: 6 }).map(encodeURIComponent),
      fc.string({ maxLength: 4, unit: "binary" }),
    );
    fc.assert(
      fc.property(fc.array(tramo, { maxLength: 5 }), (tramos) => {
        const a = `/${tramos.join("/")}`;
        const v = volverA(a, conEditor);
        if (v === null) return;
        expect(RUTA_PROPIA.test(v), a).toBe(true);
        const u = new URL(v, "https://servidor.example");
        expect([u.origin, u.pathname, u.search, u.hash], a).toEqual([
          "https://servidor.example",
          v,
          "",
          "",
        ]);
        expect(volverA(v, conEditor), a).toBe(v);
      }),
      { numRuns: veces(3000) },
    );
  });
});

describe("entrarDesde", () => {
  it("la vuelta, codificada entera en ?a=; sin ella, entrar sin más", () => {
    expect(entrarDesde("/_/entrar", "/kb/k/a%2Fb")).toBe("/_/entrar?a=%2Fkb%2Fk%2Fa%252Fb");
    expect(
      new URL(entrarDesde("/_/entrar", "/kb/k/a%2Fb"), "https://x").searchParams.get("a"),
    ).toBe("/kb/k/a%2Fb");
    expect(entrarDesde("/_/entrar", null)).toBe("/_/entrar");
  });
});
