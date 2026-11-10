// SPDX-License-Identifier: GPL-3.0-or-later
// Los elementos del formato a la vista (src/mae-org/formato.ts) con mae-org de verdad: los
// marcadores son los tramos exactos de mae-org (post_blank: false), en unidades UTF-16.
import type { MaeOrg, SyntaxResult } from "mae-org";
import { describe, expect, it } from "vitest";
import { formato, type ElementoFormato } from "../../src/mae-org/formato";
import { documentoSintetico } from "../comun/sinteticos";
import { maeOrg } from "./maeorg";

/** Cada elemento como texto: «clase[lo que cubre] oculto: a|b». */
function leer(texto: string, es: ElementoFormato[]): string[] {
  return es.map((e) => {
    const nombre = e.tipo === "enfasis" ? e.clase : `h${String(e.nivel)}`;
    const ocultos = e.ocultos.map((o) => texto.slice(o.desde, o.hasta)).join("|");
    return `${nombre}[${texto.slice(e.desde, e.hasta)}] oculto: ${ocultos}`;
  });
}

const de = (texto: string) => leer(texto, formato(maeOrg, texto));

describe("formato con mae-org real", () => {
  it("los marcadores de cada énfasis, sin el espacio de después", () => {
    expect(de("un *negrita*  y ~co de~ =v= _s_ +t+ /c/\n")).toEqual([
      "negrita[*negrita*] oculto: *|*",
      "codigo[~co de~] oculto: ~|~",
      "literal[=v=] oculto: =|=",
      "subrayado[_s_] oculto: _|_",
      "tachado[+t+] oculto: +|+",
      "cursiva[/c/] oculto: /|/",
    ]);
  });

  it("en unidades UTF-16: con caracteres de varios bytes delante, los tramos son los suyos", () => {
    const texto = "ñ *b*\n";
    expect(formato(maeOrg, texto)).toEqual([
      {
        tipo: "enfasis",
        clase: "negrita",
        desde: 2,
        hasta: 5,
        ocultos: [
          { desde: 2, hasta: 3 },
          { desde: 4, hasta: 5 },
        ],
      },
    ]);
    // Con un par sustituto (4 bytes, 2 unidades) y un carácter de 3 bytes.
    expect(de("𝄞 € *b* x\n")).toEqual(["negrita[*b*] oculto: *|*"]);
  });

  it("anidados: cada énfasis con sus propios marcadores", () => {
    expect(de("*a /b/ c*\n")).toEqual([
      "negrita[*a /b/ c*] oculto: *|*",
      "cursiva[/b/] oculto: /|/",
    ]);
    const texto = "*/a/*\n";
    expect(formato(maeOrg, texto).flatMap((e) => e.ocultos.map((o) => o.desde))).toEqual([
      0, 4, 1, 3,
    ]);
  });

  it("los encabezados: el nivel, y se ocultan las estrellas con el espacio hasta lo que sigue", () => {
    expect(de("* Uno\n** Dos *b*\n***  TODO Tres :x:\n* \n")).toEqual([
      "h1[*] oculto: * ",
      "h2[**] oculto: ** ",
      "negrita[*b*] oculto: *|*",
      "h3[***] oculto: ***  ",
      // Sin nada detrás, solo las estrellas.
      "h1[*] oculto: *",
    ]);
    expect(de("* COMMENT x\n* [#A] y\n* :etq:\n")).toEqual([
      "h1[*] oculto: * ",
      "h1[*] oculto: * ",
      "h1[*] oculto: * ",
    ]);
  });

  it("lo que no es énfasis ni encabezado no da elementos (un enlace, un bloque, una lista)", () => {
    expect(de("[[id:x][d]] y\n- a\n#+begin_src\n*b*\n#+end_src\n")).toEqual([]);
  });

  it("en los documentos sintéticos: cada oculto dentro de su elemento y del texto", () => {
    for (let semilla = 1; semilla <= 30; semilla++) {
      const { texto } = documentoSintetico(semilla);
      for (const e of formato(maeOrg, texto)) {
        expect(e.desde).toBeLessThan(e.hasta);
        for (const o of e.ocultos) {
          expect(o.desde).toBeLessThan(o.hasta);
          expect(o.hasta).toBeLessThanOrEqual(texto.length);
          if (e.tipo === "enfasis") {
            expect(o.desde).toBeGreaterThanOrEqual(e.desde);
            expect(o.hasta).toBeLessThanOrEqual(e.hasta);
          }
        }
      }
    }
  });
});

/** Un mae-org de mentira que contesta `syntax` con estos tramos, y apunta lo que se le pidió. */
function falso(kinds: string[], spans: number[]) {
  const pedidos: unknown[] = [];
  const m = {
    syntax: (r: unknown): SyntaxResult => {
      pedidos.push(r);
      return {
        kinds,
        spans,
        file: { line_ending: "lf", radio_targets: [], todo: [] },
        sections: [],
      };
    },
  } as unknown as MaeOrg;
  return { m, pedidos };
}

describe("formato: lo que se le pide a mae-org y lo que devuelve", () => {
  it("pide los tramos exactos (post_blank: false)", () => {
    const { m, pedidos } = falso([], []);
    formato(m, "x\n");
    expect(pedidos).toEqual([{ text: "x\n", post_blank: false }]);
  });

  it("un énfasis sin sus dos marcadores no se toca", () => {
    // BOLD[0,3) con el marcador de apertura y sin el de cierre.
    expect(formato(falso(["BOLD", "MARKUP"], [0, 0, 3, 1, 0, 1]).m, "*b*\n")).toEqual([]);
    // Con los dos, sí.
    expect(formato(falso(["BOLD", "MARKUP"], [0, 0, 3, 1, 0, 1, 1, 2, 3]).m, "*b*\n")).toHaveLength(
      1,
    );
  });

  it("lo que viene tras las estrellas en otra línea no se oculta", () => {
    const texto = "*\nx\n";
    const r = formato(
      falso(["HEADLINE", "STARS", "SECTION"], [0, 0, 4, 1, 0, 1, 2, 2, 4]).m,
      texto,
    );
    expect(r.map((e) => e.ocultos)).toEqual([[{ desde: 0, hasta: 1 }]]);
  });

  it("lo que no son tríos, un tipo fuera de kinds o un tramo al revés son un error", () => {
    expect(() => formato(falso(["X"], [0, 1, 2, 0]).m, "abc")).toThrow(/tríos/);
    expect(() => formato(falso(["X"], [1, 1, 2]).m, "abc")).toThrow(/fuera de kinds/);
    expect(() => formato(falso(["X"], [0, 3, 2]).m, "abc")).toThrow(/al revés/);
  });
});
