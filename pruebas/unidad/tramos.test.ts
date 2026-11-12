// SPDX-License-Identifier: GPL-3.0-or-later
// Los tramos exactos de mae-org (paquete SPAN de MAE, mae-org-v0.4.0): con `post_blank: false`, cada
// tramo de `syntax` y de `syntaxSection` acaba en su propio final, sin lo que viene detrás (el espacio
// tras un objeto, las líneas en blanco tras un elemento). La edición con el formato a la vista
// (ADR-0014) depende de esto para pintar un objeto y para saber si el cursor está dentro de él; sin la
// opción, la salida sigue siendo la de org-element (y la de v0.3.0).
import { describe, expect, it } from "vitest";
import type { Request, SyntaxSpans } from "mae-org";
import { maeOrg } from "./maeorg";

const OBJETOS = /^(BOLD|ITALIC|UNDERLINE|STRIKE_THROUGH|CODE|VERBATIM|LINK)$/;

/** Los tramos de las clases que interesan, como «CLASE[inicio,fin)» (inicio y fin, en bytes). */
function lista(r: SyntaxSpans, clases: RegExp): string[] {
  const fuera: string[] = [];
  for (let i = 0; i < r.spans.length; i += 3) {
    const [k, s, e] = [r.spans[i] ?? 0, r.spans[i + 1] ?? 0, r.spans[i + 2] ?? 0];
    const clase = r.kinds[k] ?? "";
    if (clases.test(clase)) fuera.push(`${clase}[${String(s)},${String(e)})`);
  }
  return fuera;
}

function tramos(text: string, extra: Partial<Request> = {}, clases = OBJETOS): string[] {
  return lista(maeOrg.syntax({ text, ...extra }), clases);
}

const CASOS: [string, string[], string[]][] = [
  // texto, con post_blank (por omisión), sin post_blank
  ["un *negrita* y más\n", ["BOLD[3,13)"], ["BOLD[3,12)"]],
  ["ver [[id:n1][Uno]] y más\n", ["LINK[4,19)"], ["LINK[4,18)"]],
  [
    "~code~ y =verb= y /it/ fin\n",
    ["CODE[0,7)", "VERBATIM[9,16)", "ITALIC[18,23)"],
    ["CODE[0,6)", "VERBATIM[9,15)", "ITALIC[18,22)"],
  ],
  [
    "_sub_ y +tach+ x\n",
    ["UNDERLINE[0,6)", "STRIKE_THROUGH[8,15)"],
    ["UNDERLINE[0,5)", "STRIKE_THROUGH[8,14)"],
  ],
  // Más de un espacio, o un tabulador: se quita todo, no un carácter.
  ["*b*  x\n", ["BOLD[0,5)"], ["BOLD[0,3)"]],
  ["*b*\tx\n", ["BOLD[0,4)"], ["BOLD[0,3)"]],
  // Bytes, no unidades UTF-16: la ñ de delante cuenta dos.
  ["ñ *b* x\n", ["BOLD[3,7)"], ["BOLD[3,6)"]],
  // Con puntuación detrás no hay espacio que quitar: los dos iguales.
  ["*a*, [[https://x.example][web]].\n", ["BOLD[0,3)", "LINK[5,31)"], ["BOLD[0,3)", "LINK[5,31)"]],
];

describe("los tramos de syntax", () => {
  it("por omisión, como org-element: el tramo lleva el espacio de después", () => {
    for (const [texto, conEspacio] of CASOS) expect(tramos(texto), texto).toEqual(conEspacio);
  });

  it("con post_blank: false, cada tramo de objeto acaba en su propio final", () => {
    for (const [texto, , sinEspacio] of CASOS) {
      expect(tramos(texto, { post_blank: false }), texto).toEqual(sinEspacio);
    }
  });

  it("también los elementos: un párrafo no se lleva las líneas en blanco de después", () => {
    const texto = "Párrafo\n\n\nOtro\n";
    expect(tramos(texto, {}, /^PARAGRAPH$/)).toEqual(["PARAGRAPH[0,11)", "PARAGRAPH[11,16)"]);
    expect(tramos(texto, { post_blank: false }, /^PARAGRAPH$/)).toEqual([
      "PARAGRAPH[0,9)",
      "PARAGRAPH[11,16)",
    ]);
  });

  it("syntaxSection da los mismos finales que syntax, con y sin post_blank", () => {
    const texto = "* H\ntexto *b*  x\n\n* H2\n";
    for (const extra of [{}, { post_blank: false }]) {
      const todo = maeOrg.syntax({ text: texto, ...extra });
      const seccion = todo.sections.find((s) => s.level === 1);
      if (!seccion) throw new Error("sin sección de nivel 1");
      const trozo = new TextDecoder().decode(
        new TextEncoder().encode(texto).slice(seccion.start, seccion.end),
      );
      const r = maeOrg.syntaxSection({ text: trozo, section: seccion, file: todo.file, ...extra });
      if ("needs_full" in r) throw new Error(`syntaxSection pide el documento: ${r.needs_full}`);
      expect(lista(r, OBJETOS), JSON.stringify(extra)).toEqual(lista(todo, OBJETOS));
    }
    expect(tramos(texto)).toEqual(["BOLD[10,15)"]);
    expect(tramos(texto, { post_blank: false })).toEqual(["BOLD[10,13)"]);
  });

  it("un encabezado que acaba en un carácter de varios bytes, con LF o con CRLF, se analiza (mae-org 0.5.0 se caía)", () => {
    // Lo encontró la prueba de ediciones al azar del resaltado por sección: "* 😀\n" (7 bytes).
    for (const titulo of ["ñ", "€", "😀", "𝄞", "a😀", "Año de diseño"])
      for (const fin of ["\n", "\r\n", ""])
        for (const texto of [`* ${titulo}${fin}`, `texto\n** ${titulo}${fin}cuerpo\n`]) {
          expect(() => maeOrg.syntax({ text: texto }), JSON.stringify(texto)).not.toThrow();
          expect(() => maeOrg.syntax({ text: texto, post_blank: false })).not.toThrow();
        }
  });

  it("post_blank null cuenta como ausente; uno que no es booleano es un error", () => {
    expect(tramos("*a* b\n", { post_blank: null } as unknown as Partial<Request>)).toEqual(
      tramos("*a* b\n"),
    );
    for (const malo of ["no", 0]) {
      expect(() => tramos("*a* b\n", { post_blank: malo } as unknown as Partial<Request>)).toThrow(
        /boolean/,
      );
    }
  });
});
