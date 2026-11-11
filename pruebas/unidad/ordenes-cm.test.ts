// SPDX-License-Identifier: GPL-3.0-or-later
// Las órdenes de formato (src/editor/ordenes-cm.ts) en un estado de CodeMirror con el
// modo puesto y los elementos de mae-org de verdad: qué escriben, qué seleccionan después, que con
// el modo quitado o en solo lectura no hacen nada, y que el prefijo de línea que miran (estrellas,
// viñeta) es el que da mae-org.
import { EditorSelection, EditorState, type StateCommand } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { formato } from "../../src/mae-org/formato";
import { formatoALaVista, ponerElementos } from "../../src/editor/formato-cm";
import {
  alternarCasilla,
  alternarEnfasis,
  alternarLista,
  alinearTabla,
  celdaSiguiente,
  celdas,
  esLineaDeTabla,
  esRegla,
  insertarTabla,
  descripcionDeEnlace,
  insertarEnlace,
  estrellas,
  ponerNivel,
  vineta,
} from "../../src/editor/ordenes-cm";
import { ariaDeAtajo } from "../../src/editor/barra";
import { filtrarNodos } from "../../src/editor/buscador-nodos";
import { documentoSintetico } from "../comun/sinteticos";
import { maeOrg } from "./maeorg";

/** «|» marca el cursor; «[» y «]», una selección (ancla, cabeza). */
function estado(conMarcas: string, opciones: { activo?: boolean; soloLectura?: boolean } = {}) {
  let texto = conMarcas;
  let sel: EditorSelection;
  const c = texto.indexOf("|");
  if (c >= 0) {
    texto = texto.slice(0, c) + texto.slice(c + 1);
    sel = EditorSelection.single(c);
  } else {
    const a = texto.indexOf("[");
    texto = texto.slice(0, a) + texto.slice(a + 1);
    const b = texto.indexOf("]", a);
    texto = texto.slice(0, b) + texto.slice(b + 1);
    sel = EditorSelection.single(a, b);
  }
  const s = EditorState.create({
    doc: texto,
    selection: sel,
    extensions: [
      EditorState.readOnly.of(opciones.soloLectura ?? false),
      formatoALaVista({
        formatear: () => Promise.resolve([]),
        inicial: () => opciones.activo ?? true,
      }),
    ],
  });
  return s.update({ effects: ponerElementos.of(formato(maeOrg, texto)) }).state;
}

/** Corre la orden y devuelve el texto con la selección marcada como en `estado` (o null si no hizo nada). */
function correr(orden: StateCommand, s: EditorState): { hecho: boolean; texto: string } {
  let nuevo = s;
  const hecho = orden({
    state: s,
    dispatch: (tr) => {
      nuevo = tr.state;
    },
  });
  const t = nuevo.doc.toString();
  const r = nuevo.selection.main;
  const texto = r.empty
    ? t.slice(0, r.head) + "|" + t.slice(r.head)
    : t.slice(0, r.from) + "[" + t.slice(r.from, r.to) + "]" + t.slice(r.to);
  return { hecho, texto };
}

const tras = (orden: StateCommand, conMarcas: string) => correr(orden, estado(conMarcas)).texto;

describe("alternarEnfasis", () => {
  const negrita = alternarEnfasis("negrita");
  const cursiva = alternarEnfasis("cursiva");

  it("envuelve lo seleccionado, sin los espacios de los bordes, y lo deja seleccionado", () => {
    expect(tras(negrita, "uno [dos] tres\n")).toBe("uno *[dos]* tres\n");
    expect(tras(cursiva, "uno[ dos ]tres\n")).toBe("uno /[dos]/ tres\n");
  });

  it("sin selección, escribe los dos marcadores con el cursor en medio", () => {
    expect(tras(negrita, "a |b\n")).toBe("a *|*b\n");
  });

  it("dentro de un énfasis de esa clase, le quita sus marcadores (los de mae-org)", () => {
    expect(tras(negrita, "x *ne|grita* y\n")).toBe("x ne|grita y\n");
    expect(tras(negrita, "x [*negrita*] y\n")).toBe("x [negrita] y\n");
    // Anidado: quita solo el de su clase.
    expect(tras(cursiva, "*a /b|/ c*\n")).toBe("*a b| c*\n");
  });

  it("dentro de un énfasis de otra clase, envuelve", () => {
    expect(tras(cursiva, "*a [b] c*\n")).toBe("*a /[b]/ c*\n");
  });

  it("una selección de varias líneas, o solo de espacios, no se toca", () => {
    expect(tras(negrita, "[a\nb]\n")).toBe("[a\nb]\n");
    expect(tras(negrita, "a[  ]b\n")).toBe("a[  ]b\n");
  });
});

