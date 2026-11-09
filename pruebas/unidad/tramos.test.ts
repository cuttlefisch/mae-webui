// SPDX-License-Identifier: GPL-3.0-or-later
// Los tramos exactos de mae-org (paquete SPAN de MAE, mae-org-v0.4.0): con `post_blank: false`, cada
// tramo de `syntax` acaba en su propio final, sin el espacio que viene detrás. La edición con el
// formato a la vista (ADR-0014) depende de esto para pintar un objeto y para saber si el cursor
// está dentro de él; sin la opción, la salida sigue siendo la de org-element (y la de v0.3.0).
import { describe, expect, it } from "vitest";
import { maeOrg } from "./maeorg";

interface Tramos {
  kinds: string[];
  spans: number[];
}

/** Los tramos de las clases que interesan, como «CLASE[inicio,fin)». */
function tramos(text: string, extra: Record<string, unknown> = {}): string[] {
  const r = (maeOrg as unknown as { syntax(p: Record<string, unknown>): Tramos }).syntax({
    text,
    ...extra,
  });
  const fuera: string[] = [];
  for (let i = 0; i < r.spans.length; i += 3) {
    const [k, s, e] = [r.spans[i] ?? 0, r.spans[i + 1] ?? 0, r.spans[i + 2] ?? 0];
    const clase = r.kinds[k] ?? "";
    if (/^(BOLD|ITALIC|UNDERLINE|STRIKE_THROUGH|CODE|VERBATIM|LINK)$/.test(clase)) {
      fuera.push(`${clase}[${String(s)},${String(e)})`);
    }
  }
  return fuera;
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
  // Con puntuación detrás no hay espacio que quitar: los dos iguales.
  ["*a*, [[https://x.example][web]].\n", ["BOLD[0,3)", "LINK[5,31)"], ["BOLD[0,3)", "LINK[5,31)"]],
];

describe("los tramos de syntax", () => {
  it("por omisión, como org-element: el tramo lleva el espacio de después", () => {
    for (const [texto, conEspacio] of CASOS) expect(tramos(texto), texto).toEqual(conEspacio);
  });

  it("con post_blank: false, cada tramo acaba en su propio final", () => {
    for (const [texto, , sinEspacio] of CASOS) {
      expect(tramos(texto, { post_blank: false }), texto).toEqual(sinEspacio);
    }
  });

  it("post_blank que no es un booleano es un error, no se lee como ausente", () => {
    expect(() => tramos("*a* b\n", { post_blank: "no" })).toThrow();
  });
});
