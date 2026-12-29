// SPDX-License-Identifier: GPL-3.0-or-later
// borradasDeTitulos (src/demonio/titulos-kb.ts): la lista `deleted` de kb/query.titles (MAE 0.14.291,
// ADR-125 D6), contra el ejemplo de MAE copiado byte a byte (pruebas/datos/paginas/titles_deleted.json).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { borradasDeTitulos, pedidorDeBorradas } from "../../src/demonio/titulos-kb";

const bytes = readFileSync(new URL("../datos/paginas/titles_deleted.json", import.meta.url));
const ejemplo = JSON.parse(bytes.toString("utf8")) as {
  cases: { response: { result: Record<string, unknown> } }[];
};

describe("las páginas en la papelera, de kb/query.titles", () => {
  it("el ejemplo de MAE es el copiado (su huella, la de PROCEDENCIA)", () => {
    const procedencia = readFileSync(
      new URL("../datos/paginas/PROCEDENCIA", import.meta.url),
      "utf8",
    );
    const huella = createHash("sha256").update(bytes).digest("hex");
    expect(procedencia).toContain(`sha256: ${huella}`);
  });

  it("el ejemplo de MAE: su página borrada con el título que tenía, y ninguna de las vivas", () => {
    const r = ejemplo.cases[0]?.response.result;
    expect(borradasDeTitulos(r)).toEqual({
      "5f0c2a9e-8d1b-4c3e-9a7f-2b6d4e8c1a03": "Backup procedure",
    });
  });

  it("sin deleted (la vista publicada, o un demonio anterior a 0.14.291): ninguna", () => {
    expect(borradasDeTitulos({ kb_id: "k", pairs: [["a", "A"]] })).toEqual({});
  });

  it("un título con espacios alrededor sale sin ellos; uno vacío (una KB E2E) se queda vacío", () => {
    expect(
      borradasDeTitulos({
        deleted: [
          ["a", "  A  "],
          ["b", ""],
        ],
      }),
    ).toEqual({ a: "A", b: "" });
  });

  it("un identificador «__proto__» es una página más, no el prototipo", () => {
    const b = borradasDeTitulos({ deleted: [["__proto__", "P"]] });
    expect(Object.getPrototypeOf(b)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(b, "__proto__")).toBe(true);
    expect(Object.keys(b)).toEqual(["__proto__"]);
  });

  it.each([
    ["no es un objeto", null],
    ["es una lista", []],
    ["deleted no es una lista", { deleted: { a: "A" } }],
    ["deleted es null", { deleted: null }],
    ["una entrada no es una lista", { deleted: ["a"] }],
    ["una entrada de tres", { deleted: [["a", "A", "x"]] }],
    ["una entrada de uno", { deleted: [["a"]] }],
    ["un identificador que no es texto", { deleted: [[7, "A"]] }],
    ["un identificador vacío", { deleted: [["", "A"]] }],
    ["un título que no es texto", { deleted: [["a", null]] }],
  ])("mal formada (%s): un error, no una lista a medias", (_que, r) => {
    expect(() => borradasDeTitulos(r)).toThrow(/kb\/query\.titles/);
  });
});

describe("pedir las páginas en la papelera con cada índice", () => {
  /** Un leer cuyas respuestas se dan a mano, en el orden que se quiera. */
  function lecturas() {
    const pendientes: { metodo: string; ok: (r: unknown) => void; mal: (e: Error) => void }[] = [];
    const leer = (metodo: string) =>
      new Promise<unknown>((ok, mal) => {
        pendientes.push({ metodo, ok, mal });
      });
    return { pendientes, leer };
  }
  const con = (id: string, titulo: string) => ({ deleted: [[id, titulo]] });

  it("pide kb/query.titles y aplica lo que llega", async () => {
    const { pendientes, leer } = lecturas();
    const aplicadas: unknown[] = [];
    const pedir = pedidorDeBorradas(leer, (b) => aplicadas.push(b));
    const p = pedir();
    expect(pendientes.map((x) => x.metodo)).toEqual(["kb/query.titles"]);
    pendientes[0]?.ok(con("a", "A"));
    await p;
    expect(aplicadas).toEqual([{ a: "A" }]);
  });

  it("una respuesta vieja que llega después de la nueva no la pisa", async () => {
    const { pendientes, leer } = lecturas();
    const aplicadas: unknown[] = [];
    const pedir = pedidorDeBorradas(leer, (b) => aplicadas.push(b));
    const vieja = pedir();
    const nueva = pedir();
    pendientes[1]?.ok(con("b", "restaurada no; b borrada"));
    await nueva;
    pendientes[0]?.ok(con("a", "vieja"));
    await vieja;
    expect(aplicadas).toEqual([{ b: "restaurada no; b borrada" }]);
  });

  it("una que falla o llega mal formada no cambia nada; desmontada la vista, tampoco se aplica", async () => {
    const { pendientes, leer } = lecturas();
    const aplicadas: unknown[] = [];
    let viva = true;
    const pedir = pedidorDeBorradas(
      leer,
      (b) => aplicadas.push(b),
      () => viva,
    );
    const falla = pedir();
    pendientes[0]?.mal(new Error("sin conexión"));
    await falla;
    const mala = pedir();
    pendientes[1]?.ok({ deleted: [["a"]] });
    await mala;
    viva = false;
    const tarde = pedir();
    pendientes[2]?.ok(con("a", "A"));
    await tarde;
    expect(aplicadas).toEqual([]);
  });
});
