// SPDX-License-Identifier: GPL-3.0-or-later
// La revisión previa al PDF (src/exportacion/lint.ts): por regla, un caso que pasa, uno que falla y el
// borde documentado (comentarios y :noexport: fuera, palabras clave
// #+title: y #+caption: dentro). Todos los datos son inventados.
import { describe, expect, it } from "vitest";
import {
  blockCap,
  brokenLink,
  codeBlockLanguage,
  codesIn,
  lineCap,
  lint,
  MAX_CODE_BLOCK,
  MAX_CODE_LINE,
  missingAttachment,
  parse,
  placeholder,
  referenceNotByCode,
  staleLinkText,
  titleColon,
  unexplainedAcronym,
  type CompanyLintData,
  type LintContext,
} from "../../src/exportacion/lint";

const company: CompanyLintData = {
  codePattern: /ACME-[A-Z]+-\d+/,
  codeByNode: new Map([["n-pro", "ACME-PRO-1"]]),
  catalogue: [],
  people: ["Persona Uno"],
  laws: [],
  retiredWords: [],
  abbreviations: new Map(),
};

const ctx = (over: Partial<LintContext> = {}): LintContext => ({
  profile: "official",
  nodes: new Map([
    ["n-pro", "Gestión de copias de seguridad"],
    ["n-otro", "Otra página"],
  ]),
  attachments: new Set(["plano.png"]),
  highlightedLanguages: ["sh", "python"],
  drawnLanguages: ["dot"],
  ...over,
});

const run = (
  rule: (l: ReturnType<typeof parse>, c: LintContext) => unknown[],
  src: string,
  c = ctx(),
) => rule(parse(src), c) as { rule: string; level: string; line: number; text: string }[];

describe("lectura: qué se exporta", () => {
  it("no exporta comentarios, bloques de comentario, :noexport: ni cajones", () => {
    const src = [
      "# [TODO: a] comentario",
      "#+begin_comment",
      "[TODO: b]",
      "#+end_comment",
      ":PROPERTIES:",
      ":NOTA: [TODO: c]",
      ":END:",
      "* Notas :noexport:",
      "[TODO: d]",
      "** Hijo",
      "[TODO: e]",
      "* Siguiente",
      "[TODO: f]",
    ].join("\n");
    const hits = run(placeholder, src);
    expect(hits.map((h) => h.line)).toEqual([13]);
  });

  it("un `#+title` que parece comentario o un `#+` no son comentario", () => {
    expect(run(placeholder, "#+title: [TODO: x]").length).toBe(1);
  });
});

describe("broken-link", () => {
  it("pasa con un id conocido, con y sin texto", () => {
    expect(run(brokenLink, "Ver [[id:n-pro]] y [[id:n-otro][otra]].")).toEqual([]);
  });
  it("falla con un id desconocido, en su línea", () => {
    const h = run(brokenLink, "uno\nver [[id:nada][x]] y [[id:n-pro]]");
    expect(h).toMatchObject([
      { rule: "broken-link", level: "fail", line: 2, text: "[[id:nada][x]]" },
    ]);
  });
  it("no mira comentarios, :noexport: ni código, y sí un pie de figura", () => {
    const src = [
      "# [[id:a]]",
      "#+begin_src sh",
      "[[id:b]]",
      "#+end_src",
      "* N :noexport:",
      "[[id:c]]",
      "* M",
      "#+caption: ver [[id:d]]",
    ].join("\n");
    expect(run(brokenLink, src).map((h) => h.line)).toEqual([8]);
  });
});

describe("missing-attachment", () => {
  it("pasa con un adjunto presente (con búsqueda interna)", () => {
    expect(run(missingAttachment, "[[attachment:plano.png]] [[attachment:plano.png::3]]")).toEqual(
      [],
    );
  });
  it("falla con uno ausente", () => {
    const h = run(missingAttachment, "x\n[[attachment:falta.png][f]]");
    expect(h).toMatchObject([{ rule: "missing-attachment", level: "fail", line: 2 }]);
  });
  it("no mira lo no exportado", () => {
    expect(run(missingAttachment, "# [[attachment:a]]\n* x :noexport:\n[[attachment:b]]")).toEqual(
      [],
    );
  });
});

