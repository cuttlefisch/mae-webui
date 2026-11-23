// SPDX-License-Identifier: GPL-3.0-or-later
// El resaltado por sección (src/mae-org/resaltado.ts, ResaltadoPorSeccion): edición a edición,
// el resultado aplicado sobre las decoraciones que había (aplicarResaltado, lo que hace el editor)
// tiene que ser exactamente el del análisis entero del texto nuevo. Con ediciones al azar sobre los
// documentos sintéticos, y con las que deben ir por sección y las que deben pedir el entero.
import { EditorState } from "@codemirror/state";
import type { DecorationSet } from "@codemirror/view";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { aDecoraciones, aplicarResaltado, tocadoPor } from "../../src/editor/resaltado-cm";
import { resaltar, ResaltadoPorSeccion } from "../../src/mae-org/resaltado";
import { documentoSintetico } from "../comun/sinteticos";
import { maeOrg } from "./maeorg";
import { veces } from "../comun/casos.ts";

/** Las marcas de un conjunto, como «desde-hasta:clase», ordenadas. */
function marcas(d: DecorationSet): string[] {
  const r: string[] = [];
  d.between(0, 1e9, (desde, hasta, deco) => {
    r.push(`${String(desde)}-${String(hasta)}:${String((deco.spec as { class?: string }).class)}`);
  });
  return r.sort();
}

/** Aplica una edición al texto, al conjunto de decoraciones y al resaltado por sección. */
function editar(
  estado: { texto: string; decos: DecorationSet; r: ResaltadoPorSeccion },
  desde: number,
  hasta: number,
  inserto: string,
): { completo: boolean } {
  // Como el editor (pestana.ts): solo «\n» separa líneas; un «\r» es un carácter más.
  const s = EditorState.create({
    doc: estado.texto,
    extensions: EditorState.lineSeparator.of("\n"),
  });
  const cambio = s.update({ changes: { from: desde, to: hasta, insert: inserto } }).changes;
  estado.texto = cambio.apply(s.doc).toString();
  const resultado = estado.r.resaltar(estado.texto, tocadoPor(cambio) ?? undefined);
  estado.decos = aplicarResaltado(estado.decos.map(cambio), resultado);
  return { completo: resultado.completo };
}

const nuevo = (texto: string) => {
  const r = new ResaltadoPorSeccion(maeOrg);
  const primero = r.resaltar(texto);
  expect(primero.completo).toBe(true);
  return { texto, decos: aDecoraciones(primero.decoraciones), r };
};

const comoEntero = (texto: string) => marcas(aDecoraciones(resaltar(maeOrg, texto)));

