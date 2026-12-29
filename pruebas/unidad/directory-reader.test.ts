// SPDX-License-Identifier: GPL-3.0-or-later
// Quien lee una KB por un grupo del directorio (directory-reader.ts), con lo que da MAE
// (pruebas/datos/directory-readers/): la lista de KB lo dice, /ws le dice que no tiene clave, y la app
// no le pide que la vincule; lee la versión publicada, o la copia de trabajo si la KB es de solo lectura.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  showsKeyNotice,
  viaDirectory,
  readsPublishedOnly,
  type ReadAccess,
} from "../../src/editor/directory-reader.ts";
import { leerMisKbs } from "../../src/editor/sesion.ts";
import { leerPaginaTrabajo } from "../../src/editor/solo-lectura.ts";
import { SesionRechazada } from "../../src/editor/conexion.ts";
import { NEGATIVAS_TERMINALES, ticketsDelServidor } from "../../src/editor/transporte-c.ts";

const DIR = join(import.meta.dirname, "..", "datos", "directory-readers");
const leer = (f: string) => readFileSync(join(DIR, f));
const json = (f: string) => JSON.parse(leer(f).toString("utf8")) as Record<string, unknown>;
const resultado = (r: unknown) => (r as { result: unknown }).result;

describe("quien lee por el directorio, con lo que da MAE", () => {
  it("los ficheros son los de PROCEDENCIA, byte a byte", () => {
    const p = readFileSync(join(DIR, "PROCEDENCIA"), "utf8");
    for (const f of ["lapsed.json", "my_kbs.json", "ws_ticket_refused.json"]) {
      const h = createHash("sha256").update(leer(f)).digest("hex");
      expect(p, f).toContain(`${h}  ${f}`);
    }
  });

  it("kb/query.my_kbs: la del directorio lleva via; la suya, no", () => {
    const kbs = leerMisKbs(resultado(json("my_kbs.json")["response"]));
    expect(kbs).toEqual([
      { kb_id: "kb-mine", title: "kb-mine", role: "editor", encryption: "none" },
      { kb_id: "kb-open", title: "kb-open", role: "viewer", encryption: "none", via: "directory" },
    ]);
    expect(viaDirectory(kbs, "kb-open")).toBe(true);
    expect(viaDirectory(kbs, "kb-mine")).toBe(false);
    expect(viaDirectory(kbs, "otra")).toBe(false);
    expect(viaDirectory(undefined, "kb-open")).toBe(false);
  });

  it("via: solo «directory» se toma; otro valor, como si no estuviera", () => {
    const k = { kb_id: "a", title: null, role: "viewer", encryption: "none" };
    for (const via of ["Directory", "group", 1, null, ""]) {
      const [l] = leerMisKbs({ kbs: [{ ...k, via }] });
      expect(l, String(via)).toEqual(k);
      expect(viaDirectory([{ ...k, via: String(via) }], "a")).toBe(false);
    }
  });

  it("al caducar: my_kbs ya no la lista, y kb/query.get es not_member (no se lee)", () => {
    const l = json("lapsed.json");
    expect(viaDirectory(leerMisKbs(resultado(l["my_kbs_before"])), "kb-open")).toBe(true);
    expect(leerMisKbs(resultado(l["my_kbs_after"]))).toEqual([]);
    expect(() => leerPaginaTrabajo(l["get_after"], "n1")).toThrow(/not_member/);
  });

  it("/ws/ticket: identity_not_bound es la negativa terminal «sin clave» (la que lee la app)", async () => {
    const f = json("ws_ticket_refused.json");
    const t = ticketsDelServidor("https://editor.example", () =>
      Promise.resolve({
        status: f["status"] as number,
        text: () => Promise.resolve(JSON.stringify(f["body"])),
      }),
    );
    const e = await t.ticket().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(SesionRechazada);
    const sinVincular = NEGATIVAS_TERMINALES["identity_not_bound"];
    expect(sinVincular).toBeDefined();
    expect((e as Error).message.startsWith(sinVincular ?? "?")).toBe(true);
  });
});

describe("qué se lee y qué aviso se pone", () => {
  const L = (o: Partial<ReadAccess>): ReadAccess => ({
    publishedOnlyByMae: false,
    noKey: false,
    viaDirectory: false,
    readOnly: false,
    ...o,
  });

  it("por el directorio, sin clave, en una KB que no es de solo lectura: la publicada, sin el aviso de la clave", () => {
    const l = L({ noKey: true, viaDirectory: true });
    expect(readsPublishedOnly(l)).toBe(true);
    expect(showsKeyNotice(l)).toBe(false);
  });

  it("por el directorio, en una KB de solo lectura: la copia de trabajo, sin avisos", () => {
    const l = L({ noKey: true, viaDirectory: true, readOnly: true });
    expect(readsPublishedOnly(l)).toBe(false);
    expect(showsKeyNotice(l)).toBe(false);
  });

  it("sin clave y sin el directorio: el aviso de la clave, como siempre", () => {
    const l = L({ noKey: true });
    expect(showsKeyNotice(l)).toBe(true);
    expect(readsPublishedOnly(l)).toBe(false);
    expect(showsKeyNotice(L({ noKey: true, readOnly: true }))).toBe(false);
  });

  it("lo que dice MAE (published_view_only) manda; el directorio con clave no cambia nada", () => {
    expect(readsPublishedOnly(L({ publishedOnlyByMae: true }))).toBe(true);
    expect(readsPublishedOnly(L({ publishedOnlyByMae: true, readOnly: true }))).toBe(true);
    expect(readsPublishedOnly(L({ viaDirectory: true }))).toBe(false);
    expect(showsKeyNotice(L({ viaDirectory: true }))).toBe(false);
    expect(showsKeyNotice(L({}))).toBe(false);
  });
});
