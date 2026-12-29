// SPDX-License-Identifier: GPL-3.0-or-later
// Los enlaces de la KB sacados de los cuerpos cuando MAE no los da (src/editor/enlaces-cuerpo.ts).
import { beforeEach, describe, expect, it } from "vitest";
import {
  BODY_READS_AT_ONCE,
  forgetLinkCache,
  idLinksOf,
  MAX_LINKS_PER_PAGE,
  MAX_SCANNED_CHARS,
  scanLinks,
  needsBodyLinks,
  withLinks,
  type Read,
} from "../../src/editor/enlaces-cuerpo.ts";

describe("idLinksOf", () => {
  it("los [[id:…]] con o sin descripción, una vez cada uno, en orden", () => {
    const body =
      "Ver [[id:a]] y [[id:b][la b]]; otra vez [[id:a][A]].\n- [[id:hub:inicio][Inicio]]";
    expect(idLinksOf(body)).toEqual(["a", "b", "hub:inicio"]);
  });
  it("con búsqueda (::), el id sin ella; los que no son id, fuera", () => {
    expect(
      idLinksOf("[[id:x::*Título]] [[file:otro.org]] [[https://ejemplo.org][web]] [[id:]]"),
    ).toEqual(["x"]);
  });
  it("un enlace con tipo (?rel=…, ADR-030 de MAE): el id sin la consulta", () => {
    expect(idLinksOf("[[id:X?rel=part-of]] y [[id:hub:Y?rel=covers&w=2][Y]]")).toEqual([
      "X",
      "hub:Y",
    ]);
  });
  it("un cuerpo hostil («[[id:» repetido, sin cerrar) se recorre enseguida: sin enlaces", () => {
    // Con la expresión de antes, cuadrática, 400 KB tardaban ~7 s (pasaba del tope de la prueba).
    expect(idLinksOf("[[id:".repeat(100_000))).toEqual([]);
    expect(idLinksOf("[[id:a".repeat(100_000) + "]]")).toEqual(["a"]);
  });
  it("los topes: lo escaneado y los enlaces por página; pasados, la página cuenta como cortada", () => {
    const muchos = Array.from(
      { length: MAX_LINKS_PER_PAGE + 5 },
      (_, i) => `[[id:n${String(i)}]]`,
    ).join(" ");
    const r = scanLinks(muchos);
    expect(r.links).toHaveLength(MAX_LINKS_PER_PAGE);
    expect(r.cut).toBe(true);
    const largo = "x".repeat(MAX_SCANNED_CHARS) + "[[id:tarde]]";
    expect(scanLinks(largo)).toEqual({ links: [], cut: true });
    expect(scanLinks("[[id:a]]")).toEqual({ links: ["a"], cut: false });
  });
  it("uno roto o a medias no cuenta", () => {
    expect(idLinksOf("[[id:a] [id:b]] [[id:c")).toEqual([]);
  });
});

describe("needsBodyLinks", () => {
  it("una KB sin cifrar, con páginas y ninguna arista: sí", () => {
    expect(needsBodyLinks({ encryption: "none", nodes: ["a", "b"], edges: [] })).toBe(true);
  });
  it("con aristas de MAE, cifrada, con una sola página o con otra forma: no", () => {
    expect(needsBodyLinks({ encryption: "none", nodes: ["a", "b"], edges: [["a", "b"]] })).toBe(
      false,
    );
    expect(needsBodyLinks({ encryption: "e2e", nodes: ["a", "b"], edges: [] })).toBe(false);
    expect(needsBodyLinks({ encryption: "none", nodes: ["a"], edges: [] })).toBe(false);
    expect(needsBodyLinks({ nodes: ["a", "b"] })).toBe(false);
    expect(needsBodyLinks(null)).toBe(false);
  });
});