describe("ponerNivel", () => {
  it("de párrafo a título, de un nivel a otro y de vuelta a párrafo", () => {
    expect(tras(ponerNivel(1), "Hola|\n")).toBe("* Hola|\n");
    expect(tras(ponerNivel(2), "* Ho|la\n")).toBe("** Ho|la\n");
    expect(tras(ponerNivel(0), "*** TODO Ho|la :x:\n")).toBe("TODO Ho|la :x:\n");
  });

  it("un énfasis al principio no es un encabezado; una viñeta se cambia por las estrellas", () => {
    expect(tras(ponerNivel(1), "*b*| y\n")).toBe("* *b*| y\n");
    expect(tras(ponerNivel(1), "- [ ] a|\n")).toBe("* [ ] a|\n");
  });

  it("cada línea de la selección, una vez", () => {
    // Lo escrito al principio queda fuera de la selección, como al teclear.
    expect(tras(ponerNivel(3), "[a\n* b]\nc\n")).toBe("*** [a\n*** b]\nc\n");
  });

  it("lo que ya tiene ese nivel no cambia", () => {
    const { hecho, texto } = correr(ponerNivel(1), estado("* a|\n"));
    expect(hecho).toBe(true);
    expect(texto).toBe("* a|\n");
  });
});

describe("alternarLista", () => {
  it("pone y quita la viñeta, con la sangría", () => {
    expect(tras(alternarLista, "uno|\n")).toBe("- uno|\n");
    expect(tras(alternarLista, "  - uno|\n")).toBe("  uno|\n");
    expect(tras(alternarLista, "+ uno|\n")).toBe("uno|\n");
  });
  it("una viñeta con número pasa a «-»; un encabezado pierde las estrellas", () => {
    expect(tras(alternarLista, "12) uno|\n")).toBe("- uno|\n");
    expect(tras(alternarLista, "** uno|\n")).toBe("- uno|\n");
  });
});

describe("alternarCasilla", () => {
  it("marca y desmarca la casilla de un elemento", () => {
    expect(tras(alternarCasilla, "- [ ] a|\n")).toBe("- [X] a|\n");
    expect(tras(alternarCasilla, "1. [X] a|\n")).toBe("1. [ ] a|\n");
  });
  it("a un elemento sin casilla se la pone; a otra línea, la viñeta y la casilla", () => {
    expect(tras(alternarCasilla, "- a|\n")).toBe("- [ ] a|\n");
    expect(tras(alternarCasilla, "-|\n")).toBe("-| [ ]\n");
    expect(tras(alternarCasilla, "a|\n")).toBe("- [ ] a|\n");
    expect(tras(alternarCasilla, "* a|\n")).toBe("- [ ] a|\n");
  });
});

describe("las órdenes, solo con el modo puesto y si se puede escribir", () => {
  const todas: [string, StateCommand][] = [
    ["negrita", alternarEnfasis("negrita")],
    ["nivel", ponerNivel(1)],
    ["lista", alternarLista],
    ["casilla", alternarCasilla],
  ];
  for (const [nombre, orden] of todas) {
    it(`${nombre}: con el modo quitado, false (la tecla sigue a CodeMirror) y nada escrito`, () => {
      expect(correr(orden, estado("[a]\n", { activo: false }))).toEqual({
        hecho: false,
        texto: "[a]\n",
      });
    });
    it(`${nombre}: en solo lectura, false y nada escrito`, () => {
      expect(correr(orden, estado("[a]\n", { soloLectura: true }))).toEqual({
        hecho: false,
        texto: "[a]\n",
      });
    });
  }
});

