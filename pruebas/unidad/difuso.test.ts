// SPDX-License-Identifier: GPL-3.0-or-later
// La búsqueda difusa del buscador de nodos (src/editor/difuso.ts): sin mayúsculas ni
// acentos, el orden (empieza, empieza una palabra, dentro, subsecuencia), los empates, el título antes
// que un alias, una etiqueta o el ID, lo que se resalta, y que con mil nodos va de sobra a tiempo.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  buscarNodos,
  listasPreparadas,
  normalizar,
  type NodoBuscable,
} from "../../src/editor/difuso";

const ids = (r: { nodo: { id: string } }[]) => r.map((e) => e.nodo.id);
/** Lo resaltado de cada resultado, como texto. */
const resaltado = (r: { texto: string; resaltar: [number, number][] }) =>
  r.resaltar.map(([a, b]) => r.texto.slice(a, b));

describe("normalizar", () => {
  it("quita mayúsculas, acentos y diéresis (también escritos aparte), y aplica la compatibilidad", () => {
    expect(normalizar("Camión ÑANDÚ pingüino")).toBe("camion nandu pinguino");
    expect(normalizar("ñandú")).toBe("nandu");
    expect(normalizar("ﬁn")).toBe("fin");
    expect(normalizar("a\tb c")).toBe("a b c");
  });
});

