// SPDX-License-Identifier: GPL-3.0-or-later
// La columna izquierda y el índice (src/editor/explorador.ts, columna-izquierda.ts, vista-indice.ts,
// textos-izquierda.ts): las carpetas por el prefijo del id, el orden, el filtro, cuándo se abren solas,
// el filtro calmado, y el catálogo de sus textos.
import { readFileSync } from "node:fs";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AUTO_OPEN_UP_TO,
  firstShown,
  folderOf,
  groupPages,
  openFolders,
  plain,
  type PageRef,
} from "../../src/editor/explorador.ts";
import { debounce, pageForEnter, shortVersion } from "../../src/editor/columna-izquierda.ts";
import { countFolders, pagesWithTag } from "../../src/editor/vista-indice.ts";
import { ACCENT_IDS, LEFT_TEXT } from "../../src/editor/textos-izquierda.ts";

const p = (id: string, titulo: string): PageRef => ({ id, titulo });

describe("folderOf", () => {
  it("sin prefijo, la carpeta del tipo (:KIND:), con el nombre del catálogo; «note», ninguna", () => {
    const kinds = { procedure: "Procedures", term: "Glossary" };
    const pag = (tipo?: string) => ({
      id: "0b9c2f1e-7d3a-4c55-9a51-2f8e8d1c6b70",
      titulo: "",
      ...(tipo ? { tipo } : {}),
    });
    expect(folderOf(pag("procedure"), kinds)).toBe("Procedures");
    expect(folderOf(pag("Term"), kinds)).toBe("Glossary");
    expect(folderOf(pag("note"), kinds)).toBeUndefined();
    expect(folderOf(pag(), kinds)).toBeUndefined();
    // Un tipo que el catálogo no tiene: tal cual, con mayúscula.
    expect(folderOf(pag("widget"), kinds)).toBe("Widget");
    // Con prefijo en el id, manda el prefijo.
    expect(folderOf({ id: "hub:x", titulo: "", tipo: "procedure" }, kinds)).toBe("hub");
  });
  it("cada tipo de la documentación tiene su nombre en los dos idiomas", () => {
    for (const k of [
      "procedure",
      "step",
      "document",
      "component",
      "role",
      "tool",
      "template",
      "term",
      "requirement",
      "source",
      "index",
      "hub",
      "inventory",
    ]) {
      expect(LEFT_TEXT.en.kinds[k], k).toBeDefined();
      expect(LEFT_TEXT.es.kinds[k], k).toBeDefined();
    }
  });
  it("la carpeta es lo de antes del primer «:», si hay algo a los dos lados", () => {
    expect(folderOf({ id: "hub:start-here", titulo: "" })).toBe("hub");
    expect(folderOf({ id: "atom:a:b", titulo: "" })).toBe("atom");
    expect(folderOf({ id: "index", titulo: "" })).toBeUndefined();
    expect(folderOf({ id: ":raro", titulo: "" })).toBeUndefined();
    expect(folderOf({ id: "hub:", titulo: "" })).toBeUndefined();
    expect(folderOf({ id: "0b9c2f1e-7d3a-4c55-9a51-2f8e8d1c6b70", titulo: "" })).toBeUndefined();
  });
});

describe("groupPages", () => {
  const nodos = [
    p("n1", "Uno"),
    p("atom:b", "ADR 10"),
    p("hub:x", "Inicio"),
    p("atom:a", "ADR 2"),
    p("n2", "Dos"),
    p("atom:c", "adr 2"),
  ];
  it("carpetas por nombre, sus páginas por título (2 antes que 10; a igual título, por id), y las sueltas aparte", () => {
    const g = groupPages(nodos, "");
    expect(g.folders.map((f) => f.name)).toEqual(["atom", "hub"]);
    expect(g.folders[0]?.pages.map((x) => x.id)).toEqual(["atom:a", "atom:c", "atom:b"]);
    expect(g.loose.map((x) => x.titulo)).toEqual(["Dos", "Uno"]);
    expect([g.total, g.shown, g.filtering]).toEqual([6, 6, false]);
  });
  it("el filtro mira título e id, sin mayúsculas ni acentos, y quita las carpetas vacías", () => {
    const g = groupPages([...nodos, p("source:cafe", "Café con leche")], "  CAFÉ ");
    expect(g.folders.map((f) => f.name)).toEqual(["source"]);
    expect(g.loose).toEqual([]);
    expect([g.shown, g.filtering]).toEqual([1, true]);
    expect(groupPages(nodos, "hub").folders.map((f) => f.name)).toEqual(["hub"]);
    expect(groupPages(nodos, "zzz").shown).toBe(0);
  });
  it("un filtro no casa con el final del título y el principio del id juntos", () => {
    expect(groupPages([p("n1", "Uno")], "unon1").shown).toBe(0);
  });
  it("propiedad: cada página que pasa el filtro sale una vez, en su carpeta, y nada más", () => {
    const id = fc.oneof(
      fc.stringMatching(/^[a-z]{1,6}$/),
      fc
        .tuple(fc.constantFrom("hub", "atom", "source"), fc.stringMatching(/^[a-z]{1,6}$/))
        .map(([a, b]) => `${a}:${b}`),
    );
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.record({ id, titulo: fc.string({ maxLength: 8 }) }), {
          selector: (n) => n.id,
          maxLength: 40,
        }),
        fc.string({ maxLength: 3 }),
        (ns, filtro) => {
          const g = groupPages(ns, filtro);
          const f = plain(filtro.trim());
          const esperadas = ns.filter(
            (n) => f === "" || plain(n.titulo).includes(f) || plain(n.id).includes(f),
          );
          const salen = [...g.folders.flatMap((c) => c.pages), ...g.loose];
          expect(salen.map((n) => n.id).sort()).toEqual(esperadas.map((n) => n.id).sort());
          expect(g.shown).toBe(esperadas.length);
          for (const c of g.folders) for (const n of c.pages) expect(folderOf(n)).toBe(c.name);
          for (const n of g.loose) expect(folderOf(n)).toBeUndefined();
        },
      ),
    );
  });
});