describe("ResaltadoPorSeccion", () => {
  it("una edición dentro del cuerpo de una sección va por sección y da lo mismo que el entero", () => {
    const e = nuevo("intro *b*\n* Uno\ntexto *x* aquí\n** Dos\nmás\n* Tres\nfin\n");
    const i = e.texto.indexOf("*x*");
    expect(editar(e, i + 2, i + 2, "yz")).toEqual({ completo: false });
    expect(marcas(e.decos)).toEqual(comoEntero(e.texto));
  });

  it("una edición en la línea de un encabezado, o que cruza secciones, pide el entero", () => {
    const e = nuevo("* Uno\nuno\n* Dos\ndos\n");
    expect(editar(e, 2, 2, "X")).toEqual({ completo: true });
    expect(marcas(e.decos)).toEqual(comoEntero(e.texto));
    const j = e.texto.indexOf("uno");
    expect(editar(e, j, e.texto.indexOf("dos"), "")).toEqual({ completo: true });
    expect(marcas(e.decos)).toEqual(comoEntero(e.texto));
  });

  it("con caracteres de varios bytes delante, los tramos de la sección van a su sitio", () => {
    const e = nuevo("ñ𝄞 €\n* Uno\nañ *b* 😀\n* Dos\nx\n");
    const i = e.texto.indexOf("*b*");
    expect(editar(e, i + 1, i + 2, "bé")).toEqual({ completo: false });
    expect(marcas(e.decos)).toEqual(comoEntero(e.texto));
  });

  it("un «\\n» suelto en un fichero CRLF va entero (cambia el final de línea de todo el fichero)", () => {
    const e = nuevo("#+title: T\r\n\r\n* A uno\r\ntexto\r\nmás\r\n* Dos\r\nfin\r\n");
    const i = e.texto.indexOf("texto\r") + "texto\r".length;
    expect(editar(e, i, i, "x\n")).toEqual({ completo: true });
    expect(marcas(e.decos)).toEqual(comoEntero(e.texto));
  });

  it("un «\\r» suelto en un fichero LF, y uno al final de una sección CRLF, siempre como el entero (mae-org 0.5.0)", () => {
    const lf = nuevo("* Uno\ntexto\n* Dos\nfin\n");
    const i = lf.texto.indexOf("texto") + "texto".length;
    editar(lf, i, i, "\r");
    expect(marcas(lf.decos)).toEqual(comoEntero(lf.texto));
    const crlf = nuevo("* Uno\r\ntexto\r\n* Dos\r\nfin\r\n");
    const j = crlf.texto.indexOf("* Dos");
    editar(crlf, j - 1, j - 1, "\r");
    expect(marcas(crlf.decos)).toEqual(comoEntero(crlf.texto));
  });

  it("escribir al final del documento, en la última sección: el encabezado que la contiene crece", () => {
    const e = nuevo("* Uno\ntexto\n** Dos\nfin");
    expect(editar(e, e.texto.length, e.texto.length, "al")).toEqual({ completo: false });
    expect(marcas(e.decos)).toEqual(comoEntero(e.texto));
  });

  it("si lo tocado no es del texto anterior (otra longitud), va entero", () => {
    const r = new ResaltadoPorSeccion(maeOrg);
    r.resaltar("* Uno\ntexto\n");
    expect(r.resaltar("* Uno\ntextos\n", { desde: 7, hasta: 7, longitudAntes: 99 }).completo).toBe(
      true,
    );
    expect(
      r.resaltar("* Uno\ntextosx\n", { desde: 12, hasta: 12, longitudAntes: 13 }).completo,
    ).toBe(false);
  });

  it("ediciones al azar sobre los documentos sintéticos: siempre lo mismo que el entero", () => {
    const trozos = [
      "a",
      " ",
      "\n",
      "*",
      "/",
      "*b*",
      "- ",
      "* ",
      "ñ",
      "😀",
      "[[id:x][d]]",
      "#+TODO: A\n",
      "| a |\n",
      // Finales de línea de otro tipo (mae-org 0.5.0 pide entero lo que cambia el del fichero).
      "\r",
      "\r\n",
      "\n\r",
    ];
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 30 }),
        fc.array(fc.tuple(fc.nat(), fc.nat(8), fc.constantFrom(...trozos)), {
          minLength: 1,
          maxLength: 12,
        }),
        (semilla, ediciones) => {
          // La mitad, con CRLF: el fichero con otro final de línea y su `eol` en cada sección.
          const base = documentoSintetico(semilla).texto;
          const e = nuevo(semilla % 2 ? base.replace(/\n/g, "\r\n") : base);
          for (const [donde, borrar, inserto] of ediciones) {
            // Una posición que no parta un par sustituto.
            let desde = donde % (e.texto.length + 1);
            if (desde > 0 && /[\uDC00-\uDFFF]/.test(e.texto[desde] ?? "")) desde--;
            let hasta = Math.min(e.texto.length, desde + borrar);
            if (hasta > 0 && /[\uDC00-\uDFFF]/.test(e.texto[hasta] ?? "")) hasta++;
            editar(e, desde, hasta, inserto);
            expect(marcas(e.decos)).toEqual(comoEntero(e.texto));
          }
        },
      ),
      {
        numRuns: veces(Number(process.env["MAE_WEB_VUELTAS"] ?? 200)),
        seed: Number(process.env["MAE_WEB_SEMILLA_FC"] ?? 20261111),
      },
    );
    // Hasta 2400 análisis enteros que comparar: 37 s medidos en una máquina cargada. Los 5 s de
    // vitest por omisión la hacían caer sin mutar (un canario de la pasada de mutantes). La
    // semilla es fija: lo que cae de verdad cae siempre.
  }, 180_000);

  it("escribir en el cuerpo de un párrafo va casi siempre por sección (si no, no se gana nada)", () => {
    let porSeccion = 0;
    let total = 0;
    for (let semilla = 1; semilla <= 30; semilla++) {
      const e = nuevo(documentoSintetico(semilla).texto);
      // En medio de cada línea de texto llano (ni encabezado, ni palabra clave, ni tabla, ni lista).
      const lineas = e.texto.split("\n");
      let inicio = 0;
      const sitios: number[] = [];
      for (const l of lineas) {
        if (/^[A-Za-zñÑáéíóúΩ𝄞]/u.test(l) && l.length > 4)
          sitios.push(inicio + Math.floor(l.length / 2));
        inicio += l.length + 1;
      }
      for (const p of sitios.reverse()) {
        // Sin partir un par sustituto.
        const q = /[\uDC00-\uDFFF]/.test(e.texto[p] ?? "") ? p - 1 : p;
        total++;
        if (!editar(e, q, q, "x").completo) porSeccion++;
      }
    }
    expect(total).toBeGreaterThan(20);
    expect(porSeccion / total).toBeGreaterThan(0.9);
  });
});