describe("placeholder", () => {
  it("pasa sin marcadores, y un enlace `[[id:…]]` no lo es", () => {
    expect(run(placeholder, "texto [[id:n-pro][x]] y [una nota]")).toEqual([]);
  });
  it("falla en oficial con [TODO: …] y [AUTOR: …] y generaliza a otras palabras", () => {
    const h = run(placeholder, "a [TODO: x]\nb [AUTOR: y]\nc [REVISAR-LEGAL: z]");
    expect(h.map((x) => [x.line, x.level])).toEqual([
      [1, "fail"],
      [2, "fail"],
      [3, "fail"],
    ]);
  });
  it("en borrador es aviso", () => {
    expect(run(placeholder, "[TODO: x]", ctx({ profile: "draft" }))[0]?.level).toBe("warn");
  });
  it("cuenta #+title: y #+caption:, y no otras palabras clave", () => {
    const src = "#+title: T [TODO: a]\n#+caption: C [TODO: b]\n#+latex_header: [TODO: c]";
    expect(run(placeholder, src).map((h) => h.line)).toEqual([1, 2]);
  });
  it("la primera línea que empieza por el marcador también cuenta", () => {
    expect(run(placeholder, "[TODO: x]").length).toBe(1);
  });
});

describe("unexplained-acronym", () => {
  const glossary = new Map([["ACM", "Asociación Ficticia"]]);
  it("sin glosario no se revisa", () => {
    expect(run(unexplainedAcronym, "Usamos XYZ.")).toEqual([]);
  });
  it("pasa con la sigla en el glosario", () => {
    expect(run(unexplainedAcronym, "Usamos ACM.", ctx({ glossary }))).toEqual([]);
  });
  it("falla con una sigla ausente, una vez, en su primera línea", () => {
    const h = run(unexplainedAcronym, "a\nUsamos XYZ y ACM.\nOtra vez XYZ.", ctx({ glossary }));
    expect(h).toMatchObject([{ rule: "unexplained-acronym", level: "fail", line: 2, text: "XYZ" }]);
  });
  it("no son siglas: una letra, con cifra, minúsculas, plurales, código, destinos de enlace", () => {
    const src = [
      "A, T37, M365, Hola, PDFs, McAfee",
      "[[id:ABC][texto]] [[id:DEF]]",
      "#+begin_src sh",
      "echo JSON",
      "#+end_src",
      "=VERB=",
    ].join("\n");
    expect(run(unexplainedAcronym, src, ctx({ glossary }))).toEqual([]);
  });
  it("no mira comentarios, :noexport: ni las palabras clave que no se imprimen", () => {
    const src = "# XYZ\n#+options: XYZ\n#+attr_latex: XYZ\n* N :noexport:\nXYZ";
    expect(run(unexplainedAcronym, src, ctx({ glossary }))).toEqual([]);
  });
  it("sí mira título, subtítulo y leyenda, que se imprimen", () => {
    const src = "#+title: Sobre XYZ\n#+subtitle: y QRS\n#+caption: Figura de TUV";
    const h = run(unexplainedAcronym, src, ctx({ glossary }));
    expect(h.map((x) => `${String(x.line)} ${x.text}`)).toEqual(["1 XYZ", "2 QRS", "3 TUV"]);
  });
  it("sí mira la descripción de un enlace, que se imprime, y no su destino", () => {
    const h = run(unexplainedAcronym, "[[id:QRS][Ver XYZ]]", ctx({ glossary }));
    expect(h.map((x) => x.text)).toEqual(["XYZ"]);
  });
  it("una sigla con acento o en un encabezado se revisa", () => {
    const h = run(unexplainedAcronym, "* Sobre ÁÑO", ctx({ glossary }));
    expect(h.map((x) => x.text)).toEqual(["ÁÑO"]);
  });
});

describe("code-block-language", () => {
  const src = (lang: string) => `#+begin_src ${lang}\nx\n#+end_src`;
  it("pasa con un lenguaje coloreado, sea cual sea su capitalización, y con uno dibujado", () => {
    for (const l of ["sh", "PYTHON", "dot"]) expect(run(codeBlockLanguage, src(l))).toEqual([]);
  });
  it("falla sin lenguaje", () => {
    expect(run(codeBlockLanguage, src(""))).toMatchObject([
      { rule: "code-block-language", level: "fail", line: 1 },
    ]);
  });
  it("falla con un lenguaje fuera de la lista", () => {
    const h = run(codeBlockLanguage, "x\n" + src("cobol"));
    expect(h).toMatchObject([{ level: "fail", line: 2 }]);
  });
  it("sin la lista del despliegue, cualquier lenguaje vale, pero sin lenguaje sigue fallando", () => {
    const sinLista = ctx();
    delete sinLista.highlightedLanguages;
    expect(run(codeBlockLanguage, src("cobol"), sinLista)).toEqual([]);
    expect(run(codeBlockLanguage, src(""), sinLista)).toMatchObject([{ level: "fail" }]);
  });
  it("un #+begin_src dentro de un ejemplo o de un comentario no es un bloque", () => {
    const s =
      "#+begin_example\n#+begin_src\n#+end_example\n#+begin_comment\n#+begin_src\n#+end_comment";
    expect(run(codeBlockLanguage, s)).toEqual([]);
  });
  it("lo que lleva parámetros después del lenguaje cuenta por el lenguaje", () => {
    expect(run(codeBlockLanguage, "#+begin_src sh -n :exports both\nx\n#+end_src")).toEqual([]);
  });
});

