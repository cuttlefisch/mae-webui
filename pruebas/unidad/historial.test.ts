// SPDX-License-Identifier: GPL-3.0-or-later
// El historial de una página (src/editor/historial.ts): leer kb/history.list y decir cada versión.
// Las formas, las que describió MAE (ADR-116 P1–P3, 2026-11-28); se fijarán con sus ejemplos
// (docs/verification/fixtures/kb-history/) cuando lleguen.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  FormaInvalida,
  leerListaHistorial,
  textoDeQuien,
  textoDeTipo,
  type Version,
} from "../../src/editor/historial.ts";

const YO = "SHA256:" + "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const OTRA = "SHA256:" + "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

const registro = (seq: number, kind: string, extra: Record<string, unknown> = {}) => ({
  seq,
  kind,
  created_at: "2026-11-28T10:00:00Z",
  editors: [{ kind: "principal", principal: YO }],
  wal_from: 1,
  wal_to: 2,
  summary: "",
  name: null,
  restored_from: null,
  pruned: false,
  content_hash: "h",
  entry_hash: "e",
  ...extra,
});

describe("leerListaHistorial", () => {
  it("las versiones, de la más nueva a la más vieja, con lo que sobra ignorado; next para la siguiente página", () => {
    const p = leerListaHistorial({
      versions: [
        registro(3, "rollback", { restored_from: 1, algo_nuevo: true }),
        registro(2, "named", { name: "Antes de la auditoría" }),
      ],
      next: 2,
    });
    expect(p.siguiente).toBe(2);
    expect(p.versiones.map((v) => [v.seq, v.kind, v.restauradaDe, v.nombre])).toEqual([
      [3, "rollback", 1, undefined],
      [2, "named", undefined, "Antes de la auditoría"],
    ]);
    expect(leerListaHistorial({ versions: [registro(1, "seed")], next: null }).siguiente).toBe(
      null,
    );
  });
  it("lo que falta o no tiene su tipo, error (no se pinta a medias)", () => {
    expect(() => leerListaHistorial({ versions: [{ seq: 1 }], next: null })).toThrow(FormaInvalida);
    expect(() => leerListaHistorial({ versions: "x", next: null })).toThrow(FormaInvalida);
    expect(() => leerListaHistorial({ versions: [], next: "2" })).toThrow(FormaInvalida);
    expect(() => leerListaHistorial(null)).toThrow(FormaInvalida);
  });
});

describe("textoDeTipo y textoDeQuien", () => {
  const v = (kind: string, extra: Partial<Version> = {}): Version => ({
    seq: 1,
    kind,
    creada: "2026-11-28T10:00:00Z",
    editores: [{ kind: "principal", principal: YO }],
    podada: false,
    ...extra,
  });
  it("cada tipo en palabras; uno desconocido, tal cual (nunca «Edición»)", () => {
    expect(textoDeTipo(v("edit"))).toBe("Edición");
    expect(textoDeTipo(v("named", { nombre: "v1" }))).toBe("«v1»");
    expect(textoDeTipo(v("rollback", { restauradaDe: 4 }))).toBe("Restaurada desde la versión 4");
    expect(textoDeTipo(v("merge-from-the-future"))).toBe("merge-from-the-future");
  });
  it("quién: «tú», la huella corta de otra persona, un relevo por lo que es", () => {
    expect(textoDeQuien(v("edit"), YO)).toBe("tú");
    expect(
      textoDeQuien(
        v("edit", {
          editores: [
            { kind: "principal", principal: OTRA },
            { kind: "signed-relay", principal: "x" },
          ],
        }),
        YO,
      ),
    ).toBe("SHA256:BBBBBBBB…, un relevo firmado");
    expect(textoDeQuien(v("edit", { editores: [] }), YO)).toBe("—");
  });
});

describe("con las respuestas de verdad de MAE (pruebas/datos/historial/history_reads.json)", () => {
  type Caso = {
    name: string;
    method: string;
    answer: { result?: unknown; error?: { kind: string } };
  };
  const datos = JSON.parse(
    readFileSync(new URL("../datos/historial/history_reads.json", import.meta.url), "utf8"),
  ) as { cases: Caso[] };
  const caso = (n: string) => {
    const c = datos.cases.find((x) => x.name === n);
    if (c === undefined) throw new Error(`falta el caso «${n}»`);
    return c;
  };
  it("cada lista se lee: la primera página con next, la segunda y la entera sin él; sus tipos, en palabras", () => {
    const primera = leerListaHistorial(caso("list, first page (next set)").answer.result);
    expect(primera.siguiente).toBe(2);
    expect(primera.versiones.map((v) => v.seq)).toEqual([3, 2].slice(0, primera.versiones.length));
    expect(primera.versiones[0]?.nombre).toBe("Release 1");
    expect(textoDeTipo(primera.versiones[0] as Version)).toBe("«Release 1»");
    const segunda = leerListaHistorial(caso("list, second page (from next)").answer.result);
    expect(segunda.siguiente).toBeNull();
    const todo = leerListaHistorial(caso("list, everything (next null)").answer.result);
    expect(todo.siguiente).toBeNull();
    // Las seq, de la más nueva a la más vieja, sin huecos ni repetidas.
    const seqs = todo.versiones.map((v) => v.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => b - a));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(todo.versiones.every((v) => ["edit", "named"].includes(v.kind))).toBe(true);
    expect(textoDeQuien(todo.versiones[0] as Version, "SHA256:carol")).toBe("tú");
  });
  it("las negativas traen su kind (not_member, invalid_params, e2e_unsupported)", () => {
    const kinds = datos.cases
      .filter((c) => c.answer.error !== undefined)
      .map((c) => c.answer.error?.kind)
      .sort();
    expect(kinds).toEqual(["e2e_unsupported", "invalid_params", "invalid_params", "not_member"]);
  });
});
