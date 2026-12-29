// SPDX-License-Identifier: GPL-3.0-or-later
// El rastreo de lo servido, su parte pura: src/crawl/crawl.ts.
import { describe, expect, it } from "vitest";
import {
  INDEX_FILE,
  describeVerdicts,
  kbDumpDir,
  overallVerdict,
  parseKbs,
  reconcile,
  responseDisposition,
  pageFile,
  responseFile,
  parseCommand,
  verdictOf,
} from "../../src/crawl/crawl.ts";

const O = "https://lector.example";

describe("pageFile", () => {
  it("un uuid4 y un canario de la KB publicable, en paginas/", () => {
    expect(pageFile("0b6f3c2e-8a51-4c1d-9f0e-3d2a1b4c5d6e")).toBe(
      "paginas/0b6f3c2e-8a51-4c1d-9f0e-3d2a1b4c5d6e.txt",
    );
    expect(pageFile("canary:meta")).toBe("paginas/canary:meta.txt");
  });

  it("nunca un nombre que salga del volcado o que pise otro", () => {
    for (const malo of ["", "../x", "a/b", "a\\b", ".oculto", "x..y", "/abs", "a b", "ñ", "a\n"])
      expect(() => pageFile(malo), JSON.stringify(malo)).toThrow(RangeError);
    expect(() => pageFile("a".repeat(201))).toThrow(RangeError);
    expect(pageFile("a".repeat(200))).toBe(`paginas/${"a".repeat(200)}.txt`);
  });

  it("ninguna página pisa el índice, ni con el id «indice»", () => {
    expect(INDEX_FILE).toBe("indice.txt");
    expect(pageFile("indice")).not.toBe(INDEX_FILE);
  });
});

describe("responseFile", () => {
  it("solo el número, con ceros, en respuestas/; .json si lo es, si no .txt", () => {
    expect(responseFile(1, "application/json; charset=utf-8")).toBe("respuestas/000001.json");
    expect(responseFile(2, "application/problem+json")).toBe("respuestas/000002.json");
    expect(responseFile(999_999, "text/html")).toBe("respuestas/999999.txt");
    expect(responseFile(3, "")).toBe("respuestas/000003.txt");
    expect(responseFile(4, "image/svg+xml")).toBe("respuestas/000004.txt");
  });
  it("fuera de rango, no", () => {
    for (const n of [0, -1, 1.5, 1_000_000, Number.NaN])
      expect(() => responseFile(n, "application/json"), String(n)).toThrow(RangeError);
  });
});

describe("responseDisposition", () => {
  it("se guarda lo JSON y lo de texto del propio servidor", () => {
    expect(responseDisposition(`${O}/_/kb/query`, O, "application/json; charset=utf-8")).toBe(
      "save",
    );
    expect(responseDisposition(`${O}/_/x`, O, "application/problem+json")).toBe("save");
    expect(responseDisposition(`${O}/_/editor/kb/`, O, "text/html")).toBe("save");
    expect(responseDisposition(`${O}/robots.txt`, O, "TEXT/PLAIN")).toBe("save");
  });

  it("lo que no se conoce, o sin tipo, también: la orden dice si no es texto", () => {
    for (const t of [
      "",
      "image/svg+xml",
      "application/xml",
      "text/markdown",
      "text/csv",
      "text/event-stream",
      "application/octet-stream",
      "application/pdf",
    ])
      expect(responseDisposition(`${O}/_/algo`, O, t), t).toBe("save");
  });

  it("un adjunto de la KB se cuenta aparte, sea del tipo que sea", () => {
    expect(responseDisposition(`${O}/_/kb/notas/blobs/${"a".repeat(64)}`, O, "text/plain")).toBe(
      "unchecked",
    );
    expect(responseDisposition(`${O}/_/kb/notas/blobs/x`, O, "application/pdf")).toBe("unchecked");
  });

  it("el código de la app, sus imágenes y lo de otro origen, no", () => {
    expect(responseDisposition(`${O}/_/editor/assets/a.js`, O, "text/javascript")).toBe("ignore");
    expect(responseDisposition(`${O}/_/editor/assets/a.css`, O, "text/css")).toBe("ignore");
    expect(responseDisposition(`${O}/favicon.ico`, O, "image/x-icon")).toBe("ignore");
    expect(responseDisposition(`${O}/_/editor/assets/a.js`, O, "application/javascript")).toBe(
      "ignore",
    );
    expect(responseDisposition(`${O}/_/editor/assets/m.wasm`, O, "application/wasm")).toBe(
      "ignore",
    );
    expect(responseDisposition(`${O}/_/editor/assets/f.woff2`, O, "font/woff2")).toBe("ignore");
    expect(responseDisposition(`${O}/_/editor/assets/i.png`, O, "image/png")).toBe("ignore");
    expect(responseDisposition("https://otro.example/_/kb/query", O, "application/json")).toBe(
      "ignore",
    );
    expect(responseDisposition("no es una url", O, "application/json")).toBe("ignore");
  });
});

