// SPDX-License-Identifier: GPL-3.0-or-later
// Las respuestas de kb/query.search de MAE (pruebas/datos/busqueda/query_search.json, v0.14.296, la
// búsqueda por palabras de #1237), leídas como las lee el buscador (src/editor/buscar.ts): cada caso se
// lee, el trozo resaltado es el de MAE, y «más» recorre sus páginas hasta la última.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  highlightPieces,
  hitSnippetPieces,
  parseSearchAnswer,
  SEARCH_SETTLE_MS,
  Searcher,
  type Piece,
  type SearchState,
} from "../../src/editor/buscar.ts";
import { SEARCH_TEXT } from "../../src/editor/textos-buscar.ts";

type Obj = Record<string, unknown>;
const URL_DATOS = new URL("../datos/busqueda/", import.meta.url);
const crudo = readFileSync(new URL("query_search.json", URL_DATOS));
const F = JSON.parse(crudo.toString("utf8")) as { method: string; cases: Obj[] };
const caso = (nombre: string): Obj => {
  const c = F.cases.find((x) => x["name"] === nombre);
  if (c === undefined) throw new Error(`falta el caso «${nombre}»`);
  return c;
};
const resultado = (nombre: string) => caso(nombre)["result"] as Obj;
const consulta = (nombre: string) => String((caso(nombre)["params"] as Obj)["query"]);
const marks = (ps: Piece[]) => ps.filter((p) => p.mark).map((p) => p.text);
const joined = (ps: Piece[]) => ps.map((p) => p.text).join("");

describe("las respuestas de búsqueda de MAE (query_search.json)", () => {
  it("es el fichero copiado: la huella de PROCEDENCIA", () => {
    const procedencia = readFileSync(new URL("PROCEDENCIA", URL_DATOS), "utf8");
    const huella = /^sha256: ([0-9a-f]{64})$/m.exec(procedencia)?.[1];
    expect(createHash("sha256").update(crudo).digest("hex")).toBe(huella);
    expect(F.method).toBe("kb/query.search");
  });

  it("cada respuesta se lee: sus resultados, su cuenta, su página siguiente y su resaltado", () => {
    const conRespuesta = F.cases.filter((c) => c["result"] !== undefined);
    expect(conRespuesta.length).toBeGreaterThanOrEqual(13);
    for (const c of conRespuesta) {
      const r = c["result"] as Obj;
      const a = parseSearchAnswer(r);
      const nombre = String(c["name"]);
      expect(a, nombre).toBeDefined();
      const filas = r["results"] as Obj[];
      expect(
        a?.hits.map((h) => h.id),
        nombre,
      ).toEqual(filas.map((f) => f["id"]));
      expect(a?.matched, nombre).toBe(r["matched"]);
      expect(a?.nextOffset, nombre).toBe(r["next_offset"]);
      expect(a?.truncated, nombre).toBe(r["truncated"]);
      // El resaltado de MAE casa siempre con su trozo: se queda tal cual.
      expect(
        a?.hits.map((h) => h.highlight),
        nombre,
      ).toEqual(filas.map((f) => f["highlight"]));
    }
  });

  it("el trozo pintado es el de MAE, letra a letra, con su coincidencia marcada", () => {
    for (const c of F.cases) {
      const r = c["result"] as Obj | undefined;
      if (r === undefined) continue;
      const q = String((c["params"] as Obj)["query"]);
      for (const h of parseSearchAnswer(r)?.hits ?? []) {
        const ps = hitSnippetPieces(h, q);
        expect(joined(ps), String(c["name"])).toBe(h.excerpt);
        if (h.highlight)
          expect(marks(ps).join(" "), String(c["name"])).toContain(h.highlight.match);
      }
    }
  });

  it("sin acento, con acento, en mayúsculas: el título se resalta igual que lo encuentra MAE", () => {
    for (const nombre of [
      "accents and case fold, ranked",
      "case folds",
      "a query without its accent",
    ]) {
      const a = parseSearchAnswer(resultado(nombre));
      const titulo = a?.hits[0]?.title ?? "";
      expect(marks(highlightPieces(titulo, consulta(nombre))), nombre).toEqual(["Árbol"]);
    }
  });

  it("una frase se resalta entera; una etiqueta no se resalta", () => {
    const frase = parseSearchAnswer(resultado("a phrase"))?.hits[0];
    expect(frase && marks(hitSnippetPieces(frase, consulta("a phrase")))).toEqual([
      "árbol genealógico",
    ]);
    const etiqueta = parseSearchAnswer(resultado("a tag"))?.hits[0];
    expect(etiqueta && marks(hitSnippetPieces(etiqueta, consulta("a tag")))).toEqual([]);
  });

  it("«más» recorre las páginas de MAE (una, la siguiente, la última) con el offset que MAE da", async () => {
    const paginas = new Map<number, Obj>([
      [0, resultado("a page of one")],
      [1, resultado("the next page")],
      [2, resultado("the last page")],
    ]);
    const pedidos: (number | undefined)[] = [];
    const estados: SearchState[] = [];
    let ahora: (() => void) | undefined;
    const s = new Searcher({
      text: SEARCH_TEXT.en,
      read: (_q, offset) => {
        pedidos.push(offset);
        return Promise.resolve(paginas.get(offset ?? 0));
      },
      onState: (e) => estados.push(e),
      timers: {
        setTimeout: ((f: () => void) => {
          ahora = f;
          return 1;
        }) as unknown as typeof setTimeout,
        clearTimeout: () => undefined,
      },
      settleMs: SEARCH_SETTLE_MS,
    });
    s.type(consulta("a page of one"));
    ahora?.();
    await Promise.resolve();
    s.more();
    await Promise.resolve();
    await Promise.resolve();
    s.more();
    await Promise.resolve();
    await Promise.resolve();
    s.more(); // la última: no pide más
    expect(pedidos).toEqual([undefined, 1, 2]);
    const fin = s.state;
    expect(fin.kind).toBe("results");
    if (fin.kind !== "results") return;
    expect(fin.answer.hits.map((h) => h.id)).toEqual([
      "0c000000-0000-4000-8000-000000000001",
      "0c000000-0000-4000-8000-000000000002",
      "0c000000-0000-4000-8000-000000000004",
    ]);
    expect(fin.answer.nextOffset).toBeNull();
    expect(fin.answer.matched).toBe(3);
  });
});
