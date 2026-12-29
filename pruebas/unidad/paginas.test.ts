// SPDX-License-Identifier: GPL-3.0-or-later
// El recorrido de páginas (src/comun/paginas.ts): el cursor es opaco.
import { describe, expect, it } from "vitest";
import { walkPages, type Page } from "../../src/comun/paginas.ts";

const serve = (...cursors: (string | null)[]) => {
  const asked: (string | undefined)[] = [];
  const fetchPage = (after: string | undefined): Promise<Page<number>> => {
    asked.push(after);
    const next = cursors[asked.length - 1];
    if (next === undefined) return Promise.reject(new Error("una página de más"));
    return Promise.resolve({ nodes: [asked.length], next_after: next });
  };
  return { asked, fetchPage };
};
const stuck = (c: string) => new Error(`stuck at ${c}`);

describe("walkPages", () => {
  it("devuelve cada cursor tal cual, en cualquier orden, y para sin cursor siguiente", async () => {
    const d = serve("b", "a", "", null);
    await expect(walkPages(d.fetchPage, stuck)).resolves.toEqual({
      nodes: [1, 2, 3, 4],
      complete: true,
    });
    expect(d.asked).toEqual([undefined, "b", "a", ""]);
  });

  it.each([
    ["seguido", ["a", "a"]],
    ["en ciclo", ["a", "b", "a"]],
  ])("un cursor repetido (%s) es un error", async (_, cursors) => {
    await expect(walkPages(serve(...cursors).fetchPage, stuck)).rejects.toThrow("stuck at a");
  });

  it("con el tope de páginas, no entera", async () => {
    const d = serve("a", "b", "c");
    await expect(walkPages(d.fetchPage, stuck, 2)).resolves.toEqual({
      nodes: [1, 2],
      complete: false,
    });
    expect(d.asked).toHaveLength(2);
  });
});