describe("firstShown y pageForEnter", () => {
  it("la primera en el orden del explorador: las carpetas antes que las sueltas", () => {
    const g = groupPages([p("a", "Aaa"), p("hub:z", "Zzz")], "");
    expect(firstShown(g)?.id).toBe("hub:z");
    expect(pageForEnter(g)).toBe("hub:z");
    expect(pageForEnter(groupPages([p("a", "Aaa")], ""))).toBe("a");
    expect(pageForEnter(groupPages([p("a", "Aaa")], "zzz"))).toBeUndefined();
    expect(pageForEnter(undefined)).toBeUndefined();
  });
});

describe("openFolders", () => {
  const muchas = (n: number, carpeta: string) =>
    Array.from({ length: n }, (_, i) => p(`${carpeta}:${String(i)}`, `nota ${String(i)}`));
  it("sin filtro, solo las que abrió la persona", () => {
    const g = groupPages([...muchas(3, "atom"), ...muchas(3, "hub")], "");
    expect([...openFolders(g, new Set(["hub"]))]).toEqual(["hub"]);
  });
  it(`filtrando, todas si quedan ${String(AUTO_OPEN_UP_TO)} páginas o menos; con una más, solo las elegidas`, () => {
    const justas = groupPages(
      [...muchas(AUTO_OPEN_UP_TO - 1, "atom"), ...muchas(1, "hub")],
      "nota",
    );
    expect(justas.shown).toBe(AUTO_OPEN_UP_TO);
    expect([...openFolders(justas, new Set())].sort()).toEqual(["atom", "hub"]);
    const demasiadas = groupPages(
      [...muchas(AUTO_OPEN_UP_TO, "atom"), ...muchas(1, "hub")],
      "nota",
    );
    expect([...openFolders(demasiadas, new Set(["hub"]))]).toEqual(["hub"]);
  });
});

describe("las páginas sin carpeta, en «Other pages» cuando la KB tiene otras carpetas", () => {
  const p = (id: string, tipo?: string) => ({ id, titulo: id, ...(tipo ? { tipo } : {}) });
  const kinds = { procedure: "Procedures" };
  it("con otras carpetas: las sueltas, en la suya; sin ninguna, sueltas", () => {
    const g = groupPages([p("a", "procedure"), p("b"), p("c")], "", kinds, "Other pages");
    expect(g.folders.map((f) => [f.name, f.pages.map((x) => x.id)])).toEqual([
      ["Procedures", ["a"]],
      ["Other pages", ["b", "c"]],
    ]);
    expect(g.loose).toEqual([]);
    const sola = groupPages([p("b"), p("c")], "", kinds, "Other pages");
    expect(sola.folders).toEqual([]);
    expect(sola.loose.map((x) => x.id)).toEqual(["b", "c"]);
  });
  it("los tipos de la documentación (29/11), cada uno con su nombre", () => {
    for (const k of [
      "inventory",
      "requirement",
      "term",
      "document",
      "index",
      "component",
      "diagram",
      "procedure",
      "tool",
      "template",
      "hub",
      "map",
    ])
      expect(LEFT_TEXT.en.kinds[k], k).toBeDefined();
  });
});

