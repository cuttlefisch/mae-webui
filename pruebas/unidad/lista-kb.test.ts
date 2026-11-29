// SPDX-License-Identifier: GPL-3.0-or-later
// La lista de nodos de una KB por kb/query.list: páginas, comprobación de lo que llega y una lista que
// no avanza.
import { describe, expect, it } from "vitest";
import { listarKb, listarPagina, type Pedir, tituloDe } from "../../src/demonio/lista-kb";

const con =
  (respuesta: unknown): Pedir =>
  () =>
    Promise.resolve(respuesta);

describe("la lista de nodos de una KB", () => {
  it("recorre todas las páginas con after, en el orden en que llegan", async () => {
    const paginas = [
      { nodes: [{ id: "a", version: "1", title: "A" }], next_after: "a" },
      { nodes: [{ id: "b", version: "1", title: "B" }], next_after: null },
    ];
    const pedidas: unknown[] = [];
    const pedir: Pedir = (m, p) => {
      pedidas.push([m, p]);
      return Promise.resolve(paginas[pedidas.length - 1]);
    };
    expect((await listarKb(pedir, "kb1")).map((n) => n.id)).toEqual(["a", "b"]);
    expect(pedidas).toEqual([
      ["kb/query.list", { kb_id: "kb1", limit: 200 }],
      ["kb/query.list", { kb_id: "kb1", limit: 200, after: "a" }],
    ]);
  });

  it("los alias y las etiquetas, si vienen como listas: solo sus textos; si no, no están", async () => {
    const p = await listarPagina(
      con({
        nodes: [
          { id: "a", version: "1", aliases: ["Uno", 2, null], tags: ["x"] },
          { id: "b", version: "1", aliases: "Dos", tags: { x: 1 } },
          { id: "c", version: "1" },
        ],
        next_after: null,
      }),
      "kb1",
      undefined,
    );
    expect(p.nodes.map((n) => [n.aliases, n.tags])).toEqual([
      [["Uno"], ["x"]],
      [undefined, undefined],
      [undefined, undefined],
    ]);
    expect("aliases" in (p.nodes[2] ?? {})).toBe(false);
  });

  it("el tipo (kind), si es un texto no vacío; si no, no está", async () => {
    const p = await listarPagina(
      con({
        nodes: [
          { id: "a", version: "1", kind: "procedure" },
          { id: "b", version: "1", kind: "" },
          { id: "c", version: "1", kind: 3 },
          { id: "d", version: "1" },
        ],
        next_after: null,
      }),
      "kb1",
      undefined,
    );
    expect(p.nodes.map((n) => n.kind)).toEqual(["procedure", undefined, undefined, undefined]);
    expect("kind" in (p.nodes[1] ?? {})).toBe(false);
  });

  it("una lista que no avanza (la misma, o un ciclo) es un error, no un bucle sin fin", async () => {
    let n = 0;
    const atascada: Pedir = () => {
      if (++n > 50) return Promise.reject(new Error("bucle sin fin"));
      return Promise.resolve({ nodes: [], next_after: "a" });
    };
    await expect(listarKb(atascada, "kb1")).rejects.toThrow(/no avanza/);
    n = 0;
    const ciclo: Pedir = () => {
      if (++n > 50) return Promise.reject(new Error("bucle sin fin"));
      return Promise.resolve({ nodes: [], next_after: n % 2 === 1 ? "a" : "b" });
    };
    await expect(listarKb(ciclo, "kb1")).rejects.toThrow(/no avanza/);
  });

  it("lo que no tiene la forma que debe es un error, no un nodo a medias", async () => {
    await expect(listarPagina(con({}), "kb1", undefined)).rejects.toThrow(/sin nodes/);
    await expect(
      listarPagina(con({ nodes: [{ version: "1" }], next_after: null }), "kb1", undefined),
    ).rejects.toThrow(/sin id/);
    await expect(
      listarPagina(con({ nodes: [{ id: "a" }], next_after: null }), "kb1", undefined),
    ).rejects.toThrow(/sin versión/);
    await expect(listarPagina(con({ nodes: [], next_after: 3 }), "kb1", undefined)).rejects.toThrow(
      /next_after/,
    );
    const p = await listarPagina(
      con({ nodes: [{ id: "a", unavailable: true }], next_after: null }),
      "kb1",
      undefined,
    );
    expect(p.nodes).toEqual([{ id: "a", title: undefined, unavailable: true }]);
  });

  it("el título: sin espacios en los extremos; vacío o que no es texto, el identificador", () => {
    expect(tituloDe({ id: "a", title: "  Uno  " })).toBe("Uno");
    expect(tituloDe({ id: "a", title: "   " })).toBe("a");
    expect(tituloDe({ id: "a", title: 3 })).toBe("a");
  });
});
