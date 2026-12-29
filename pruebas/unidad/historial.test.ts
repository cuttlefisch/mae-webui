// SPDX-License-Identifier: GPL-3.0-or-later
// El historial de una página (src/editor/historial.ts): leer kb/history.list y decir cada versión.
// Las formas, las que describió MAE (ADR-116 P1–P3, 2026-11-28); se fijarán con sus ejemplos
// (docs/verification/fixtures/kb-history/) cuando lleguen.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  FormaInvalida,
  LecturaDeHistorial,
  leerDiferencias,
  leerListaHistorial,
  leerVersion,
  releerTras,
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
    expect(textoDeTipo(v("edit"), "es")).toBe("Edición");
    expect(textoDeTipo(v("named", { nombre: "v1" }), "es")).toBe("«v1»");
    expect(textoDeTipo(v("rollback", { restauradaDe: 4 }), "es")).toBe(
      "Restaurada desde la versión 4",
    );
    expect(textoDeTipo(v("merge-from-the-future"), "es")).toBe("merge-from-the-future");
    // En inglés (el idioma por omisión de la interfaz)
    expect(textoDeTipo(v("edit"))).toBe("Edit");
    expect(textoDeTipo(v("rollback", { restauradaDe: 4 }))).toBe("Restored from version 4");
    expect(textoDeTipo(v("merge-from-the-future"))).toBe("merge-from-the-future");
  });
  it("quién: «tú», la huella corta de otra persona, un relevo por lo que es", () => {
    expect(textoDeQuien(v("edit"), YO, "es")).toBe("tú");
    expect(textoDeQuien(v("edit"), YO)).toBe("you");
    expect(
      textoDeQuien(
        v("edit", {
          editores: [
            { kind: "principal", principal: OTRA },
            { kind: "signed-relay", principal: "x" },
          ],
        }),
        YO,
        "es",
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
    expect(textoDeQuien(todo.versiones[0] as Version, "SHA256:carol", "es")).toBe("tú");
  });
  it("get: el texto de la versión y su comprobación", () => {
    const r = caso("get, with content and verification").answer.result;
    expect(leerVersion(r)).toEqual({
      seq: 1,
      titulo: "A",
      cuerpo: "",
      etiquetas: [],
      propiedades: [],
      verificada: true,
    });
    const otra = structuredClone(r) as {
      content: Record<string, unknown>;
      verification: unknown;
    };
    Object.assign(otra.content, { todo_state: "TODO", properties: { KIND: "x" }, tags: ["a"] });
    otra.verification = { ok: false };
    expect(leerVersion(otra)).toMatchObject({
      estado: "TODO",
      propiedades: [["KIND", "x"]],
      etiquetas: ["a"],
      verificada: false,
    });
    expect(() => leerVersion({ ...otra, content: null })).toThrow(FormaInvalida);
    expect(() => leerVersion({ ...otra, verification: {} })).toThrow(FormaInvalida);
  });
  it("diff: cada campo con su texto unificado; otra forma de cambio, en JSON", () => {
    const [c] = leerDiferencias(caso("diff, version 1 to 2").answer.result);
    expect(c?.campo).toBe("title");
    expect(c?.texto).toContain("-A\n");
    expect(c?.texto).toContain("+B\n");
    expect(leerDiferencias({ changes: [{ field: "tags", change: { added: ["x"] } }] })).toEqual([
      { campo: "tags", texto: '{"added":["x"]}' },
    ]);
    expect(() => leerDiferencias({ changes: "x" })).toThrow(FormaInvalida);
  });
  it("las negativas traen su kind (not_member, invalid_params, e2e_unsupported)", () => {
    const kinds = datos.cases
      .filter((c) => c.answer.error !== undefined)
      .map((c) => c.answer.error?.kind)
      .sort();
    expect(kinds).toEqual(["e2e_unsupported", "invalid_params", "invalid_params", "not_member"]);
  });
});

describe("leer otra vez tras una restauración negada", () => {
  const pagina = (seq: number) => ({
    versiones: [{ seq, kind: "edit", creada: "", editores: [], podada: false }],
    siguiente: null,
  });
  it("solo tras stale_version", () => {
    expect(releerTras("stale_version")).toBe(true);
    expect(releerTras("signature_required")).toBe(false);
    expect(releerTras(undefined)).toBe(false);
  });
  it("desde el principio: sin última hasta que llega la nueva, y una respuesta de antes no cuenta", () => {
    const l = new LecturaDeHistorial();
    l.desdeElPrincipio();
    const antigua = l.generacion;
    expect(l.llega(antigua, null, pagina(3))).toBe(true);
    // Una página más vieja no cambia la última.
    expect(l.llega(antigua, 3, pagina(2))).toBe(true);
    expect(l.latest).toBe(3);
    l.desdeElPrincipio();
    expect(l.latest).toBeNull();
    expect(l.llega(antigua, null, pagina(3))).toBe(false);
    expect(l.latest).toBeNull();
    expect(l.llega(l.generacion, null, pagina(4))).toBe(true);
    expect(l.latest).toBe(4);
  });
});