describe("pagesWithTag (la página de una etiqueta)", () => {
  const n = (id: string, etiquetas?: string[]) => ({
    id,
    titulo: id,
    ...(etiquetas ? { etiquetas } : {}),
  });
  it("las páginas con la etiqueta, sin distinguir mayúsculas; las demás, fuera", () => {
    const nodos = [n("a", ["Calidad", "red"]), n("b", ["calidad"]), n("c", ["otra"]), n("d")];
    expect(pagesWithTag(nodos, "calidad").map((x) => x.id)).toEqual(["a", "b"]);
    expect(pagesWithTag(nodos, " Red ").map((x) => x.id)).toEqual(["a"]);
    expect(pagesWithTag(nodos, "nada")).toEqual([]);
    expect(pagesWithTag(nodos, "  ")).toEqual([]);
  });
  it("sus textos, en los dos idiomas", () => {
    expect(LEFT_TEXT.en.tagTitle("calidad")).toBe("Pages tagged “calidad”");
    expect(LEFT_TEXT.es.tagSummary(1)).toBe("1 página");
    expect(LEFT_TEXT.en.tagSummary(3)).toBe("3 pages");
  });
});

describe("countFolders", () => {
  it("cuenta los prefijos distintos", () => {
    expect(countFolders([p("a", "A"), p("hub:1", "B"), p("hub:2", "C"), p("atom:1", "D")])).toBe(2);
    expect(countFolders([])).toBe(0);
  });
});

describe("debounce", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  it("una llamada tras la última, a su tiempo; flush la adelanta; cancel la quita", () => {
    vi.useFakeTimers();
    const f = vi.fn();
    const d = debounce(f, 100);
    d();
    vi.advanceTimersByTime(60);
    d();
    vi.advanceTimersByTime(60);
    expect(f).not.toHaveBeenCalled();
    vi.advanceTimersByTime(40);
    expect(f).toHaveBeenCalledTimes(1);
    d();
    d.flush();
    expect(f).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(200);
    expect(f).toHaveBeenCalledTimes(2);
    d.flush();
    expect(f).toHaveBeenCalledTimes(2);
    d();
    d.cancel();
    vi.advanceTimersByTime(200);
    expect(f).toHaveBeenCalledTimes(2);
  });
});

describe("el catálogo de la columna izquierda", () => {
  const claves = (o: object): string[] =>
    Object.entries(o).flatMap(([k, v]: [string, unknown]) =>
      typeof v === "object" && v !== null ? claves(v).map((c) => `${k}.${c}`) : [k],
    );
  const vacios = (o: object): string[] =>
    Object.entries(o).flatMap(([k, v]: [string, unknown]) =>
      typeof v === "string"
        ? v.trim() === ""
          ? [k]
          : []
        : typeof v === "object" && v
          ? vacios(v)
          : [],
    );
  it("los dos idiomas tienen los mismos textos, y ninguno vacío", () => {
    expect(claves(LEFT_TEXT.en).sort()).toEqual(claves(LEFT_TEXT.es).sort());
    expect(vacios(LEFT_TEXT.en)).toEqual([]);
    expect(vacios(LEFT_TEXT.es)).toEqual([]);
    for (const t of [LEFT_TEXT.en, LEFT_TEXT.es])
      for (const n of [0, 1, 2]) {
        expect(t.pageCount(n)).toContain(String(n));
        expect(t.indexSummary(n, n)).toContain(String(n));
      }
    expect(LEFT_TEXT.en.pageCount(1)).toBe("1 page");
    expect(LEFT_TEXT.es.pageCount(4)).toBe("4 páginas");
  });
  it("nombra todos los acentos de las paletas de MAE (los lee su menú de #mae-theme)", () => {
    const guion = readFileSync(
      new URL("../../vendor/mae-sitio/publico/prepaint.js", import.meta.url),
      "utf8",
    );
    const linea = /var data = (\{.*\});/.exec(guion)?.[1];
    expect(linea).toBeDefined();
    const datos = JSON.parse(linea ?? "{}") as {
      palettes: Record<string, { accents: { items: Record<string, unknown> } | null }>;
    };
    const usados = new Set(
      Object.values(datos.palettes).flatMap((x) => Object.keys(x.accents?.items ?? {})),
    );
    expect(usados.size).toBeGreaterThan(0);
    for (const a of usados) expect(ACCENT_IDS).toContain(a);
  });
});

describe("shortVersion (el pie de la columna)", () => {
  it("un commit, sus 8 primeras cifras; otra cosa, tal cual", () => {
    expect(shortVersion("5edc66ea737ea3385a2520dfe3ff3e380c551844")).toBe("5edc66ea");
    expect(shortVersion(" desarrollo ")).toBe("desarrollo");
    expect(shortVersion("v1.2.3")).toBe("v1.2.3");
  });
});