describe("reconcile", () => {
  it("lo que falta y lo que sobra, ordenado", () => {
    expect(reconcile(["c", "a", "b"], ["b", "z"])).toEqual({ missing: ["a", "c"], extra: ["z"] });
  });
  it("todo visto: nada", () => {
    expect(reconcile(["a", "b"], ["b", "a"])).toEqual({ missing: [], extra: [] });
  });
});

describe("verdictOf", () => {
  it("0 limpio, 1 con problemas", () => {
    expect(verdictOf({ status: 0, signal: null })).toBe("clean");
    expect(verdictOf({ status: 1, signal: null })).toBe("problems");
  });
  it("cualquier otra cosa es que no se comprobó, nunca «limpio»", () => {
    expect(verdictOf({ status: 2, signal: null })).toBe("unchecked");
    expect(verdictOf({ status: 127, signal: null })).toBe("unchecked");
    expect(verdictOf({ status: null, signal: "SIGKILL" })).toBe("unchecked");
    expect(verdictOf({ status: 0, signal: "SIGTERM" })).toBe("unchecked");
    expect(verdictOf({ status: 0, signal: null, error: new Error("ENOENT") })).toBe("unchecked");
    expect(verdictOf({ status: null, signal: null })).toBe("unchecked");
  });
});

describe("parseCommand", () => {
  it("un array JSON de cadenas", () => {
    expect(parseCommand('["python3","-I","-B","/c/comprobar.py","/c/comp","/c/arbol"]')).toEqual([
      "python3",
      "-I",
      "-B",
      "/c/comprobar.py",
      "/c/comp",
      "/c/arbol",
    ]);
  });
  it("nada de una línea para un shell, ni vacíos", () => {
    for (const malo of [undefined, "", "  ", "python3 x.py", "[]", '[""]', "[1]", '{"a":1}', '"x"'])
      expect(() => parseCommand(malo), String(malo)).toThrow(/rastreo: /);
  });
});

describe("parseKbs", () => {
  it("un array JSON de ids de KB, en su orden", () => {
    expect(parseKbs('["kb-general","kb-equipo","kb-privada","kb-otra"]')).toEqual([
      "kb-general",
      "kb-equipo",
      "kb-privada",
      "kb-otra",
    ]);
    expect(parseKbs('["una"]')).toEqual(["una"]);
  });
  it("nada que no sea un array de ids válidos, sin repetir y sin vacío", () => {
    for (const malo of [
      undefined,
      "",
      "  ",
      "kb-general",
      "kb-general,kb-privada",
      "[]",
      "{}",
      '"kb-general"',
      '{"a":"kb-general"}',
      "[1]",
      "[null]",
      '[["kb-general"]]',
      '[""]',
      '["Docs"]',
      '["a/b"]',
      '["../x"]',
      '["-a"]',
      '["a b"]',
      '["kb-general","kb-general"]',
      `["${"a".repeat(64)}"]`,
    ])
      expect(() => parseKbs(malo), String(malo)).toThrow(/rastreo: /);
    expect(parseKbs(`["${"a".repeat(63)}"]`)).toEqual(["a".repeat(63)]);
  });
});

describe("kbDumpDir", () => {
  it("el id de la KB: un nombre solo, distinto para cada KB", () => {
    expect(kbDumpDir("kb-general")).toBe("kb-general");
    expect(kbDumpDir("kb-privada")).not.toBe(kbDumpDir("kb-general"));
  });
  it("nunca un nombre que salga del volcado o pise paginas/, respuestas/ o indice.txt", () => {
    for (const malo of ["", ".", "..", "../x", "a/b", "a\\b", "A", "a.b", "indice.txt", "ñ"])
      expect(() => kbDumpDir(malo), malo).toThrow(RangeError);
  });
});

describe("overallVerdict", () => {
  const r = (...v: ("clean" | "problems" | "unchecked")[]) =>
    v.map((verdict, i) => ({ kb: `kb-${String(i)}`, verdict }));
  it("limpio solo si todas lo están", () => {
    expect(overallVerdict(r("clean"))).toBe("clean");
    expect(overallVerdict(r("clean", "clean", "clean"))).toBe("clean");
  });
  it("una con problemas, problemas, aunque otra no se comprobara", () => {
    expect(overallVerdict(r("clean", "problems"))).toBe("problems");
    expect(overallVerdict(r("unchecked", "problems", "clean"))).toBe("problems");
  });
  it("una sin comprobar, o ninguna KB, nunca limpio", () => {
    expect(overallVerdict(r("clean", "unchecked"))).toBe("unchecked");
    expect(overallVerdict(r("unchecked"))).toBe("unchecked");
    expect(overallVerdict([])).toBe("unchecked");
  });
});

describe("describeVerdicts", () => {
  it("cada KB con su resultado, en su orden", () => {
    expect(
      describeVerdicts([
        { kb: "kb-general", verdict: "clean" },
        { kb: "kb-privada", verdict: "unchecked" },
        { kb: "kb-equipo", verdict: "problems" },
      ]),
    ).toBe("kb-general: clean; kb-privada: unchecked; kb-equipo: problems");
  });
});
