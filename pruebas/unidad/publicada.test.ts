// SPDX-License-Identifier: GPL-3.0-or-later
// La vista publicada (src/editor/publicada.ts), contra los ejemplos de MAE (query_published.json) y
// lo que la pasarela deja pasar: nunca la vista de trabajo; un cuerpo cortado no se da; una respuesta
// de otro nodo u otra revisión, tampoco; la lista entera, página a página, sin bucles.
import { describe, expect, it } from "vitest";
import {
  CuerpoCortado,
  MAX_PAGINAS_LISTA,
  leerListaPublicada,
  leerPaginaPublicada,
  llamarListaPublicada,
  llamarPaginaPublicada,
  ordenPublicado,
  type FilaPublicada,
} from "../../src/editor/publicada.ts";
import { ErrorRevision, FormaInvalida, type Pedir } from "../../src/editor/revisiones.ts";
import { consultaPermitida } from "../../src/servicio/bff/pasarela.ts";
import { ficherosRevision } from "../comun/datos-revisiones.ts";

type Obj = Record<string, unknown>;
const F = ficherosRevision().get("query_published.json") as Obj;
const ejemplo = (nombre: string): Obj => {
  for (const k of ["examples", "refusals"])
    for (const e of (F[k] ?? []) as Obj[])
      if (e["name"] === nombre || e["case"] === nombre) return e;
  throw new Error(`falta ${nombre}`);
};
const GET = ejemplo("get, published");
const LISTA = ejemplo("list, published, first page");
const NODO = "1d0c4a2e-6b7f-4e18-9a3c-2f5d6e7a8b91";
const GET_REVISION = (): Obj => ((GET["response"] as Obj)["result"] as Obj)["revision"] as Obj;
const KB = "0b8c5d0e-3f4a-4c61-9d2e-5a7b8c9d0e1f";
const con = (respuesta: Obj, cambios: Obj): Obj => ({
  ...respuesta,
  result: { ...(respuesta["result"] as Obj), ...cambios },
});

