// SPDX-License-Identifier: GPL-3.0-or-later
// Las pruebas de la misma composición y del resaltado recorren las semillas 1 a 30: aquí se fija que entre ellas está
// todo lo que el generador promete, para que un cambio en él no deje casos sin probar en silencio.
import { describe, expect, it } from "vitest";
import { documentoSintetico } from "../comun/sinteticos";

describe("generador de documentos sintéticos", () => {
  it("es determinista", () => {
    expect(documentoSintetico(7)).toEqual(documentoSintetico(7));
  });

  it("las semillas 1 a 30 cubren cada rasgo prometido", () => {
    const docs = Array.from({ length: 30 }, (_, i) => documentoSintetico(i + 1));
    const hay = (re: RegExp) => docs.some((d) => re.test(d.texto));
    expect(hay(/\r\n/)).toBe(true);
    expect(hay(/^#\+transclude:/m)).toBe(true);
    expect(hay(/:noexport:/)).toBe(true);
    expect(hay(/^\*+ COMMENT /m)).toBe(true);
    expect(hay(/^#\+begin_comment/m)).toBe(true);
    expect(hay(/[\ud800-\udbff](?![\udc00-\udfff])/)).toBe(true);
    expect(hay(/\[fn:\d+\]/)).toBe(true);
    expect(hay(/\{\{\{time\(/)).toBe(true);
    expect(hay(/[\u{10000}-\u{10ffff}]/u)).toBe(true);
    // Un enlace a un id que no está en el mapa.
    expect(
      docs.some((d) =>
        [...d.texto.matchAll(/\[\[id:([^\]]+)\]/g)].some((m) => !((m[1] ?? "") in d.enlaces)),
      ),
    ).toBe(true);
  });
});
