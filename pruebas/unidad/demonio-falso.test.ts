// SPDX-License-Identifier: GPL-3.0-or-later
// El demonio de mentira es el modelo de MAE de las pruebas unitarias: si acepta lo que MAE rechaza,
// un fallo del cliente pasaría todas las pruebas y solo se vería contra el demonio de verdad. Aquí
// se comprueba que kb/query.list rechaza lo mismo que MAE 0.14.141 (#871; contra el de verdad, en
// pruebas/entorno/demonio.test.ts).
import { describe, expect, it } from "vitest";
import { DemonioFalso } from "../comun/demonio-falso";

const HA = "SHA256:huella-de-a";

async function pedir(
  d: DemonioFalso,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const c = await d.conectar(HA);
  return new Promise((ok) => {
    c.alRecibir((m) => {
      if (m["id"] === 1) ok(m);
    });
    c.enviar({ jsonrpc: "2.0", id: 1, method: "kb/query.list", params });
  });
}

describe("el demonio de mentira, como MAE con los parámetros de kb/query.list", () => {
  it("un parámetro mal formado es -32602 con data.kind invalid_params y el parámetro", async () => {
    const d = new DemonioFalso("kb1", { n1: "uno", n2: "dos" }, HA);
    const casos: [Record<string, unknown>, string][] = [
      [{}, "kb_id"],
      [{ kb_id: 7 }, "kb_id"],
      [{ kb_id: "kb1", after: 5 }, "after"],
      [{ kb_id: "kb1", after: { id: "n1" } }, "after"],
      [{ kb_id: "kb1", limit: "10" }, "limit"],
      [{ kb_id: "kb1", limit: 0 }, "limit"],
      [{ kb_id: "kb1", limit: -1 }, "limit"],
      [{ kb_id: "kb1", limit: 1.5 }, "limit"],
    ];
    for (const [params, param] of casos) {
      const r = await pedir(d, params);
      expect(r["error"], JSON.stringify(params)).toMatchObject({
        code: -32602,
        data: { kind: "invalid_params", param },
      });
    }
  });

  it("null cuenta como ausente, y un limit que pasa del máximo se recorta", async () => {
    const d = new DemonioFalso("kb1", { n1: "uno", n2: "dos" }, HA);
    for (const params of [
      { kb_id: "kb1", after: null, limit: null },
      { kb_id: "kb1", limit: 1_000_000 },
    ]) {
      const r = await pedir(d, params);
      expect(r["error"], JSON.stringify(params)).toBeUndefined();
      expect((r["result"] as { nodes: unknown[] }).nodes).toHaveLength(2);
    }
  });
});
