// SPDX-License-Identifier: GPL-3.0-or-later
// La revisión previa al PDF en la página de la revisión (src/editor/pre-export.ts): lee lo que da MAE
// (los ejemplos de MAE, copiados en pruebas/datos), no supone nada, y lo que no puede comprobar avisa
// en vez de fallar; un texto cortado impide.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  blocksPdf,
  preExportFindings,
  readFrozenSource,
  readHighlightLanguages,
  readKnownNodes,
  runPreExport,
  type FrozenSource,
  type KnownNodes,
  type PreExportReason,
} from "../../src/editor/pre-export.ts";
import { REVISION_TEXT } from "../../src/editor/textos-revision.ts";

const DATOS = join(import.meta.dirname, "..", "datos");
const json = (p: string) =>
  JSON.parse(readFileSync(join(DATOS, p), "utf8")) as Record<string, unknown>;
type Ejemplo = { name: string; response: { result: unknown } };
type Caso = { case: string; response: { result: unknown } };

function primero<T>(x: T | undefined): T {
  if (x === undefined) throw new Error("el ejemplo de MAE no está");
  return x;
}
const revision = primero((json("revisiones/query_get_revision.json")["examples"] as Ejemplo[])[0])
  .response.result;
const titulos = primero(
  (json("paginas/titles_deleted.json")["cases"] as Caso[]).find((c) => c.case === "a member"),
).response.result;

const src = (body: string, o: Partial<FrozenSource> = {}): FrozenSource => ({
  title: "Backup procedure",
  body,
  truncated: false,
  attachments: new Set(["plan.png"]),
  ...o,
});
const known = (complete = true): KnownNodes => ({
  nodes: new Map([["n-1", "Network map"]]),
  complete,
});

describe("lo que da MAE", () => {
  it("el texto congelado del ejemplo de MAE: título, cuerpo, sin cortar", () => {
    const s = readFrozenSource(revision);
    expect(s).toMatchObject({ title: "Purchasing", truncated: false });
    expect(s.body).toContain("The frozen text of revision 1.");
    // El ejemplo (de un demonio anterior) no trae los adjuntos del nodo: no se sabe, no «ninguno».
    expect(s.attachments).toBeUndefined();
  });

  it("los adjuntos del nodo, por su nombre", () => {
    const r = { ...(revision as object), attachments: [{ name: "plan.png", sha256: "x" }] };
    expect(readFrozenSource(r).attachments).toEqual(new Set(["plan.png"]));
  });

  it("los títulos del ejemplo de MAE: los que hay, no los de la papelera", () => {
    const k = readKnownNodes(titulos);
    expect(k.complete).toBe(true);
    expect([...k.nodes.values()]).toEqual(["Network map"]);
    expect([...k.nodes.values()]).not.toContain("Backup procedure");
  });

  it("otra forma es un error, nunca una lista a medias", () => {
    for (const malo of [
      null,
      [],
      { ...(revision as object), body: 1 },
      { ...(revision as object), body_truncated: "no" },
    ]) {
      expect(() => readFrozenSource(malo)).toThrow();
    }
    expect(() =>
      readFrozenSource({ ...(revision as object), attachments: [{ name: "" }] }),
    ).toThrow();
    for (const malo of [
      { pairs: [["a"]], truncated: false },
      { pairs: [["", "x"]], truncated: false },
      { pairs: [], truncated: 0 },
    ]) {
      expect(() => readKnownNodes(malo)).toThrow();
    }
  });
});

