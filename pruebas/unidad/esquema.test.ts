// SPDX-License-Identifier: GPL-3.0-or-later
// El esquema de un texto org (src/componentes/esquema.ts): los encabezados con su nivel y su línea.
import { describe, expect, it } from "vitest";
import { esquemaDe } from "../../src/componentes/esquema.ts";

describe("esquemaDe", () => {
  it("cada encabezado con su nivel, su título limpio y su línea", () => {
    const t = "#+title: X\n* Uno\ntexto\n** TODO [#A] Dos :a:b:\n*** Tres\n*no es*\n*  \n";
    expect(esquemaDe(t)).toEqual([
      { nivel: 1, titulo: "Uno", linea: 2 },
      { nivel: 2, titulo: "Dos", linea: 4 },
      { nivel: 3, titulo: "Tres", linea: 5 },
      { nivel: 1, titulo: "", linea: 7 },
    ]);
  });
  it("lo de dentro de un bloque no es un encabezado, aunque empiece por estrellas", () => {
    const t =
      "* A\n#+begin_src sh\n* no\n#+end_src\n#+BEGIN_EXAMPLE\n** tampoco\n#+END_EXAMPLE\n* B\n";
    expect(esquemaDe(t).map((e) => e.titulo)).toEqual(["A", "B"]);
  });
  it("con \\r\\n y \\r, las mismas líneas", () => {
    expect(esquemaDe("* A\r\nx\r* B").map((e) => e.linea)).toEqual([1, 3]);
  });
  it("un bloque sin cerrar se come lo que queda (como org)", () => {
    expect(esquemaDe("* A\n#+begin_quote\n* B\n").map((e) => e.titulo)).toEqual(["A"]);
  });
});
