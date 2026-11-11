// SPDX-License-Identifier: GPL-3.0-or-later
// La siembra de MAE (DAEMON_ADMIN §7b) contra el demonio de verdad, con los vectores de
// org-literal-v1 compartidos con MAE (pruebas/datos/org-literal-v1.json). Solo con
// MAE_WEB_SIEMBRA_ORG=1 (npm run test:siembra): scripts/entorno.sh pruebas siembra, aplica y deja en
// MAE_WEB_SIEMBRA_DIR lo que dijo cada paso; aquí, el plan y que aplicar otra vez no escribe nada. La
// vuelta (exportar y comparar con N(F), byte a byte) la hace entorno.sh después, con el demonio
// parado. Leer la KB con kb/query.get y list, como el lector, espera a que MAE deje dar de alta
// miembros en una KB sembrada (en 0.14.145 es solo de la identidad del demonio): entonces, aquí.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { rutaDeVector } from "../../desarrollo/repo-org-literal.ts";

const dir = process.env["MAE_WEB_SIEMBRA_DIR"];

interface Vector {
  canonico: boolean;
}
const vectores = (
  JSON.parse(readFileSync(new URL("../datos/org-literal-v1.json", import.meta.url), "utf-8")) as {
    vectores: Vector[];
  }
).vectores;

describe.skipIf(!dir)("la siembra de MAE con los vectores de org-literal-v1", () => {
  const leer = (f: string) => readFileSync(join(dir ?? "", f), "utf-8");

  it("el plan en seco: sin rechazos, un nodo por vector, y no canónicos los que lo son", () => {
    const plan = JSON.parse(leer("plan.json")) as {
      ok: boolean;
      refusals: unknown[];
      counts: { nodes: number; non_canonical: number };
      non_canonical: { path: string }[];
    };
    expect(plan.ok).toBe(true);
    expect(plan.refusals).toEqual([]);
    expect(plan.counts.nodes).toBe(vectores.length);
    expect(plan.non_canonical.map((x) => x.path).sort()).toEqual(
      vectores.flatMap((v, i) => (v.canonico ? [] : [rutaDeVector(i)])).sort(),
    );
  });

  it("aplicar otra vez el mismo plan no escribe nada", () => {
    expect(leer("aplicar-otra-vez.txt")).toMatch(/already applied/);
  });
});