describe("el prefijo de línea es el que da mae-org", () => {
  /** Las líneas que mae-org abre con STARS o con BULLET, y en qué columna acaba la viñeta. */
  function deMaeOrg(texto: string): { estrellas: Set<number>; vinetas: Map<number, number> } {
    const r = maeOrg.syntax({ text: texto, post_blank: false });
    const bytes = new TextEncoder().encode(texto);
    const lineaDe = (b: number) =>
      new TextDecoder().decode(bytes.slice(0, b)).split("\n").length - 1;
    const colDe = (b: number) => {
      const antes = new TextDecoder().decode(bytes.slice(0, b));
      return antes.length - (antes.lastIndexOf("\n") + 1);
    };
    const e = new Set<number>();
    const v = new Map<number, number>();
    for (let i = 0; i < r.spans.length; i += 3) {
      const tipo = r.kinds[r.spans[i] ?? -1];
      const ini = r.spans[i + 1] ?? 0;
      const fin = r.spans[i + 2] ?? 0;
      if (tipo === "STARS") e.add(lineaDe(ini));
      if (tipo === "BULLET") v.set(lineaDe(ini), colDe(fin));
    }
    return { estrellas: e, vinetas: v };
  }

  const LINEAS = [
    "* a",
    "*",
    "** ",
    "*\tb",
    "*b*",
    "**b",
    " * no",
    "- a",
    "-",
    "-a",
    "+ a",
    "  * a",
    "1. a",
    "10) a",
    "1.a",
    "a. b",
    "- [ ] a",
    "\t- a",
  ];

  it("en líneas sueltas: las estrellas y la viñeta, como mae-org", () => {
    const distintas: string[] = [];
    for (const l of LINEAS) {
      // Detrás de un párrafo, para que una viñeta suelta no cambie de contexto.
      const m = deMaeOrg(`p\n\n${l}\n`);
      if (estrellas(l) > 0 !== m.estrellas.has(2)) distintas.push(`estrellas «${l}»`);
      const v = vineta(l);
      if ((v ? v.sangria + v.largo : null) !== (m.vinetas.get(2) ?? null))
        distintas.push(`viñeta «${l}»: ${JSON.stringify(v)} / ${String(m.vinetas.get(2))}`);
    }
    expect(distintas).toEqual([]);
  });

  it("en los documentos sintéticos, línea a línea", () => {
    for (let semilla = 1; semilla <= 30; semilla++) {
      const { texto } = documentoSintetico(semilla);
      const m = deMaeOrg(texto);
      texto.split("\n").forEach((l, n) => {
        if (estrellas(l) > 0)
          expect(m.estrellas.has(n), `semilla ${String(semilla)}, «${l}»`).toBe(true);
        else expect(m.estrellas.has(n), `semilla ${String(semilla)}, «${l}»`).toBe(false);
      });
    }
  });
});

describe("la barra", () => {
  it("los atajos, como los pide aria-keyshortcuts", () => {
    expect(ariaDeAtajo("Mod-b")).toBe("Control+B");
    expect(ariaDeAtajo("Mod-Shift-8")).toBe("Control+Shift+8");
    expect(ariaDeAtajo("Mod-Alt-0")).toBe("Control+Alt+0");
  });
});

describe("el enlace a otro nodo", () => {
  const nodo = { id: "0f000000-0000-4000-8000-0000000000a1", titulo: "La [otra] página" };
  it("la descripción, sin corchetes y en una línea", () => {
    expect(descripcionDeEnlace("a [b] c\n d")).toBe("a (b) c d");
  });
  it("una selección de una línea pasa a ser la descripción; el cursor, tras el enlace", () => {
    expect(tras(insertarEnlace(nodo), "Ver [esto] ya\n")).toBe(`Ver [[id:${nodo.id}][esto]]| ya\n`);
  });
  it("sin selección, el título del nodo (sin corchetes) en el cursor", () => {
    expect(tras(insertarEnlace(nodo), "Ver | ya\n")).toBe(
      `Ver [[id:${nodo.id}][La (otra) página]]| ya\n`,
    );
  });
  it("una selección de varias líneas no se toca: el enlace va en el cursor", () => {
    expect(tras(insertarEnlace(nodo), "[a\nb]\n")).toBe(
      `a\nb[[id:${nodo.id}][La (otra) página]]|\n`,
    );
  });
  it("un nodo sin título: la descripción es su ID", () => {
    expect(tras(insertarEnlace({ id: "x", titulo: "" }), "|\n")).toBe("[[id:x][x]]|\n");
  });
  it("con el modo quitado o en solo lectura, nada", () => {
    expect(correr(insertarEnlace(nodo), estado("|\n", { activo: false }))).toEqual({
      hecho: false,
      texto: "|\n",
    });
    expect(correr(insertarEnlace(nodo), estado("|\n", { soloLectura: true }))).toEqual({
      hecho: false,
      texto: "|\n",
    });
  });
});

describe("filtrarNodos", () => {
  const nodos = [
    { id: "n1", titulo: "Receta de galletas" },
    { id: "n2", titulo: "Viaje a Lisboa" },
    { id: "n3", titulo: "Apuntes: receta del pan" },
    { id: "abc-mapas", titulo: "Mapas" },
  ];
  it("sin mayúsculas ni acentos, todas las palabras, y primero lo que empieza por lo escrito", () => {
    expect(filtrarNodos(nodos, "RECETA").map((n) => n.id)).toEqual(["n1", "n3"]);
    expect(filtrarNodos(nodos, "receta pan").map((n) => n.id)).toEqual(["n3"]);
    expect(filtrarNodos(nodos, "map").map((n) => n.id)).toEqual(["abc-mapas"]);
  });
  it("sin consulta, por título; y como mucho `maximo`", () => {
    expect(filtrarNodos(nodos, "").map((n) => n.id)).toEqual(["n3", "abc-mapas", "n1", "n2"]);
    expect(filtrarNodos(nodos, "", 2)).toHaveLength(2);
  });
});

