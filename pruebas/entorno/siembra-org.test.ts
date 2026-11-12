// SPDX-License-Identifier: GPL-3.0-or-later
// La siembra de MAE (DAEMON_ADMIN §7b) contra el demonio de verdad, con los vectores de
// org-literal-v1 compartidos con MAE (pruebas/datos/org-literal-v1.json). Solo con
// MAE_WEB_SIEMBRA_ORG=1 (npm run test:siembra): scripts/entorno.sh pruebas siembra, aplica y deja en
// MAE_WEB_SIEMBRA_DIR lo que dijo cada paso; aquí, el plan y que aplicar otra vez no escribe nada. La
// vuelta (exportar y comparar con N(F), byte a byte) la hace entorno.sh después, con el demonio
// parado. Y el lector, que entorno.sh da de alta como viewer (kb member, MAE #887, 0.14.150), la lee
// con kb/query.list y get: cada nodo, compuesto con sus campos, es N(F) de su vector.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { abrirComo } from "../../desarrollo/entorno.ts";
import { rutaDeVector } from "../../desarrollo/repo-org-literal.ts";
import { textoOrgLiteral } from "../../src/lector/org-literal.ts";

const dir = process.env["MAE_WEB_SIEMBRA_DIR"];

interface Vector {
  canonico: boolean;
  n: string;
  campos: { properties: Record<string, string> };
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

  it("el lector, viewer, lee la KB sembrada: cada nodo, compuesto con sus campos, es N(F) de su vector; y no escribe", async () => {
    const lector = await abrirComo("lector");
    try {
      const lista = (await lector.pedir("kb/query.list", { kb_id: "org-literal", limit: 100 })) as {
        nodes: { id: string; unavailable?: boolean }[];
      };
      expect(lista.nodes).toHaveLength(vectores.length);
      const porId = new Map(vectores.map((v) => [v.campos.properties["ID"], v]));
      const vistos = new Set<string>();
      for (const { id, unavailable } of lista.nodes) {
        expect(unavailable, id).toBeUndefined();
        const g = (await lector.pedir("kb/query.get", { kb_id: "org-literal", node_id: id })) as {
          properties: Record<string, string>;
          property_order: string[];
          org_header: { has_title_line: boolean; has_filetags_line: boolean };
          title: string;
          tags: string[];
          body: string;
          body_truncated: boolean;
        };
        const v = porId.get(g.properties["ID"]);
        expect(v, `${id}: su ID no es de ningún vector`).toBeDefined();
        expect(g.body_truncated, id).toBe(false);
        const texto = textoOrgLiteral(
          {
            properties: g.properties,
            property_order: g.property_order,
            title: g.title,
            has_title_line: g.org_header.has_title_line,
            tags: g.tags,
            has_filetags_line: g.org_header.has_filetags_line,
          },
          g.body,
        );
        expect(texto, id).toBe(v?.n);
        vistos.add(g.properties["ID"] ?? "");
      }
      expect(vistos.size).toBe(vectores.length);
      // Viewer: escribir no.
      await expect(
        lector.pedir("kb/node_update", {
          kb_id: "org-literal",
          node_id: lista.nodes[0]?.id,
          update: "AAA=",
        }),
      ).rejects.toThrow(/role 'viewer' may not Edit/);
    } finally {
      lector.cerrar();
    }
  });
});
