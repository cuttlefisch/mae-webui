// SPDX-License-Identifier: GPL-3.0-or-later
// Una KB retirada (retirada.ts), con lo que da MAE (pruebas/datos/kb-withdraw/): sus negativas,
// leídas por donde las lee la app, se reconocen como retirada; las de quien no es miembro, no.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { datosDeError } from "../../src/demonio/errores.ts";
import { ErrorMae } from "../../src/editor/proveedor.ts";
import { leerPaginaPublicada } from "../../src/editor/publicada.ts";
import { PUBLISHED_VIEW_ONLY_TEXT } from "../../src/editor/published-view.ts";
import {
  esRetirada,
  KB_WITHDRAWN,
  KB_WITHDRAWN_TEXT,
  WITHDRAWN_TEXT,
} from "../../src/editor/retirada.ts";
import { leerPaginaTrabajo } from "../../src/editor/solo-lectura.ts";
import { NEGATIVAS_TERMINALES } from "../../src/editor/transporte-c.ts";

const DIR = join(import.meta.dirname, "..", "datos", "kb-withdraw");
type Respuestas = {
  answers: {
    http_get: unknown;
    ws_join: { error: { code: number; message: string; data: unknown } };
    ws_node_fetch: { error: { code: number; message: string; data: unknown } };
  };
};
const leer = (f: string) => readFileSync(join(DIR, f));
const MIEMBRO = JSON.parse(leer("member_refused.json").toString("utf8")) as Respuestas;
const AJENO = JSON.parse(leer("stranger_unchanged.json").toString("utf8")) as Respuestas;

/** Lo que lanza un parser con la respuesta `r` (o null, si no lanza). */
function lanzado(f: () => unknown): unknown {
  try {
    f();
    return null;
  } catch (e) {
    return e;
  }
}
const errorMae = (e: { code: number; message: string; data: unknown }) =>
  new ErrorMae(e.code, e.message, datosDeError(e.data));

describe("una KB retirada, con lo que da MAE", () => {
  it("los ficheros son los de PROCEDENCIA, byte a byte", () => {
    const p = readFileSync(join(DIR, "PROCEDENCIA"), "utf8");
    for (const f of ["member_refused.json", "stranger_unchanged.json"]) {
      const h = createHash("sha256").update(leer(f)).digest("hex");
      expect(p, f).toContain(`${h}  ${f}`);
    }
  });

  it("a un miembro: kb/query.get (las dos vistas), kb/join y kb/node_fetch dicen retirada", () => {
    const publicada = lanzado(() => leerPaginaPublicada(MIEMBRO.answers.http_get, "n1"));
    const trabajo = lanzado(() => leerPaginaTrabajo(MIEMBRO.answers.http_get, "n1"));
    expect([publicada, trabajo].map(esRetirada)).toEqual([true, true]);
    expect(esRetirada(errorMae(MIEMBRO.answers.ws_join.error))).toBe(true);
    expect(esRetirada(errorMae(MIEMBRO.answers.ws_node_fetch.error))).toBe(true);
  });

  it("a quien no es miembro, lo de antes (not_member): nunca retirada", () => {
    const publicada = lanzado(() => leerPaginaPublicada(AJENO.answers.http_get, "n1"));
    const trabajo = lanzado(() => leerPaginaTrabajo(AJENO.answers.http_get, "n1"));
    expect([publicada, trabajo].map(esRetirada)).toEqual([false, false]);
    expect(esRetirada(errorMae(AJENO.answers.ws_join.error))).toBe(false);
    expect(esRetirada(errorMae(AJENO.answers.ws_node_fetch.error))).toBe(false);
  });

  it("por el kind, nunca por el texto: un mensaje que dice «withdrawn» sin el kind no lo es", () => {
    expect(
      esRetirada(new Error("KB 'x' has been withdrawn from this server by its operator")),
    ).toBe(false);
    expect(esRetirada({ kind: KB_WITHDRAWN })).toBe(true);
    for (const v of [null, undefined, "kb_withdrawn", 3, { kind: "not_member" }])
      expect(esRetirada(v)).toBe(false);
  });

  it("su texto de estado es solo suyo, y la página fija dice algo en cada idioma", () => {
    expect([PUBLISHED_VIEW_ONLY_TEXT, ...Object.values(NEGATIVAS_TERMINALES)]).not.toContain(
      KB_WITHDRAWN_TEXT,
    );
    for (const t of Object.values(WITHDRAWN_TEXT)) {
      expect(t.heading.length).toBeGreaterThan(0);
      expect(t.text.length).toBeGreaterThan(0);
    }
  });
});
