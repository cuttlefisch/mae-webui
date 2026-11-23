// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que la batería de paridad lee de la fijación (pruebas/paridad/fijacion.ts).
import { describe, expect, it } from "vitest";
import {
  bloquesDe,
  destinosDe,
  diaValido,
  entrantes,
  ordenDelCanal,
  esRelativa,
  nodosDe,
  palabrasUnicas,
  propiedadesDeFichero,
  refresco,
  rutaSegura,
} from "../paridad/fijacion.ts";

describe("nodosDe", () => {
  const org = [
    ":PROPERTIES:",
    ":ID: f1",
    ":END:",
    "#+title: Una página",
    "#+filetags: :buena:otra_2:ruta/como:*negrita*:",
    "",
    "* Primera sección :etiqueta:",
    ":PROPERTIES:",
    ":ID: s1",
    ":END:",
    "texto",
    "** Sin ID",
    "* Segunda",
    "  :PROPERTIES:",
    "  :ID: s2",
    "  :END:",
  ].join("\n");

  it("da el ID del fichero, con su título, y los de sección con el texto de su encabezado", () => {
    const r = nodosDe("a/b.org", org);
    expect(r.pagina).toMatchObject({ id: "f1", archivo: "a/b.org", titulo: "Una página" });
    expect(r.nodos).toEqual([
      { id: "f1", archivo: "a/b.org", titulo: "Una página", seccion: false, cuerpo: "" },
      { id: "s1", archivo: "a/b.org", titulo: "Primera sección", seccion: true, cuerpo: "texto\n" },
      { id: "s2", archivo: "a/b.org", titulo: "Segunda", seccion: true, cuerpo: "" },
    ]);
  });

  it("separa las etiquetas de lo que no lo es (P-73)", () => {
    const r = nodosDe("a/b.org", org);
    expect(r.pagina?.etiquetas).toEqual(["buena", "otra_2"]);
    expect(r.pagina?.noEtiquetas).toEqual(["ruta/como", "*negrita*"]);
  });

  it("un fichero sin ID antes del primer encabezado no es una página", () => {
    const r = nodosDe("x.org", "#+title: X\n* S\n:PROPERTIES:\n:ID: s9\n:END:\n");
    expect(r.pagina).toBeNull();
    expect(r.nodos.map((n) => n.id)).toEqual(["s9"]);
  });
});

describe("refresco", () => {
  it.each([
    ["0; url=./x", { retraso: 0, url: "./x" }],
    ["0;URL='../a/b#c'", { retraso: 0, url: "../a/b#c" }],
    ['5, url="y"', { retraso: 5, url: "y" }],
  ])("%s", (c, r) => {
    expect(refresco(c)).toEqual(r);
  });
  it.each(["0", "0; url=", "url=./x", ""])("sin URL: %s", (c) => {
    expect(refresco(c)).toBeNull();
  });
});

describe("esRelativa", () => {
  it.each(["./a", "../a", "a/b", "#s"])("%s, sí", (u) => {
    expect(esRelativa(u)).toBe(true);
  });
  it.each(["/a", "//h/a", "https://h/a", "javascript:x"])("%s, no", (u) => {
    expect(esRelativa(u)).toBe(false);
  });
});

describe("rutaSegura (P-08)", () => {
  it.each(["a.org", "a/b.org"])("%s, sí", (r) => {
    expect(rutaSegura(r)).toBe(true);
  });
  it.each(["", "../a.org", "a/../b.org", ".a.org", "a//b.org", "a\\b.org", "/a.org"])(
    "%s, no",
    (r) => {
      expect(rutaSegura(r)).toBe(false);
    },
  );
});