describe("line-cap", () => {
  const block = (line: string, lang = "sh") => `#+begin_src ${lang}\n${line}\n#+end_src`;
  it("fija el tope en 500", () => {
    expect(MAX_CODE_LINE).toBe(500);
  });
  it("pasa en 500 y falla en 501, en la línea larga", () => {
    expect(run(lineCap, block("a".repeat(500)))).toEqual([]);
    expect(run(lineCap, block("a".repeat(501)))).toMatchObject([
      { rule: "line-cap", level: "fail", line: 2 },
    ]);
  });
  it("cuenta unidades UTF-16: un emoji vale 2 y los espacios iniciales cuentan", () => {
    expect(run(lineCap, block("😀".repeat(250))).length).toBe(0);
    expect(run(lineCap, block("😀".repeat(251))).length).toBe(1);
    expect(run(lineCap, block("  " + "a".repeat(499))).length).toBe(1);
  });
  it("un retorno de carro final no cuenta", () => {
    expect(run(lineCap, `#+begin_src sh\r\n${"a".repeat(500)}\r\n#+end_src`)).toEqual([]);
  });
  it("lo dibujado (dot) queda exento, y la prosa larga no es código", () => {
    expect(run(lineCap, block("a".repeat(900), "dot"))).toEqual([]);
    expect(run(lineCap, "a".repeat(900))).toEqual([]);
  });
});

describe("title-colon", () => {
  it("pasa sin dos puntos", () => {
    expect(run(titleColon, "#+title: Copias de seguridad")).toEqual([]);
  });
  it("falla en oficial y avisa en borrador", () => {
    const s = "x\n#+title: Copias: las reglas";
    expect(run(titleColon, s)).toMatchObject([{ rule: "title-colon", level: "fail", line: 2 }]);
    expect(run(titleColon, s, ctx({ profile: "draft" }))[0]?.level).toBe("warn");
  });
  it("dos puntos en un caption u otro encabezado no son el título", () => {
    expect(run(titleColon, "#+caption: Tabla: algo\n* Parte: uno")).toEqual([]);
  });
});

describe("stale-link-text", () => {
  const c = ctx();
  it("pasa con el título actual, un arranque suyo, prosa y una palabra suelta", () => {
    for (const d of [
      "Gestión de copias de seguridad",
      "Gestión de copias",
      "su gestión de copias de seguridad",
      "Copias",
      "Otro título cualquiera distinto",
    ]) {
      expect(run(staleLinkText, `[[id:n-pro][${d}]]`, c)).toEqual([]);
    }
  });
  it("avisa con un título viejo que empieza igual", () => {
    const h = run(staleLinkText, "x\n[[id:n-pro][Gestión de las copias antiguas]]", c);
    expect(h).toMatchObject([{ rule: "stale-link-text", level: "warn", line: 2 }]);
  });
  it("ignora los destinos desconocidos (eso es broken-link) y los enlaces sin texto", () => {
    expect(run(staleLinkText, "[[id:nada][Gestión de las copias]] [[id:n-pro]]", c)).toEqual([]);
  });
  it("con datos de organización, «CÓDIGO título» y el código solo valen", () => {
    const cc = ctx({ company });
    const t = (d: string) => run(staleLinkText, `[[id:n-pro][${d}]]`, cc);
    expect(t("ACME-PRO-1 Gestión de copias de seguridad")).toEqual([]);
    expect(t("ACME-PRO-1")).toEqual([]);
  });
});