describe("los hallazgos", () => {
  it("un texto limpio no tiene ninguno y no impide", () => {
    const f = preExportFindings(src("* Purpose\nSee [[id:n-1][Network map]].\n"), known());
    expect(f).toEqual([]);
    expect(blocksPdf(f)).toBe(false);
  });

  it("un enlace a una página que no existe impide; la línea es la del texto", () => {
    const f = preExportFindings(src("* Purpose\nSee [[id:gone][Old]].\n"), known());
    expect(f).toMatchObject([{ rule: "broken-link", level: "fail", line: 2 }]);
    expect(blocksPdf(f)).toBe(true);
  });

  it("con la lista de páginas cortada, el mismo enlace avisa y dice por qué", () => {
    const f = preExportFindings(src("x [[id:gone][Old]]\n"), known(false));
    expect(f).toMatchObject([{ rule: "broken-link", level: "warn" }]);
    expect(f[0]?.unchecked).toBe("pages");
    expect(blocksPdf(f)).toBe(false);
  });

  it("un adjunto que no está impide; sin la lista de adjuntos, avisa", () => {
    const body = "[[attachment:other.png]]\n";
    expect(preExportFindings(src(body), known())).toMatchObject([
      { rule: "missing-attachment", level: "fail" },
    ]);
    const f = preExportFindings(src(body, { attachments: undefined }), known());
    expect(f).toMatchObject([{ rule: "missing-attachment", level: "warn" }]);
    expect(f[0]?.unchecked).toBe("attachments");
  });

  it("el título se revisa (se imprime): un marcador en él impide, en la línea 0", () => {
    const f = preExportFindings(src("Body.\n", { title: "Backup [TODO: owner]" }), known());
    // El «:» del marcador también lo señala la regla de los títulos (title-colon).
    expect(f.map((x) => [x.rule, x.level, x.line])).toEqual([
      ["placeholder", "fail", 0],
      ["title-colon", "fail", 0],
    ]);
  });

  it("un título con un salto de línea no mete una línea de org", () => {
    const f = preExportFindings(src("Body.\n", { title: "A\n* [TODO: x]" }), known());
    expect(f.every((x) => x.line === 0)).toBe(true);
  });

  it("un texto cortado impide, aunque lo leído esté limpio", () => {
    const f = preExportFindings(src("Clean.\n", { truncated: true }), known());
    expect(f).toMatchObject([{ rule: "truncated", level: "fail", line: 0 }]);
    expect(blocksPdf(f)).toBe(true);
  });

  it("la lista de lenguajes es del despliegue: sin ella no se exige; con ella, sí", () => {
    const body = "#+begin_src cobol\nx\n#+end_src\n";
    expect(preExportFindings(src(body), known())).toEqual([]);
    expect(preExportFindings(src(body), known(), { highlightedLanguages: ["sh"] })).toMatchObject([
      { rule: "code-block-language", level: "fail", line: 1 },
    ]);
  });
});

describe("la revisión previa entera", () => {
  const frozen = (body: string) => () =>
    Promise.resolve({ title: "T", body, body_truncated: false, attachments: [] });
  const titles = () => Promise.resolve({ pairs: [["n-1", "Network map"]], truncated: false });

  it("con los títulos, un enlace roto impide", async () => {
    const f = await runPreExport({ frozen: frozen("[[id:gone][x]]\n"), titles });
    expect(blocksPdf(f)).toBe(true);
  });

  it("sin cómo leer los títulos, o si fallan, el enlace avisa", async () => {
    for (const t of [undefined, () => Promise.reject(new Error("sin sesión"))]) {
      const f = await runPreExport({
        frozen: frozen("[[id:n-1][x]]\n"),
        ...(t === undefined ? {} : { titles: t }),
      });
      expect(f).toMatchObject([{ rule: "broken-link", level: "warn" }]);
    }
  });

  it("sin el texto congelado no hay revisión: el error sube", async () => {
    await expect(
      runPreExport({ frozen: () => Promise.reject(new Error("no_such_revision")), titles }),
    ).rejects.toThrow(/no_such_revision/);
    await expect(runPreExport({ frozen: () => Promise.resolve({}), titles })).rejects.toThrow(
      /title/,
    );
  });
});

