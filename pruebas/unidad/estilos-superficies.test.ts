// SPDX-License-Identifier: GPL-3.0-or-later
// Las hojas de cada superficie (src/editor/estilos-*.css) y el tema de Web Awesome (tema-wa.css): sus
// colores, de la paleta (estilos.css, ADR-0019), nunca sueltos; así cambian con el modo y la paleta.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const DIR = new URL("../../src/editor/", import.meta.url);
const HOJAS = readdirSync(DIR).filter((f) => /^estilos-[a-z]+\.css$|^tema-wa\.css$/.test(f));
/** Un color escrito tal cual: #hex, rgb()/hsl()/oklch()/lab()… con números, o un nombre de color. */
const SUELTO =
  /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\(\s*[\d.]|(?<![-\w])(?:white|black|red|green|blue|gray|grey|silver|orange|yellow|purple)(?![-\w])/i;
const sinComentarios = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

describe("las hojas de las superficies", () => {
  it("están todas (cada superficie tiene la suya)", () => {
    expect(HOJAS.sort()).toEqual(
      expect.arrayContaining([
        "estilos-cabecera.css",
        "estilos-controles.css",
        "estilos-derecha.css",
        "estilos-izquierda.css",
        "estilos-pagina.css",
        "tema-wa.css",
      ]),
    );
  });
  it("ningún color suelto", () => {
    const malas = HOJAS.flatMap((f) =>
      sinComentarios(readFileSync(new URL(f, DIR), "utf8"))
        .split("\n")
        .map((l, i) => [f, i + 1, l.trim()] as const)
        .filter(([, , l]) => SUELTO.test(l)),
    );
    expect(malas).toEqual([]);
  });
  it("la comprobación ve lo que busca", () => {
    for (const l of [
      "color: #fff;",
      "background: rgb(0 0 0);",
      "border-color: white;",
      "fill: oklch(0.5 0.1 200)",
    ])
      expect(SUELTO.test(l), l).toBe(true);
    for (const l of [
      "color: var(--texto);",
      "border: 1px solid var(--borde-panel);",
      "white-space: nowrap;",
      "--wa-color-neutral-fill-loud: var(--texto);",
    ])
      expect(SUELTO.test(l), l).toBe(false);
  });
});
