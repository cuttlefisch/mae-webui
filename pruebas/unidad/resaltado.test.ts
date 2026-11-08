// SPDX-License-Identifier: GPL-3.0-or-later
import type { MaeOrg, SyntaxResult } from "mae-org";
import { describe, expect, it } from "vitest";
import { claseDe, enOrden, resaltar, type Decoracion } from "../../src/mae-org/resaltado";
import { documentoSintetico } from "../comun/sinteticos";
import { maeOrg } from "./maeorg";

describe("resaltado con syntax (mae-org real)", () => {
  it("las posiciones son UTF-16: con caracteres de 4 bytes delante, el tramo es el del destino", () => {
    const texto = "𝄞😀 ñ € [[id:x][desc]] fin\n";
    const destinos = resaltar(maeOrg, texto).filter((d) => d.clase === "org-link-path");
    expect(destinos).toHaveLength(1);
    const [d] = destinos;
    expect(d && texto.slice(d.desde, d.hasta)).toBe("id:x");
  });

  it("un documento pequeño, entero: tipo, clase, tramo y orden (el padre antes que sus hijos)", () => {
    const texto = "* TODO Título :etq:\n𝄞 *negrita* [[id:x][d]]\n";
    const cuerpo = "𝄞 *negrita* [[id:x][d]]\n";
    expect(resaltar(maeOrg, texto).map((d) => [texto.slice(d.desde, d.hasta), d.clase])).toEqual([
      [texto, "org-headline"],
      ["*", "org-stars"],
      ["TODO", "org-todo-keyword"],
      ["Título", "org-headline-title"],
      [":etq:", "org-tags"],
      [cuerpo, "org-section"],
      [cuerpo, "org-paragraph"],
      ["*negrita* ", "org-bold"],
      ["*", "org-markup"],
      ["*", "org-markup"],
      ["[[id:x][d]]", "org-link"],
      ["[[", "org-markup"],
      ["id:x", "org-link-path"],
      ["][", "org-markup"],
      ["]]", "org-markup"],
    ]);
  });

  it("en los documentos sintéticos: ordenado, sin tramos vacíos y dentro del texto", () => {
    for (let semilla = 1; semilla <= 30; semilla++) {
      const { texto } = documentoSintetico(semilla);
      const ds = resaltar(maeOrg, texto);
      expect(ds.length).toBeGreaterThan(0);
      for (let i = 1; i < ds.length; i++) {
        const [a, b] = [ds[i - 1], ds[i]];
        expect(a && b && (a.desde < b.desde || (a.desde === b.desde && a.hasta >= b.hasta))).toBe(
          true,
        );
      }
      for (const d of ds) {
        expect(d.desde).toBeLessThan(d.hasta);
        expect(d.hasta).toBeLessThanOrEqual(texto.length);
      }
    }
  });

  it("resalta lo que semantics no daba: encabezados sin :ID:, marcado y bloques", () => {
    const texto = "* Sin id\n/cursiva/\n#+begin_src sh\necho\n#+end_src\n";
    const clases = new Set(resaltar(maeOrg, texto).map((d) => d.clase));
    for (const c of ["org-headline", "org-italic", "org-src-block"]) expect(clases).toContain(c);
  });
});

/** Un mae-org de mentira que devuelve los tramos que la prueba le da. */
function falso(kinds: string[], spans: number[]): MaeOrg {
  const r: Pick<SyntaxResult, "kinds" | "spans"> = { kinds, spans };
  return { syntax: () => r } as unknown as MaeOrg;
}

describe("resaltado: de los tramos de syntax a decoraciones (con un mae-org de mentira)", () => {
  const texto = "0123456789abcdef";

  it("la clase sale del tipo: en minúsculas y con guiones", () => {
    expect(claseDe("HEADLINE_TITLE")).toBe("org-headline-title");
    expect(claseDe("BOLD")).toBe("org-bold");
    expect(resaltar(falso(["A_B", "C"], [1, 0, 2, 0, 2, 3]), texto)).toEqual([
      { desde: 0, hasta: 2, clase: "org-c" },
      { desde: 2, hasta: 3, clase: "org-a-b" },
    ]);
  });

  it("descarta los tramos vacíos", () => {
    expect(resaltar(falso(["X"], [0, 3, 3]), texto)).toEqual([]);
  });

  it("orden: por inicio; a igual inicio, el más largo primero; a igual tramo, el de mae-org", () => {
    // Desordenado a propósito; SECTION y PARAGRAPH tienen el mismo tramo y llegan en ese orden.
    const kinds = ["SECTION", "PARAGRAPH", "A", "Z"];
    const spans = [2, 1, 3, 0, 1, 5, 3, 0, 1, 1, 1, 5];
    expect(resaltar(falso(kinds, spans), texto).map((d) => [d.desde, d.hasta, d.clase])).toEqual([
      [0, 1, "org-z"],
      [1, 5, "org-section"],
      [1, 5, "org-paragraph"],
      [1, 3, "org-a"],
    ]);
  });

  it("enOrden: por inicio y, a igual inicio, del más largo al más corto (iguales, en su orden)", () => {
    const d = (desde: number, hasta: number): Decoracion => ({ desde, hasta, clase: "x" });
    expect(enOrden([])).toBe(true);
    expect(enOrden([d(0, 5), d(0, 3), d(0, 3), d(1, 2), d(4, 9)])).toBe(true);
    expect(enOrden([d(1, 2), d(0, 5)])).toBe(false);
    // A igual inicio, el más corto antes: un hijo antes que su padre.
    expect(enOrden([d(0, 3), d(0, 5)])).toBe(false);
  });

  it("una respuesta mal formada es un error, no un resaltado a medias", () => {
    expect(() => resaltar(falso(["X"], [0, 1, 2, 0]), texto)).toThrow(/tríos/);
    expect(() => resaltar(falso(["X"], [1, 1, 2]), texto)).toThrow(/fuera de kinds/);
    expect(() => resaltar(falso(["X"], [0, 3, 2]), texto)).toThrow(/al revés/);
  });
});
