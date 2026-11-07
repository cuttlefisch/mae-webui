// SPDX-License-Identifier: GPL-3.0-or-later
import type { MaeOrg, SemanticsResult } from "mae-org";
import { describe, expect, it } from "vitest";
import { resaltar } from "../../src/mae-org/resaltado";
import { documentoSintetico } from "../comun/sinteticos";
import { maeOrg } from "./maeorg";

describe("resaltado provisional (semantics)", () => {
  it("las posiciones son UTF-16: con caracteres de 4 bytes delante, el tramo es el del enlace", () => {
    const texto = "𝄞😀 ñ € [[id:x][desc]] fin\n";
    const enlaces = resaltar(maeOrg, texto).filter((d) => d.clase.startsWith("org-enlace"));
    expect(enlaces).toHaveLength(1);
    const [d] = enlaces;
    expect(d && texto.slice(d.desde, d.hasta)).toBe("[[id:x][desc]]");
  });

  it("marca notas al pie y diagnósticos, y sale ordenado", () => {
    for (let semilla = 1; semilla <= 20; semilla++) {
      const { texto } = documentoSintetico(semilla);
      const ds = resaltar(maeOrg, texto);
      for (let i = 1; i < ds.length; i++) {
        const [a, b] = [ds[i - 1], ds[i]];
        expect(a && b && a.desde <= b.desde).toBe(true);
      }
      for (const d of ds) {
        expect(d.desde).toBeLessThan(d.hasta);
        expect(d.hasta).toBeLessThanOrEqual(texto.length);
      }
    }
    const conNota = resaltar(maeOrg, "Texto[fn:1].\n\n[fn:1] nota\n");
    expect(conNota.some((d) => d.clase === "org-nota")).toBe(true);
  });

  it("con mae-org real: transclusión y regiones no exportadas (:noexport:, bloque comment)", () => {
    const tr = "#+transclude: [[id:abc]]\n\nTexto\n";
    expect(resaltar(maeOrg, tr).map((d) => d.clase)).toContain("org-transclusion");
    const noexp = "* Público\nA\n* Privado :noexport:\nB\n#+begin_comment\nnada\n#+end_comment\n";
    const ds = resaltar(maeOrg, noexp).filter((d) => d.clase === "org-no-exportado");
    expect(ds.map((d) => noexp.slice(d.desde, d.hasta).split("\n")[0])).toEqual([
      "* Privado :noexport:",
    ]);
  });
});

/** Un mae-org de mentira que devuelve la semántica que la prueba le da. */
function falso(semantics: Partial<SemanticsResult["semantics"]>): MaeOrg {
  const vacia: SemanticsResult["semantics"] = {
    file_tags: [],
    nodes: [],
    links: [],
    transclusions: [],
    diagnostics: [],
    unrendered: [],
    footnotes: [],
  };
  return {
    semantics: () => ({
      semantics: { ...vacia, ...semantics },
      diagnostics: [],
      line_ending: "lf",
    }),
  } as unknown as MaeOrg;
}

const span = (start: number, end: number) => ({ start, end });

describe("resaltado: de cada fuente de semantics a su clase (con un mae-org de mentira)", () => {
  const texto = "0123456789abcdef";

  it("enlaces, notas, transclusiones, no exportado y avisos, cada uno con su clase", () => {
    const m = falso({
      links: [{ kind: "kb", span: span(0, 2) } as SemanticsResult["semantics"]["links"][number]],
      footnotes: [{ label: "1", span: span(2, 3) }],
      transclusions: [{ from: null, member: "x", role: "r", args: null, span: span(3, 4) }],
      unrendered: [{ span: span(4, 5), element: "headline", region: "r" }],
      diagnostics: [{ kind: "rara", span: span(5, 6) }],
    });
    expect(resaltar(m, texto)).toEqual([
      { desde: 0, hasta: 2, clase: "org-enlace org-enlace-kb" },
      { desde: 2, hasta: 3, clase: "org-nota" },
      { desde: 3, hasta: 4, clase: "org-transclusion" },
      { desde: 4, hasta: 5, clase: "org-no-exportado" },
      { desde: 5, hasta: 6, clase: "org-aviso org-aviso-rara" },
    ]);
  });

  it("descarta los tramos vacíos", () => {
    const m = falso({ diagnostics: [{ kind: "vacio", span: span(3, 3) }] });
    expect(resaltar(m, texto)).toEqual([]);
  });

  it("orden: por inicio; a igual inicio, el más largo primero; a igual tramo, por clase", () => {
    const m = falso({
      unrendered: [{ span: span(1, 3), element: "e", region: "r" }],
      diagnostics: [
        { kind: "b", span: span(1, 3) },
        { kind: "a", span: span(1, 5) },
        { kind: "c", span: span(0, 1) },
      ],
    });
    expect(resaltar(m, texto).map((d) => [d.desde, d.hasta, d.clase])).toEqual([
      [0, 1, "org-aviso org-aviso-c"],
      [1, 5, "org-aviso org-aviso-a"],
      [1, 3, "org-aviso org-aviso-b"],
      [1, 3, "org-no-exportado"],
    ]);
  });
});