describe("destinosDe y entrantes (P-36)", () => {
  it("toma los [[id:…]] del texto, una vez cada uno, y no los de un bloque", () => {
    const t = [
      "[[id:a][A]] y [[id:b]] y otra vez [[id:a][A]]",
      "#+begin_src org",
      "[[id:c][en el código]]",
      "#+end_src",
      "#+BEGIN_EXAMPLE",
      "[[id:d]]",
      "#+END_EXAMPLE",
    ].join("\n");
    expect(destinosDe(t)).toEqual(["a", "b"]);
  });
  it("cuenta los enlaces de un bloque especial, que no es texto literal", () => {
    const t = [
      "#+begin_note",
      "Una nota que enlaza [[id:n][aquí]].",
      "#+end_note",
      "#+begin_src sh",
      "[[id:c]]",
      "#+end_src",
    ].join("\n");
    expect(destinosDe(t)).toEqual(["n"]);
  });
  it("cuenta como entrante el enlace a una sección, y nunca a la propia página", () => {
    const p = (id: string, archivo: string, titulo: string, destinos: string[]) => ({
      id,
      archivo,
      titulo,
      etiquetas: [],
      noEtiquetas: [],
      destinos,
      texto: "",
      actualizada: null,
      propiedades: {},
    });
    const paginas = [
      p("x", "x.org", "X", ["y"]),
      p("y", "y.org", "Y", ["y", "x#no"]),
      p("z", "z.org", "Z", ["ys"]),
    ];
    const nodos = [
      { id: "x", archivo: "x.org", titulo: "X", seccion: false, cuerpo: "" },
      { id: "y", archivo: "y.org", titulo: "Y", seccion: false, cuerpo: "" },
      { id: "ys", archivo: "y.org", titulo: "Sección", seccion: true, cuerpo: "" },
      { id: "z", archivo: "z.org", titulo: "Z", seccion: false, cuerpo: "" },
    ];
    expect(entrantes({ paginas, nodos }, "y")).toEqual(["X", "Z"]);
    expect(entrantes({ paginas, nodos }, "x")).toEqual([]);
  });
});

describe("palabrasUnicas (P-32, P-34)", () => {
  it("da las de 6 letras o más que no salen en los otros, sin mayúsculas y ordenadas", () => {
    expect(palabrasUnicas("Zebrafish banana Ornitorrinco corto", ["BANANA split"])).toEqual([
      "ornitorrinco",
      "zebrafish",
    ]);
  });
});

describe("diaValido y ordenDelCanal (P-75)", () => {
  it.each(["2026-03-01", "2024-02-29"])("%s, sí", (d) => {
    expect(diaValido(d)).toBe(d);
  });
  it.each(["2026-02-30", "2025-02-29", "2026-3-1", "the third of March", ""])("%s, no", (d) => {
    expect(diaValido(d)).toBeNull();
  });
  it("de la más reciente a la más vieja, y las sin fecha al final", () => {
    expect(
      ordenDelCanal([
        { id: "a", actualizada: "2026-01-02" },
        { id: "sin", actualizada: null },
        { id: "b", actualizada: "2026-03-01" },
        { id: "c", actualizada: "2025-12-31" },
      ]),
    ).toEqual(["b", "a", "c", "sin"]);
  });
});

describe("bloquesDe (P-105 a P-108)", () => {
  it("da cada bloque con su lengua y su texto exacto, y deshace el escape de org", () => {
    const t = [
      "* Algo",
      "#+begin_src sh :results none",
      'echo "x"   ',
      "\tdos",
      "",
      ",* no es un encabezado",
      ",#+no es una palabra clave",
      "#+end_src",
      "#+BEGIN_SRC",
      "sin lengua",
      "#+END_SRC",
    ].join("\n");
    expect(bloquesDe(t)).toEqual([
      {
        lengua: "sh",
        texto: 'echo "x"   \n\tdos\n\n* no es un encabezado\n#+no es una palabra clave',
      },
      { lengua: "", texto: "sin lengua" },
    ]);
  });
});

describe("propiedadesDeFichero (P-154)", () => {
  it("lee el cajón de fichero, con las claves en mayúsculas y los valores sin espacios a los lados", () => {
    const t = [
      "#+title: T",
      ":PROPERTIES:",
      ":ID:   abc ",
      ":state: draft",
      ":UPDATED: 2026-01-02",
      ":VACIA:",
      ":END:",
      "x",
    ].join("\n");
    expect(propiedadesDeFichero(t)).toEqual({
      ID: "abc",
      STATE: "draft",
      UPDATED: "2026-01-02",
      VACIA: "",
    });
  });
  it("no toma el cajón de una sección, ni uno sin cerrar", () => {
    expect(propiedadesDeFichero("* S\n:PROPERTIES:\n:ID: s\n:END:\n")).toEqual({});
    expect(propiedadesDeFichero(":PROPERTIES:\n:ID: a\n* S\n:END:\n")).toEqual({});
  });
  it("con la clave repetida, se queda con la última", () => {
    expect(propiedadesDeFichero(":PROPERTIES:\n:A: 1\n:A: 2\n:END:\n")).toEqual({ A: "2" });
  });
});
