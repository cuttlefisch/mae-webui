// SPDX-License-Identifier: GPL-3.0-or-later
// Los parámetros de la revisión que deja pasar el servidor (src/comun/parametros-revision.ts) son los que
// manda el editor (src/editor/revisiones.ts, ParametrosRevision): la comprobación de tipos lo ata (si uno
// cambia sin el otro, tsc no pasa), y estas pruebas, lo que corre.
import { describe, expect, it } from "vitest";
import type { MetodoRevision, ParametrosRevision } from "../../src/editor/revisiones.ts";
import {
  CAMPOS_POLITICA_EDITABLES,
  CLAVES_ANIDADAS,
  PARAMS_REVISION,
  paramsRevisionValen,
} from "../../src/comun/parametros-revision.ts";
import { performerOf } from "../../src/editor/politica-revision.ts";
import { METODOS_REVISION } from "../../src/servicio/bff/pasarela-revisiones.ts";

type Lista<M extends MetodoRevision> = (typeof PARAMS_REVISION)[M][number];
/** Lo que manda el editor; en set_policy, solo los campos que la app cambia (el tipo deja más). */
type DelEditor<M extends MetodoRevision> = M extends "kb/review.set_policy"
  ? "kb_id" | "reason" | (typeof CAMPOS_POLITICA_EDITABLES)[number]
  : keyof ParametrosRevision[M] & string;
type Igual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
/** true en cada método si la lista y el tipo del editor dicen lo mismo; si no, no compila. */
const atados: { [M in MetodoRevision]: Igual<Lista<M>, DelEditor<M>> } = {
  "kb/review.request": true,
  "kb/review.act": true,
  "kb/review.approve": true,
  "kb/review.reject": true,
  "kb/review.withdraw": true,
  "kb/review.enter_into_force": true,
  "kb/review.derogate": true,
  "kb/review.attach_signed_pdf": true,
  "kb/review.attach_rendered_pdf": true,
  "kb/review.annul_attachment": true,
  "kb/review.status": true,
  "kb/review.pending": true,
  "kb/review.in_force": true,
  "kb/review.events": true,
  "kb/review.policy": true,
  "kb/review.set_policy": true,
  "kb/review.set_code": true,
  "kb/review.my_pending": true,
};

type Dentro<A, B> = [A] extends [B] ? true : false;
/**
 * set_policy: el tipo del editor deja más campos que los que cambia la app (Partial<Politica>); la lista,
 * dentro del tipo, y con kb_id y reason (quitar uno del tipo, o de la lista, no compila).
 */
const setPolicyEnElTipo: Dentro<
  Lista<"kb/review.set_policy">,
  keyof ParametrosRevision["kb/review.set_policy"]
> = true;
const setPolicyConLoSuyo: Dentro<"kb_id" | "reason", Lista<"kb/review.set_policy">> = true;
/** Las claves de cada página de kb/review.request: las del tipo del editor (si cambia uno, no compila). */
const nodosAtados: Igual<
  (typeof CLAVES_ANIDADAS)["kb/review.request"]["nodes"][number],
  keyof ParametrosRevision["kb/review.request"]["nodes"][number]
> = true;

describe("los parámetros de la revisión", () => {
  it("los métodos de la lista son los que deja pasar el servidor, y los del editor", () => {
    expect(new Set(Object.keys(PARAMS_REVISION))).toEqual(METODOS_REVISION);
    expect(new Set(Object.keys(atados))).toEqual(METODOS_REVISION);
    expect([setPolicyEnElTipo, setPolicyConLoSuyo, nodosAtados]).toEqual([true, true, true]);
  });

  it("pasan los suyos (no todos tienen que ir); uno de más, o un método que no es, no", () => {
    expect(paramsRevisionValen("kb/review.policy", { kb_id: "k" })).toBe(true);
    expect(paramsRevisionValen("kb/review.pending", { kb_id: "k" })).toBe(true);
    expect(paramsRevisionValen("kb/review.policy", { kb_id: "k", node_id: "n" })).toBe(false);
    expect(
      paramsRevisionValen("kb/review.set_policy", { kb_id: "k", classification_key: "x" }),
    ).toBe(false);
    expect(paramsRevisionValen("kb/review.attach_controlled_copy", { kb_id: "k" })).toBe(false);
    expect(paramsRevisionValen("toString", {})).toBe(false);
    // Del JSON del cuerpo, «__proto__» es una clave como otra: no es de ningún método.
    expect(
      paramsRevisionValen("kb/review.policy", JSON.parse('{"kb_id":"k","__proto__":1}') as never),
    ).toBe(false);
  });

  it("dentro de nodes, reviewers y approvers, solo sus claves; los valores, los mira MAE", () => {
    const nodo = { node_id: "n", version: "v" };
    const pedir = (nodes: unknown) =>
      paramsRevisionValen("kb/review.request", { kb_id: "k", nodes });
    expect(pedir([nodo, { node_id: "m" }])).toBe(true);
    expect(pedir([nodo, { ...nodo, rev: 1 }])).toBe(false);
    expect(pedir([["n", "v"]])).toBe(false);
    expect(pedir([JSON.parse('{"node_id":"n","__proto__":1}')])).toBe(false);
    // Lo que no es una lista, o un elemento que no es un objeto: no tiene claves; lo niega MAE.
    expect(pedir("n")).toBe(true);
    expect(pedir([1, "n", null])).toBe(true);
    const politica = (campo: string, lista: unknown[]) =>
      paramsRevisionValen("kb/review.set_policy", { kb_id: "k", [campo]: lista });
    for (const campo of ["reviewers", "approvers"]) {
      expect(politica(campo, [{ group: "g" }, { member: "m" }])).toBe(true);
      expect(politica(campo, [{ group: "g", label: "Calidad" }])).toBe(false);
      expect(politica(campo, [{ group: "g", role: "owner" }])).toBe(false);
    }
    // Lo que de verdad manda el editor (performerOf) pasa.
    for (const kind of ["group", "member"] as const)
      expect(politica("reviewers", [performerOf({ kind, value: " x " })])).toBe(true);
  });
});