/** Una sesión de mentira: el grafo y los cuerpos, contando lecturas y cuántas van a la vez. */
function sesion(graph: unknown, cuerpos: Record<string, unknown>) {
  const s = {
    gets: [] as string[],
    graphParams: [] as Record<string, unknown>[],
    enVuelo: 0,
    maximo: 0,
  };
  const read: Read = async (method, params) => {
    if (method === "kb/query.graph") {
      s.graphParams.push(params);
      return graph;
    }
    const id = String(params["node_id"]);
    s.gets.push(id);
    s.enVuelo++;
    s.maximo = Math.max(s.maximo, s.enVuelo);
    await new Promise((r) => setTimeout(r, 1));
    s.enVuelo--;
    const c = cuerpos[id];
    if (c instanceof Error) throw c;
    return c;
  };
  return { s, read };
}

describe("withLinks", () => {
  beforeEach(() => {
    forgetLinkCache();
  });
  it("con aristas de MAE, las suyas, sin leer ningún cuerpo", async () => {
    const g = {
      encryption: "none",
      nodes: ["a", "b"],
      edges: [["a", "b"]],
      edges_truncated: false,
    };
    const { s, read } = sesion(g, {});
    expect(await withLinks(read)).toBe(g);
    // El grafo se pide con las aristas de los cajones (:PART_OF:), fijado a mano (no el de omisión).
    expect(s.graphParams).toEqual([{ reading: "all" }]);
    expect(s.gets).toEqual([]);
  });
  it("sin aristas, las de los cuerpos; unas pocas lecturas a la vez, con el avance", async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `n${String(i)}`);
    const cuerpos = Object.fromEntries(
      ids.map((id, i) => [id, { body: `[[id:n${String((i + 1) % 20)}]]`, body_truncated: false }]),
    );
    const { s, read } = sesion(
      { encryption: "none", nodes: ids, edges: [], edges_truncated: false },
      cuerpos,
    );
    const avance: [number, number][] = [];
    const r = (await withLinks(read, (d, n) => avance.push([d, n]))) as {
      edges: [string, string][];
      edges_truncated: boolean;
      edges_from_bodies: boolean;
    };
    expect(r.edges).toHaveLength(20);
    expect(r.edges).toContainEqual(["n19", "n0"]);
    expect(r.edges_truncated).toBe(false);
    expect(r.edges_from_bodies).toBe(true);
    expect(s.gets.sort()).toEqual([...ids].sort());
    expect(s.maximo).toBeLessThanOrEqual(BODY_READS_AT_ONCE);
    expect(s.maximo).toBeGreaterThan(1);
    expect(avance[0]).toEqual([0, 20]);
    expect(avance.at(-1)).toEqual([20, 20]);
  });
  it("lo leído se guarda: la segunda vez solo se leen las páginas nuevas", async () => {
    const cuerpos = { a: { body: "[[id:b]]" }, b: { body: "" }, c: { body: "[[id:a]]" } };
    const uno = sesion({ encryption: "none", nodes: ["a", "b"], edges: [] }, cuerpos);
    await withLinks(uno.read);
    const dos = sesion({ encryption: "none", nodes: ["a", "b", "c"], edges: [] }, cuerpos);
    const r = (await withLinks(dos.read)) as { edges: [string, string][] };
    expect(dos.s.gets).toEqual(["c"]);
    expect(r.edges).toEqual([
      ["a", "b"],
      ["c", "a"],
    ]);
  });
  it("un cuerpo cortado o que no se lee: sin sus enlaces, y se dice que faltan", async () => {
    const { read } = sesion(
      { encryption: "none", nodes: ["a", "b", "c"], edges: [] },
      {
        a: { body: "[[id:b]]", body_truncated: true },
        b: new Error("no contestó"),
        c: { body: "[[id:a]]" },
      },
    );
    const r = (await withLinks(read)) as { edges: [string, string][]; edges_truncated: boolean };
    expect(r.edges).toEqual([
      ["a", "b"],
      ["c", "a"],
    ]);
    expect(r.edges_truncated).toBe(true);
  });
});