describe("los lenguajes que colorea MAE (kb/query.capabilities, highlight_languages)", () => {
  const KB = "kb-uno";
  const caps = (highlight_languages: unknown, kb_id = KB): unknown => ({
    jsonrpc: "2.0",
    id: 1,
    result: { kb_id, read_only: false, highlight_languages },
  });
  const MAE = [
    { name: "bash", aliases: ["sh", "shell", "zsh"] },
    { name: "rust", aliases: [] },
  ];

  it("los nombres y sus alias", () => {
    expect(readHighlightLanguages(caps(MAE), KB)).toEqual(["bash", "sh", "shell", "zsh", "rust"]);
  });

  it("un demonio que no lo dice, otra KB, una negativa, otra forma o una lista vacía: sin lista, nunca a medias", () => {
    const sinCampo = { jsonrpc: "2.0", id: 1, result: { kb_id: KB, read_only: false } };
    const negativa = { jsonrpc: "2.0", id: 1, error: { code: -32000, message: "x" } };
    for (const r of [
      sinCampo,
      negativa,
      caps(MAE, "otra-kb"),
      caps([]),
      caps("bash"),
      caps([...MAE, { name: "" }]),
      caps([...MAE, { name: "x", aliases: "y" }]),
      caps([...MAE, { name: "x", aliases: [3] }]),
      caps([...MAE, null]),
      null,
    ])
      expect(readHighlightLanguages(r, KB), JSON.stringify(r)).toBeUndefined();
  });

  const frozen = (body: string) => () =>
    Promise.resolve({ title: "T", body, body_truncated: false, attachments: [] });
  const texto = "#+begin_src SH\necho a\n#+end_src\n#+begin_src cobol\nDISPLAY 'A'.\n#+end_src\n";

  it("con la lista de MAE, un lenguaje que no colorea impide; uno suyo, en mayúsculas o por alias, pasa", async () => {
    // Las mayúsculas no cuentan en ningún lado: ni en el bloque ni en lo que diga MAE.
    const mae = [...MAE, { name: "PowerShell", aliases: ["PS1"] }];
    const f = await runPreExport({
      frozen: frozen(
        `${texto}#+begin_src powershell\nx\n#+end_src\n#+begin_src ps1\nx\n#+end_src\n`,
      ),
      highlightLanguages: () => Promise.resolve(readHighlightLanguages(caps(mae), KB)),
    });
    expect(f.filter((x) => x.rule === "code-block-language")).toMatchObject([
      { level: "fail", reason: { code: "code-block-unknown-language", language: "cobol" } },
    ]);
    expect(blocksPdf(f)).toBe(true);
  });

  it("sin la lista (no la dice, o falla la lectura), solo se pide que el bloque nombre un lenguaje", async () => {
    for (const leer of [
      undefined,
      () => Promise.resolve(undefined),
      () => Promise.reject(new Error("sin sesión")),
    ]) {
      const f = await runPreExport({
        frozen: frozen(`${texto}#+begin_src\nx\n#+end_src\n`),
        ...(leer === undefined ? {} : { highlightLanguages: leer }),
      });
      expect(f.filter((x) => x.rule === "code-block-language")).toMatchObject([
        { level: "fail", reason: { code: "code-block-no-language" } },
      ]);
    }
  });
});

describe("las palabras, del catálogo de la interfaz (inglés por omisión, español si se elige)", () => {
  const MUESTRAS: PreExportReason[] = [
    { code: "broken-link", target: "id-x" },
    { code: "missing-attachment", target: "plan.png" },
    { code: "placeholder", blocks: true },
    { code: "placeholder", blocks: false },
    { code: "unexplained-acronym", token: "XYZ" },
    { code: "code-block-no-language" },
    { code: "code-block-unknown-language", language: "cobol" },
    { code: "line-cap", length: 612, max: 500 },
    { code: "block-cap", length: 40_000, max: 32_768 },
    { code: "title-colon" },
    { code: "stale-link-text", title: "Network map" },
    { code: "reference-not-by-code", docCode: "PR-7" },
    { code: "truncated" },
  ];
  const datos = (r: PreExportReason): string[] =>
    Object.entries(r)
      .filter(([k, v]) => k !== "code" && typeof v !== "boolean")
      .map(([, v]) => String(v));

  it("cada motivo tiene su texto en los dos idiomas, distinto, con sus datos", () => {
    for (const r of MUESTRAS) {
      const en = REVISION_TEXT.en.page.preExport.reason(r);
      const es = REVISION_TEXT.es.page.preExport.reason(r);
      expect(en, r.code).not.toBe("");
      expect(es, r.code).not.toBe("");
      expect(en, r.code).not.toBe(es);
      for (const d of datos(r)) {
        expect(en, r.code).toContain(d);
        expect(es, r.code).toContain(d);
      }
    }
  });

  it("los hallazgos de lint.ts llevan un código del catálogo, no palabras", () => {
    const f = preExportFindings(
      src("[[id:gone][x]] [TODO: y]\n[[attachment:z.png]]\n#+begin_src\nx\n#+end_src\n", {
        title: "A: b",
      }),
      known(),
    );
    expect(f.length).toBeGreaterThanOrEqual(5);
    for (const h of f) {
      expect(typeof h.reason).toBe("object");
      expect(REVISION_TEXT.en.page.preExport.reason(h.reason)).not.toBe("");
    }
  });
});
