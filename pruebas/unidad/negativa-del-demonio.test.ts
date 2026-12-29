// SPDX-License-Identifier: GPL-3.0-or-later
// Tras seguir con un motivo, qué negativa deja solo «Cancelar» y cuál deja intentarlo otra vez
// (negativaDelDemonio, src/editor/revisiones.ts). Cada negativa que MAE
// da a aprobar, a revisar y a derogar (sus ejemplos, pruebas/datos/revisiones/), y las que no traen.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { esBloqueoSuave } from "../../src/editor/almacen.ts";
import {
  ErrorRevision,
  errorDe,
  negativaDelDemonio,
  TIPO_DESCONOCIDO,
} from "../../src/editor/revisiones.ts";

const DATOS = join(import.meta.dirname, "..", "datos", "revisiones");
type Obj = Record<string, unknown>;

/** Las negativas de un fichero de ejemplos de MAE: [nombre, el objeto error]. */
function negativas(fichero: string): [string, unknown][] {
  const f = JSON.parse(readFileSync(join(DATOS, fichero), "utf8")) as Obj;
  return ((f["refusals"] ?? []) as Obj[]).map((e) => [
    `${fichero}: ${String(e["name"] ?? e["case"])}`,
    (e["response"] as Obj)["error"],
  ]);
}

describe("negativaDelDemonio", () => {
  const todas = ["approve.json", "act.json", "derogate.json"].flatMap(negativas);

  it("cada negativa de MAE a aprobar, revisar y derogar es final (solo «Cancelar»); los frenos los trata antes la página", () => {
    expect(todas.length).toBeGreaterThan(10);
    for (const [nombre, error] of todas) {
      const e = errorDe("acto", error);
      expect(e.kind, nombre).not.toBe(TIPO_DESCONOCIDO);
      expect(negativaDelDemonio(e), nombre).toBe(true);
    }
    // Las que no son un freno (las que llegan hasta aquí), una por una, con su kind.
    const finales = todas
      .map(([, err]) => errorDe("acto", err).kind)
      .filter((k) => !esBloqueoSuave(k));
    expect(new Set(finales)).toEqual(
      new Set([
        "not_approver",
        "agent_forbidden",
        "act_out_of_order",
        "rendered_pdf_required",
        "rendered_pdf_mismatch",
        "mfa_required",
        "reauthentication_required",
        "second_factor_unconfigured",
        "not_reviewer",
        "performer_not_satisfied",
        "invalid_transition",
      ]),
    );
  });

  it("una persona, un acto (invalid_transition, que no traen los ejemplos de aprobar) y un kind que no se conoce: también finales", () => {
    for (const kind of ["invalid_transition", "un_kind_que_aun_no_existe"])
      expect(negativaDelDemonio(new ErrorRevision("acto", kind)), kind).toBe(true);
  });

  it("sin kind (una caída, una respuesta que no se entiende) o un 5xx del servidor: se puede intentar otra vez", () => {
    expect(negativaDelDemonio(new ErrorRevision("acto", TIPO_DESCONOCIDO))).toBe(false);
    expect(negativaDelDemonio(new ErrorRevision("acto", "not_approver", { estado: 502 }))).toBe(
      false,
    );
    expect(negativaDelDemonio(new ErrorRevision("acto", "x", { estado: 503 }))).toBe(false);
    expect(negativaDelDemonio(new Error("sin conexión"))).toBe(false);
    // Un 4xx del servidor con su kind: final, como los de MAE.
    expect(negativaDelDemonio(new ErrorRevision("acto", "csrf", { estado: 403 }))).toBe(true);
  });
});
