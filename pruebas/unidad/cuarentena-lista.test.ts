// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que está en cuarentena (tag «@cuarentena»: corre aparte y no decide), solo lo de esta lista, que
// solo puede menguar: cada entrada, con su incidencia. Una prueba que entra en cuarentena entera se
// lleva con ella lo que comprobaba además de lo que falla (la de
// la clave vinculada, por ejemplo, llevaba la vinculación, el tope y la CSP con Trusted Types).
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const RAIZ = join(import.meta.dirname, "..", "..");
const NAVEGADOR = join(RAIZ, "pruebas", "navegador");

/** Lo que puede estar en cuarentena: fichero → el título de la prueba. */
// Vacía: nada en cuarentena (la causa de #73, la última que hubo, en oidc-editor.spec.ts).
const PERMITIDAS: readonly (readonly [string, string])[] = [];

function specs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? specs(join(dir, e.name))
      : e.name.endsWith(".spec.ts")
        ? [join(dir, e.name)]
        : [],
  );
}

/** Cada prueba con «@cuarentena»: su fichero y su título (el texto entre comillas antes del tag). */
function enCuarentena(): [string, string][] {
  return specs(NAVEGADOR).flatMap((f) => {
    const t = readFileSync(f, "utf8");
    const res: [string, string][] = [];
    const re = /test\(\s*"((?:[^"\\]|\\.)*)",\s*\{[^}]*tag:\s*"@cuarentena"/g;
    for (const m of t.matchAll(re)) res.push([relative(RAIZ, f), m[1] ?? ""]);
    const todas = (t.match(/"@cuarentena"/g) ?? []).length;
    // Un tag que la expresión no ve (otra forma de escribirlo) cuenta igual: no se cuela.
    for (let i = res.length; i < todas; i++) res.push([relative(RAIZ, f), "?"]);
    return res;
  });
}

describe("la cuarentena", () => {
  it("solo las pruebas de la lista, con su incidencia", () => {
    expect(enCuarentena()).toEqual(PERMITIDAS.map(([f, t]) => [f, t]));
    for (const [, t] of PERMITIDAS) expect(t).toMatch(/\(#\d+\)$/);
  });
});