describe("reference-not-by-code", () => {
  const cc = ctx({ company });
  it("pasa con el código en el texto (con raya larga también)", () => {
    expect(run(referenceNotByCode, "[[id:n-pro][ACME-PRO-1]]", cc)).toEqual([]);
    expect(run(referenceNotByCode, "[[id:n-pro][ACME–PRO–1 copias]]", cc)).toEqual([]);
  });
  it("falla sin el código en el texto o sin texto", () => {
    expect(run(referenceNotByCode, "x\n[[id:n-pro][la política de copias]]", cc)).toMatchObject([
      { rule: "reference-not-by-code", level: "fail", line: 2 },
    ]);
    expect(run(referenceNotByCode, "[[id:n-pro]]", cc).length).toBe(1);
  });
  it("con el esquema de códigos, se comparan sin ceros a la izquierda y con guion o raya", () => {
    const conEsquema = ctx({
      company: {
        ...company,
        codeByNode: new Map([["n-pro", "ACME-PRO-01"]]),
        codeScheme: { prefix: "ACME", types: ["PRO", "IT"] },
      },
    });
    expect(run(referenceNotByCode, "[[id:n-pro][ACME-PRO-1]]", conEsquema)).toEqual([]);
    expect(run(referenceNotByCode, "[[id:n-pro][ACME–PRO–001 copias]]", conEsquema)).toEqual([]);
    expect(run(referenceNotByCode, "[[id:n-pro][ACME-PRO-10]]", conEsquema).length).toBe(1);
    expect(run(referenceNotByCode, "[[id:n-pro][ACME-IT-1]]", conEsquema).length).toBe(1);
  });
  it("un documento sin código no se exige", () => {
    expect(run(referenceNotByCode, "[[id:n-otro][otra]]", cc)).toEqual([]);
  });
  it("sin datos de organización, o en borrador, no se aplica", () => {
    expect(run(referenceNotByCode, "[[id:n-pro][copias]]")).toEqual([]);
    expect(
      run(referenceNotByCode, "[[id:n-pro][copias]]", ctx({ company, profile: "draft" })),
    ).toEqual([]);
  });
});

describe("codesIn", () => {
  const scheme = { prefix: "ACME", types: ["PRO", "IT"] };
  it("da cada código en su forma de comparar, sin tocar el texto", () => {
    expect(codesIn("ver ACME-PRO-01, ACME–IT–7 y ACME-XX-1", scheme)).toEqual([
      "ACME-PRO-1",
      "ACME-IT-7",
    ]);
  });
  it("no toma un código dentro de otra palabra o número", () => {
    expect(codesIn("XACME-PRO-1 ACME-PRO-12x", scheme)).toEqual([]);
  });
});

describe("block-cap", () => {
  const bloque = (lang: string, lineas: string[]) =>
    ["#+begin_src " + lang, ...lineas, "#+end_src"].join("\n");
  it("pasa justo en el tope, saltos de línea incluidos, y falla con uno más", () => {
    const linea = "x".repeat(MAX_CODE_LINE);
    const n = Math.floor(MAX_CODE_BLOCK / (MAX_CODE_LINE + 1));
    const resto = MAX_CODE_BLOCK - n * (MAX_CODE_LINE + 1);
    const justo = [...Array<string>(n).fill(linea), "y".repeat(resto)];
    expect(run(blockCap, bloque("sh", justo))).toEqual([]);
    const uno = [...Array<string>(n).fill(linea), "y".repeat(resto + 1)];
    expect(run(blockCap, "a\n" + bloque("sh", uno))).toMatchObject([
      { rule: "block-cap", level: "fail", line: 2, text: String(MAX_CODE_BLOCK + 1) },
    ]);
  });
  it("un lenguaje dibujado y un bloque no exportado no se miden", () => {
    const grande = Array<string>(80).fill("z".repeat(450));
    expect(run(blockCap, bloque("dot", grande))).toEqual([]);
    expect(run(blockCap, "* N :noexport:\n" + bloque("sh", grande))).toEqual([]);
  });
});

describe("lint", () => {
  it("cada regla corre: un bloque de más del tope sale por lint()", () => {
    const grande = ["#+begin_src sh", ...Array<string>(80).fill("z".repeat(450)), "#+end_src"];
    expect(lint(grande.join("\n"), ctx()).map((f) => f.rule)).toEqual(["block-cap"]);
  });
  it("en un borrador todo avisa y nada falla", () => {
    const src = "[[id:nada]] [[attachment:no]]\n#+begin_src\n#+end_src";
    const oficial = lint(src, ctx());
    expect(oficial.some((f) => f.level === "fail")).toBe(true);
    const borrador = lint(src, ctx({ profile: "draft" }));
    expect(borrador.map((f) => f.rule)).toEqual(oficial.map((f) => f.rule));
    expect(borrador.every((f) => f.level === "warn")).toBe(true);
  });
  it("ordena por línea y, a igual línea, por regla; es determinista", () => {
    const src = [
      "#+title: A: b",
      "[TODO: x] [[id:nada]] [[attachment:no]]",
      "#+begin_src",
      "#+end_src",
    ].join("\n");
    const a = lint(src, ctx());
    expect(a.map((f) => `${String(f.line)} ${f.rule}`)).toEqual([
      "1 title-colon",
      "2 broken-link",
      "2 missing-attachment",
      "2 placeholder",
      "3 code-block-language",
    ]);
    expect(lint(src, ctx())).toEqual(a);
  });
  it("un documento limpio no da hallazgos", () => {
    const src =
      "#+title: Copias\n* Parte\nVer [[id:n-pro][ACME-PRO-1 Gestión de copias de seguridad]].\n";
    expect(lint(src, ctx({ company }))).toEqual([]);
  });
});