describe("las tablas", () => {
  // Aquí «‸» marca el cursor: «|» es de la tabla.
  const enTabla = (orden: StateCommand, conCursor: string) => {
    const c = conCursor.indexOf("‸");
    const texto = conCursor.slice(0, c) + conCursor.slice(c + 1);
    const s = EditorState.create({
      doc: texto,
      selection: EditorSelection.single(c),
      extensions: [formatoALaVista({ formatear: () => Promise.resolve([]), inicial: () => true })],
    });
    let nuevo = s;
    orden({
      state: s,
      dispatch: (tr) => {
        nuevo = tr.state;
      },
    });
    const t = nuevo.doc.toString();
    const h = nuevo.selection.main.head;
    return t.slice(0, h) + "‸" + t.slice(h);
  };
  it("alinearTabla: columnas a la medida, celdas que faltan, reglas, sangría y grafemas", () => {
    expect(alinearTabla(["  | a | bbb |", "|-", "| ñandú |", "| x | y | z |"])).toEqual([
      "  | a     | bbb |   |",
      "  |-------+-----+---|",
      "  | ñandú |     |   |",
      "  | x     | y   | z |",
    ]);
    // Una «ñ» con su tilde aparte (dos puntos de código) ocupa una columna, como la compuesta.
    expect(alinearTabla(["| ñ |", "| ab |"])).toEqual(["| ñ  |", "| ab |"]);
  });

  it("Tab va a la celda siguiente y alinea; salta la regla; desde la última celda, una fila nueva", () => {
    expect(enTabla(celdaSiguiente(1), "| a‸ | bb |\n|-\n| c | d |\n")).toBe(
      "| a | ‸bb |\n|---+----|\n| c | d  |\n",
    );
    expect(enTabla(celdaSiguiente(1), "| a | b‸ |\n|-\n| c | d |\n")).toBe(
      "| a | b |\n|---+---|\n| ‸c | d |\n",
    );
    expect(enTabla(celdaSiguiente(1), "| a | b |\n| c | d‸ |\n")).toBe(
      "| a | b |\n| c | d |\n| ‸  |   |\n",
    );
  });

  it("Mayús+Tab, a la anterior; en la primera, se queda", () => {
    expect(enTabla(celdaSiguiente(-1), "| a | b |\n| c | ‸d |\n")).toBe("| a | b |\n| ‸c | d |\n");
    expect(enTabla(celdaSiguiente(-1), "| a | b |\n| ‸c | d |\n")).toBe("| a | ‸b |\n| c | d |\n");
    expect(enTabla(celdaSiguiente(-1), "| ‸a | b |\n")).toBe("| ‸a | b |\n");
  });

  it("fuera de una tabla, o con el modo quitado, Tab no es suyo", () => {
    expect(correr(celdaSiguiente(1), estado("texto|\n"))).toEqual({
      hecho: false,
      texto: "texto|\n",
    });
    const s = EditorState.create({
      doc: "| a | b |\n",
      extensions: [formatoALaVista({ formatear: () => Promise.resolve([]), inicial: () => false })],
    });
    expect(celdaSiguiente(1)({ state: s, dispatch: () => undefined })).toBe(false);
  });

  it("insertarTabla: en una línea vacía, ahí; si no, debajo; el cursor, en la primera celda del cuerpo", () => {
    const tabla =
      "| Columna 1 | Columna 2 |\n|-----------+-----------|\n| ‸          |           |";
    expect(enTabla(insertarTabla, "‸\n")).toBe(`${tabla}\n`);
    expect(enTabla(insertarTabla, "Hola‸\n")).toBe(`Hola\n${tabla}\n`);
  });

  it("las líneas de tabla y sus celdas son las de mae-org", () => {
    const texto = "p\n| a | b |\n|---+---|\n|c|d|e|\n  | sangría |\nno | es\n|\n||\n| |\n";
    const r = maeOrg.syntax({ text: texto, post_blank: false });
    const lineas = texto.split("\n");
    const inicio = (n: number) =>
      lineas.slice(0, n).reduce((s, l) => s + Buffer.byteLength(l) + 1, 0);
    const filas = new Map<number, number>();
    for (let i = 0; i < r.spans.length; i += 3) {
      const tipo = r.kinds[r.spans[i] ?? -1];
      const ini = r.spans[i + 1] ?? 0;
      const n = lineas.findIndex((_, k) => inicio(k) <= ini && ini < inicio(k + 1));
      if (tipo === "TABLE_ROW") filas.set(n, filas.get(n) ?? 0);
      if (tipo === "TABLE_CELL") filas.set(n, (filas.get(n) ?? 0) + 1);
    }
    lineas.forEach((l, n) => {
      expect(esLineaDeTabla(l), `«${l}»`).toBe(filas.has(n));
      if (filas.has(n) && !esRegla(l)) expect(celdas(l).length, `«${l}»`).toBe(filas.get(n));
    });
  });
});