/** Un demonio de mentira: guarda lo pedido y contesta lo que diga `contestar`. */
function falso(contestar: (cuerpo: Obj) => unknown): { pedir: Pedir; pedidos: Obj[] } {
  const pedidos: Obj[] = [];
  const pedir: Pedir = (_u, i) => {
    const cuerpo = JSON.parse(i.body as string) as Obj;
    pedidos.push(cuerpo);
    return Promise.resolve(
      new Response(JSON.stringify(contestar(cuerpo)), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
  };
  return { pedir, pedidos };
}

describe("una página de la vista publicada", () => {
  it("la del ejemplo: su texto tal cual, su título y su revisión en vigor", () => {
    expect(leerPaginaPublicada(GET["response"], NODO)).toEqual({
      node_id: NODO,
      anchor: null,
      title: "Purchasing procedure",
      body: "The approved text of the procedure.",
      tags: [],
      revision: {
        revision_id: "rv-01a7c2-1",
        doc_code: "PRO-001",
        rev: 1,
        state: "in_force",
        approved_at: "2000-01-06T09:00:00.000Z",
        in_force_at: "2000-01-01T00:00:00.000Z",
      },
      // Los adjuntos de esa versión, tal cual (los lee adjuntosDe: src/mae-org/adjuntos.ts).
      attachments: [],
      // Los destinos de los enlaces, los del ejemplo tal cual (desde MAE 0.14.306; antes, ninguno).
      targets: ((GET["response"] as Obj)["result"] as Obj)["targets"],
      properties: {},
    });
  });

  it("los destinos de los enlaces (targets), tal cual: los lee cross-kb-links.ts", () => {
    const targets = [{ id: "b1", kb_id: "docs-b", readable: true, title: "Otra" }];
    expect(leerPaginaPublicada(con(GET["response"] as Obj, { targets }), NODO).targets).toEqual(
      targets,
    );
  });

  it("sus propiedades: las de valor texto, como en la lista; sin ellas, vacías", () => {
    expect(leerPaginaPublicada(GET["response"], NODO).properties).toEqual({});
    const p = leerPaginaPublicada(
      con(GET["response"] as Obj, {
        properties: { VIGENCIA: "en-vigor", NUMERO: 3, LISTA: ["a"], NADA: null },
      }),
      NODO,
    );
    expect(p.properties).toEqual({ VIGENCIA: "en-vigor" });
  });

  it("cortada no se da: CuerpoCortado; sin decir si lo está, FormaInvalida", () => {
    expect(() =>
      leerPaginaPublicada(con(GET["response"] as Obj, { body_truncated: true }), NODO),
    ).toThrow(CuerpoCortado);
    for (const v of [undefined, null, "false", 0])
      expect(() =>
        leerPaginaPublicada(con(GET["response"] as Obj, { body_truncated: v }), NODO),
      ).toThrow(FormaInvalida);
  });

  it("el id de un apartado: la página que lo tiene, con ese id como ancla", () => {
    // MAE (review/published.rs, #1148): sin página de ese id, la que tiene el apartado, y
    // `anchor` = el id pedido; solo entonces.
    const APARTADO = "paso:1";
    const p = leerPaginaPublicada(con(GET["response"] as Obj, { anchor: APARTADO }), APARTADO);
    expect([p.node_id, p.anchor]).toEqual([NODO, APARTADO]);
    // Un ancla que no es la pedida, o con la página pedida, o de otro tipo: FormaInvalida.
    for (const anchor of ["otro", NODO, 1, ""])
      expect(() => leerPaginaPublicada(con(GET["response"] as Obj, { anchor }), APARTADO)).toThrow(
        FormaInvalida,
      );
    expect(() => leerPaginaPublicada(con(GET["response"] as Obj, { anchor: NODO }), NODO)).toThrow(
      FormaInvalida,
    );
    // Una revisión por su id es de una página, no de un apartado.
    expect(() =>
      leerPaginaPublicada(
        con(GET["response"] as Obj, { anchor: APARTADO }),
        APARTADO,
        "rv-01a7c2-1",
      ),
    ).toThrow(FormaInvalida);
  });

  it("de otro nodo, o de otra revisión que la pedida: FormaInvalida", () => {
    expect(() => leerPaginaPublicada(GET["response"], "otro")).toThrow(FormaInvalida);
    expect(() => leerPaginaPublicada(GET["response"], NODO, "rv-otra")).toThrow(FormaInvalida);
    expect(leerPaginaPublicada(GET["response"], NODO, "rv-01a7c2-1").revision.revision_id).toBe(
      "rv-01a7c2-1",
    );
  });

  it("un nodo sin revisión publicada: la negativa de MAE, con su kind", () => {
    expect(() =>
      leerPaginaPublicada(ejemplo("a node with no published revision")["response"], NODO),
    ).toThrow(expect.objectContaining({ kind: "node_not_in_kb" }) as Error);
  });

  it("lo que se pide: la vista publicada, o una revisión por su id; nunca la de trabajo, y la pasarela lo deja pasar", async () => {
    const { pedir, pedidos } = falso(() => GET["response"]);
    await llamarPaginaPublicada(KB, NODO, null, pedir);
    await llamarPaginaPublicada(KB, NODO, "rv-01a7c2-1", pedir);
    expect(pedidos.map((p) => p["params"])).toEqual([
      { kb_id: KB, node_id: NODO, view: "published" },
      { kb_id: KB, node_id: NODO, revision: "rv-01a7c2-1" },
    ]);
    for (const p of pedidos) expect(consultaPermitida(p)).toBe(true);
    await expect(llamarPaginaPublicada(KB, NODO, "", pedir)).rejects.toThrow(TypeError);
  });
});

describe("la lista publicada", () => {
  it("la del ejemplo: cada nodo con su revisión", () => {
    const r = leerListaPublicada(LISTA["response"]);
    expect(r.next_after).toBe(NODO);
    expect(r.nodes.map((n) => [n.node_id, n.title, n.revision.doc_code, n.revision.rev])).toEqual([
      [NODO, "Purchasing procedure", "PRO-001", 1],
    ]);
  });

  it("las propiedades del texto aprobado (las del ejemplo de MAE, vacías), y solo las de valor texto", () => {
    expect(leerListaPublicada(LISTA["response"]).nodes[0]?.properties).toEqual({});
    const fila = (LISTA["response"] as { result: { nodes: Obj[] } }).result.nodes[0] as Obj;
    const con = (properties: unknown) =>
      leerListaPublicada({
        ...(LISTA["response"] as Obj),
        result: {
          ...((LISTA["response"] as Obj)["result"] as Obj),
          nodes: [{ ...fila, properties }],
        },
      }).nodes[0]?.properties;
    expect(con({ KIND: "index", PART_OF: "[[id:hub][Hub]]", N: 3, L: ["x"] })).toEqual({
      KIND: "index",
      PART_OF: "[[id:hub][Hub]]",
    });
    expect(con(null)).toEqual({});
    expect(con(["PART_OF"])).toEqual({});
  });

  it("una fila que no está en vigor no se da por buena (ni la página publicada que no lo está); una revisión pedida por su id, sí, en su estado", () => {
    const fila = (LISTA["response"] as { result: { nodes: Obj[] } }).result.nodes[0] as Obj;
    const revision = GET_REVISION();
    for (const state of ["superseded", "derogated", "approved", "in_review"]) {
      const otra = { ...fila, revision: { ...(fila["revision"] as Obj), state } };
      expect(() => leerListaPublicada(con(LISTA["response"] as Obj, { nodes: [otra] }))).toThrow(
        FormaInvalida,
      );
      const pagina = con(GET["response"] as Obj, { revision: { ...revision, state } });
      expect(() => leerPaginaPublicada(pagina, NODO)).toThrow(FormaInvalida);
      expect(leerPaginaPublicada(pagina, NODO, "rv-01a7c2-1").revision.state).toBe(state);
    }
  });

  it("una lista que no dice ser la publicada no vale", () => {
    expect(() => leerListaPublicada(con(LISTA["response"] as Obj, { view: "working" }))).toThrow(
      FormaInvalida,
    );
  });

  it("entera, página a página con after, y lo que pide pasa la pasarela", async () => {
    const pagina = (n: number, siguiente: string | null) =>
      con(LISTA["response"] as Obj, {
        nodes: [
          {
            ...((LISTA["response"] as { result: { nodes: Obj[] } }).result.nodes[0] as Obj),
            id: `n${String(n)}`,
          },
        ],
        next_after: siguiente,
      });
    const { pedir, pedidos } = falso((c) => {
      const after = (c["params"] as Obj)["after"];
      return after === undefined
        ? pagina(1, "n1")
        : after === "n1"
          ? pagina(2, "n2")
          : pagina(3, null);
    });
    const r = await llamarListaPublicada(KB, pedir);
    expect(r.entera).toBe(true);
    expect(r.nodes.map((n) => n.node_id)).toEqual(["n1", "n2", "n3"]);
    expect(pedidos.map((p) => (p["params"] as Obj)["after"])).toEqual([undefined, "n1", "n2"]);
    for (const p of pedidos) {
      expect((p["params"] as Obj)["view"]).toBe("published");
      expect(consultaPermitida(p)).toBe(true);
    }
  });

  it("un cursor que no avanza es un error, no un bucle; y con demasiadas páginas, no entera", async () => {
    const quieto = falso(() => con(LISTA["response"] as Obj, { next_after: "a" }));
    await expect(llamarListaPublicada(KB, quieto.pedir)).rejects.toThrow(FormaInvalida);
    let k = 0;
    const sinFin = falso(() =>
      con(LISTA["response"] as Obj, { next_after: `z${String(++k).padStart(4, "0")}` }),
    );
    const r = await llamarListaPublicada(KB, sinFin.pedir);
    expect(r.entera).toBe(false);
    expect(sinFin.pedidos).toHaveLength(MAX_PAGINAS_LISTA);
  });

  it("el orden: por código (numérico), sin código al final, y por título", () => {
    const f = (code: string | null, title: string): FilaPublicada => ({
      node_id: title,
      title,
      tags: [],
      properties: {},
      revision: {
        revision_id: "r",
        doc_code: code,
        rev: 1,
        state: "in_force",
        approved_at: null,
        in_force_at: null,
      },
    });
    const filas = [f(null, "b"), f("PRO-10", "x"), f("PRO-2", "y"), f(null, "a")];
    expect(filas.sort(ordenPublicado).map((x) => x.title)).toEqual(["y", "x", "a", "b"]);
  });
});

it("ErrorRevision sigue siendo la negativa (para quien la muestre)", () => {
  expect(new ErrorRevision("x", "node_not_in_kb")).toBeInstanceOf(Error);
});
