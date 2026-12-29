// SPDX-License-Identifier: GPL-3.0-or-later
// El demonio de mentira es el modelo de MAE de las pruebas unitarias: si acepta lo que MAE rechaza,
// un fallo del cliente pasaría todas las pruebas y solo se vería contra el demonio de verdad. Aquí
// se comprueba que kb/query.list rechaza lo mismo que MAE 0.14.141 (#871; contra el de verdad, en
// pruebas/entorno/demonio.test.ts).
import { readFileSync } from "node:fs";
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

/** Una petición de `huella` y su respuesta (sin kb/join: la lista no lo pide). */
async function peticion(
  d: DemonioFalso,
  huella: string,
  method: string,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const c = await d.conectar(huella);
  return new Promise((ok) => {
    c.alRecibir((m) => {
      if (m["id"] === 7) ok(m);
    });
    c.enviar({ jsonrpc: "2.0", id: 7, method, params });
  });
}

/** Las claves del resultado de cada paso de page_lifecycle.json (MAE), por método. */
function clavesDelContrato(): Map<string, string[]> {
  const f = JSON.parse(
    readFileSync(new URL("../datos/paginas/page_lifecycle.json", import.meta.url), "utf8"),
  ) as { steps: { request: { method: string }; response: { result?: object } }[] };
  return new Map(
    f.steps.map((p) => [p.request.method, Object.keys(p.response.result ?? {}).sort()]),
  );
}

describe("el demonio de mentira, como MAE con la papelera (ADR-125, desde 0.14.288)", () => {
  const HB = "SHA256:huella-de-b";
  const HC = "SHA256:huella-de-c";
  function conEditoras(): DemonioFalso {
    const d = new DemonioFalso("kb1", { n1: "uno", n2: "dos" }, HA);
    d.ponerMiembro(HB, "editor");
    d.ponerMiembro(HC, "editor");
    return d;
  }

  it("borrar y dar de alta contestan con las claves del contrato de MAE (page_lifecycle.json)", async () => {
    const contrato = clavesDelContrato();
    const d = conEditoras();
    const borrar = await peticion(d, HB, "kb/collection_node_remove", {
      kb_id: "kb1",
      node_id: "n1",
    });
    const alta = await peticion(d, HB, "kb/collection_node_add", {
      kb_id: "kb1",
      node_id: "n9",
      title: "nueve",
    });
    expect(Object.keys(borrar["result"] as object).sort()).toEqual(
      contrato.get("kb/collection_node_remove"),
    );
    expect(Object.keys(alta["result"] as object).sort()).toEqual(
      contrato.get("kb/collection_node_add"),
    );
    expect(alta["result"]).toMatchObject({ added: true, restored: false });
  });

  it("borrar lleva a la papelera, con undo_until del reloj del demonio; quien borró lo deshace en su ventana", async () => {
    const d = conEditoras();
    d.ahoraS = () => 1_765_100_000;
    const borrar = await peticion(d, HB, "kb/collection_node_remove", {
      kb_id: "kb1",
      node_id: "n1",
    });
    expect(borrar["result"]).toMatchObject({ binned: true, undo_until: 1_765_100_600 });
    d.ahoraS = () => 1_765_100_600;
    const alta = await peticion(d, HB, "kb/collection_node_add", {
      kb_id: "kb1",
      node_id: "n1",
      title: "uno",
    });
    expect(alta["result"]).toMatchObject({ added: true, restored: true });
    expect(d.papelera.has("n1")).toBe(false);
  });

  it("otra editora, o quien borró pasada su ventana: in_bin, con deleted_at y undo_until; y no vuelve a la lista", async () => {
    const d = conEditoras();
    d.ahoraS = () => 1_765_100_000;
    await peticion(d, HB, "kb/collection_node_remove", { kb_id: "kb1", node_id: "n1" });
    const otra = await peticion(d, HC, "kb/collection_node_add", {
      kb_id: "kb1",
      node_id: "n1",
      title: "uno",
    });
    expect(otra["error"]).toMatchObject({
      data: { kind: "in_bin", deleted_at: 1_765_100_000, undo_until: 1_765_100_600 },
    });
    d.ahoraS = () => 1_765_100_601;
    const tarde = await peticion(d, HB, "kb/collection_node_add", {
      kb_id: "kb1",
      node_id: "n1",
      title: "uno",
    });
    expect(tarde["error"]).toMatchObject({ data: { kind: "in_bin" } });
    expect(d.papelera.has("n1")).toBe(true);
    const lista = d.coleccion.getMap("collection").toJSON() as { nodes: Record<string, string> };
    expect(Object.keys(lista.nodes)).toEqual(["n2"]);
  });

  it("un cambio de un nodo en la papelera: in_bin, y no se aplica", async () => {
    const d = conEditoras();
    d.ahoraS = () => 1_765_100_000;
    await peticion(d, HB, "kb/collection_node_remove", { kb_id: "kb1", node_id: "n1" });
    const antes = d.updates.length;
    const r = await peticion(d, HB, "kb/node_update", {
      kb_id: "kb1",
      node_id: "n1",
      update: "AAA=",
    });
    expect(r["error"]).toMatchObject({ data: { kind: "in_bin", deleted_at: 1_765_100_000 } });
    expect(d.updates.length).toBe(antes);
  });

  it("kb/query.titles: las claves del ejemplo de MAE (titles_deleted.json); la borrada con su título, y al restaurarla vuelve a pairs", async () => {
    const ejemplo = JSON.parse(
      readFileSync(new URL("../datos/paginas/titles_deleted.json", import.meta.url), "utf8"),
    ) as { cases: { response: { result: object } }[] };
    const claves = Object.keys(ejemplo.cases[0]?.response.result ?? {}).sort();
    const d = conEditoras();
    // El título que vale es el del documento (el de la lista), no la pista de la colección.
    d.renombrar("n1", "Procedimiento de copia");
    d.tituloEnLaColeccion("n1", "pista vieja");
    await peticion(d, HB, "kb/collection_node_remove", { kb_id: "kb1", node_id: "n1" });
    const t = await peticion(d, HC, "kb/query.titles", { kb_id: "kb1" });
    expect(Object.keys(t["result"] as object).sort()).toEqual(claves);
    expect(t["result"]).toMatchObject({
      pairs: [["n2", "n2"]],
      deleted: [["n1", "Procedimiento de copia"]],
    });
    await peticion(d, HB, "kb/collection_node_add", { kb_id: "kb1", node_id: "n1", title: "uno" });
    const despues = await peticion(d, HC, "kb/query.titles", { kb_id: "kb1" });
    expect(despues["result"]).toMatchObject({
      pairs: [
        ["n1", "Procedimiento de copia"],
        ["n2", "n2"],
      ],
      deleted: [],
    });
  });

  it("kb/query.titles: con prefix, solo las que empiezan por él; quien lee la vista publicada no recibe deleted", async () => {
    const d = conEditoras();
    await peticion(d, HB, "kb/collection_node_remove", { kb_id: "kb1", node_id: "n1" });
    const conPrefijo = await peticion(d, HC, "kb/query.titles", { kb_id: "kb1", prefix: "n2" });
    expect(conPrefijo["result"]).toMatchObject({ pairs: [["n2", "n2"]], deleted: [] });
    const HL = "SHA256:huella-de-lectora";
    d.ponerMiembro(HL, "reader");
    d.publishedViewOnly.add(HL);
    const publicada = await peticion(d, HL, "kb/query.titles", { kb_id: "kb1" });
    expect(publicada["result"]).not.toHaveProperty("deleted");
  });
});