describe("buscarNodos", () => {
  const camion = { id: "c1", titulo: "Camión de bomberos" };
  const nodos: NodoBuscable[] = [
    { id: "e1", titulo: "Escampada" },
    { id: "d1", titulo: "Casa del mar" },
    { id: "b1", titulo: "Viejo camión" },
    camion,
    { id: "o1", titulo: "Otro" },
  ];

  it("sin mayúsculas ni acentos: «camion» encuentra «Camión»; «nandu», «ñandú»; y al revés", () => {
    expect(ids(buscarNodos(nodos, "camion"))).toEqual(["c1", "b1"]);
    expect(ids(buscarNodos(nodos, "CAMIÓN"))).toEqual(["c1", "b1"]);
    const aves = [{ id: "n", titulo: "El ñandú" }];
    expect(ids(buscarNodos(aves, "nandu"))).toEqual(["n"]);
    expect(ids(buscarNodos(aves, "ÑANDU"))).toEqual(["n"]);
    // Con la tilde escrita aparte, en el título o en la consulta.
    expect(ids(buscarNodos([{ id: "m", titulo: "ñandú" }], "ñandú"))).toEqual(["m"]);
    expect(ids(buscarNodos(aves, "ñandu"))).toEqual(["n"]);
  });

  it("el orden: empieza por lo escrito, lo escrito empieza una palabra, dentro de una palabra, subsecuencia", () => {
    expect(ids(buscarNodos(nodos, "cam"))).toEqual(["c1", "b1", "e1", "d1"]);
    expect(resaltado(buscarNodos(nodos, "cam")[3] ?? { texto: "", resaltar: [] })).toEqual([
      "C",
      "a",
      "m",
    ]);
  });

  it("en la subsecuencia, las letras más juntas primero", () => {
    const r = buscarNodos(
      [
        { id: "lejos", titulo: "pa ... ... ... dc" },
        { id: "cerca", titulo: "xpxdxc" },
      ],
      "pdc",
    );
    expect(ids(r)).toEqual(["cerca", "lejos"]);
  });

  it("varias palabras: cada una empieza una palabra del mismo campo, en cualquier orden", () => {
    const notas = [
      { id: "n1", titulo: "Receta de galletas" },
      { id: "n3", titulo: "Apuntes: receta del pan" },
    ];
    expect(ids(buscarNodos(notas, "rec pan"))).toEqual(["n3"]);
    expect(ids(buscarNodos(notas, "pan rec"))).toEqual(["n3"]);
    // Cada palabra al empezar una palabra va antes que cada una dentro de otra (aunque estén antes en
    // el título); y dentro, en cualquier orden, también vale (no es una subsecuencia).
    const dentro = { id: "d", titulo: "Arec ypan" };
    expect(ids(buscarNodos([...notas, dentro], "rec pan"))).toEqual(["n3", "d"]);
    expect(ids(buscarNodos([dentro], "pan rec"))).toEqual(["d"]);
    expect(resaltado(buscarNodos(notas, "rec pan")[0] ?? { texto: "", resaltar: [] })).toEqual([
      "rec",
      "pan",
    ]);
  });

  it("los empates, por el título en orden alfabético español y luego por el ID (no por el orden de la lista)", () => {
    const n = [
      { id: "z", titulo: "Nube" },
      { id: "y", titulo: "Ñandú" },
      { id: "x", titulo: "nabo" },
      { id: "b", titulo: "Ñandú" },
      { id: "a", titulo: "Ñandú" },
    ];
    expect(ids(buscarNodos(n, "n"))).toEqual(["x", "z", "a", "b", "y"]);
    expect(ids(buscarNodos([...n].reverse(), "n"))).toEqual(["x", "z", "a", "b", "y"]);
  });

  it("sin consulta, todos por orden alfabético del título, y como mucho `maximo`, sin resaltar nada", () => {
    expect(ids(buscarNodos(nodos, ""))).toEqual(["c1", "d1", "e1", "o1", "b1"]);
    expect(ids(buscarNodos(nodos, "   "))).toEqual(["c1", "d1", "e1", "o1", "b1"]);
    expect(buscarNodos(nodos, "", 2)).toHaveLength(2);
    expect(buscarNodos(nodos, "c", 2)).toHaveLength(2);
    expect(buscarNodos(nodos, "").every((e) => e.resaltar.length === 0)).toBe(true);
  });

  it("los alias: encuentran el nodo y dicen que casó un alias; a igual nivel, el título va antes", () => {
    const n: NodoBuscable[] = [
      { id: "f", titulo: "Vehículo de reparto", alias: ["Furgoneta"] },
      { id: "g", titulo: "Furgón blindado" },
    ];
    const r = buscarNodos(n, "furgo");
    expect(ids(r)).toEqual(["g", "f"]);
    expect(r[1]).toMatchObject({ campo: "alias", texto: "Furgoneta", resaltar: [[0, 5]] });
    // Un alias que empieza por lo escrito va antes que un título que solo lo tiene dentro.
    expect(ids(buscarNodos([...n, { id: "h", titulo: "Mi furgo" }], "furgo"))).toEqual([
      "g",
      "f",
      "h",
    ]);
  });

  it("las etiquetas, detrás de los alias", () => {
    const n: NodoBuscable[] = [
      { id: "t", titulo: "Uno", etiquetas: ["senderismo"] },
      { id: "a", titulo: "Dos", alias: ["Sendero"] },
    ];
    const r = buscarNodos(n, "send");
    expect(ids(r)).toEqual(["a", "t"]);
    expect(r[1]).toMatchObject({ campo: "etiqueta", texto: "senderismo" });
  });

  it("el ID: por el principio, una parte o dentro, pero no como subsecuencia (con hexadecimales casaría casi todo)", () => {
    const uuid = "0f3a9c2e-1b7d-4c8e-9a5f-6d2e8b1c4a70";
    const n = [{ id: uuid, titulo: "Alpaca" }];
    expect(buscarNodos(n, "0f3a")[0]).toMatchObject({ campo: "id", resaltar: [[0, 4]] });
    expect(ids(buscarNodos(n, "4c8e"))).toEqual([uuid]);
    expect(ids(buscarNodos(n, "a9c2"))).toEqual([uuid]);
    expect(ids(buscarNodos(n, "0f1b"))).toEqual([]);
    // En el título, la subsecuencia sí vale.
    expect(ids(buscarNodos(n, "aca"))).toEqual([uuid]);
  });

  it("lo resaltado cubre el carácter del original entero: la tilde escrita aparte, la ligadura, fuera del plano básico", () => {
    const [a] = buscarNodos([{ id: "1", titulo: "Camión" }], "camion");
    expect(a?.resaltar).toEqual([[0, 7]]);
    const [b] = buscarNodos([{ id: "2", titulo: "𝄞 ﬁn" }], "fi");
    expect(b ? resaltado(b) : null).toEqual(["ﬁ"]);
    const [c] = buscarNodos([{ id: "3", titulo: "𝄞 Ñu" }], "nu");
    expect(c ? resaltado(c) : null).toEqual(["Ñu"]);
  });

  it("propiedad: un trozo de cualquier título lo encuentra, y lo resaltado, normalizado, es la consulta", () => {
    const letra = fc.constantFrom(..."aábcñnÑoóuüAZ-·.1".split(""), "ñ", "ó");
    fc.assert(
      fc.property(
        fc.array(letra, { minLength: 1, maxLength: 12 }),
        fc.nat(),
        fc.nat(),
        (letras, x, y) => {
          const titulo = letras.join("");
          const desde = x % letras.length;
          const hasta = desde + 1 + (y % (letras.length - desde));
          const q = normalizar(letras.slice(desde, hasta).join(""));
          if (q === "") return;
          const [r] = buscarNodos([{ id: "_", titulo }], q);
          expect(r?.campo).toBe("titulo");
          expect(normalizar(r ? resaltado(r).join("") : "")).toBe(q);
        },
      ),
    );
  });

  it("una lista se prepara una vez: buscar otra vez en ella no la vuelve a preparar; una lista nueva, sí", () => {
    const lista = [{ id: "1", titulo: "Uno" }];
    const antes = listasPreparadas();
    buscarNodos(lista, "u");
    buscarNodos(lista, "un");
    buscarNodos(lista, "");
    expect(listasPreparadas()).toBe(antes + 1);
    buscarNodos([...lista], "u");
    expect(listasPreparadas()).toBe(antes + 2);
  });

  it("con mil nodos (y sus alias y etiquetas), preparar y cada búsqueda van de sobra a tiempo", () => {
    // Lo medido en local, cargado: preparar mil nodos, unos 50 ms la primera vez; cada búsqueda,
    // 1 ms o menos. Los topes dejan diez veces más: lo que se busca es que no se cuele algo
    // cuadrático, no medir.
    const palabras = ["camión", "cerámica", "cartas", "ñandú", "rana", "bosque", "ruta", "atlas"];
    const p = (i: number) => palabras[i % palabras.length] ?? "";
    const mil = Array.from({ length: 1000 }, (_, i) => ({
      id: `0f000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      titulo: `${p(i)} de ${p(i * 7)} ${p(i * 3)} ${String(i)}`,
      alias: [`${p(i * 5)} ${p(i + 1)}`],
      etiquetas: [p(i * 11)],
    }));
    let t = performance.now();
    buscarNodos(mil, "");
    expect(performance.now() - t).toBeLessThan(500);
    const consultas = ["c", "ca", "cam", "camion", "cer car", "pdc", "nandu", "zzz", "0f00", "12"];
    t = performance.now();
    for (let vuelta = 0; vuelta < 5; vuelta++) for (const q of consultas) buscarNodos(mil, q);
    expect((performance.now() - t) / (5 * consultas.length)).toBeLessThan(20);
  });
});
