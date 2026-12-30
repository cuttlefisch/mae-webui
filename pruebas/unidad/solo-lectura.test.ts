// SPDX-License-Identifier: GPL-3.0-or-later
// Una KB de solo lectura (src/editor/solo-lectura.ts): solo un `read_only: true` exacto de la misma KB
// la hace de solo lectura (cualquier otra cosa, no: la app sigue como siempre); la copia de trabajo se
// lee con lo que la pasarela deja pasar (lecturaDeTrabajo), contra el ejemplo de MAE
// (query_get_attachments.json); un cuerpo cortado no se da; una respuesta de otro nodo, tampoco; la
// lista entera, página a página, sin bucles.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ErrorMae } from "../../src/editor/proveedor.ts";
import { CuerpoCortado } from "../../src/editor/publicada.ts";
import { ErrorRevision, FormaInvalida, type Pedir } from "../../src/editor/revisiones.ts";
import {
  actualizadoDe,
  MAX_PAGINAS_LISTA,
  POR_PAGINA,
  leerCapacidades,
  strictCapabilities,
  capabilitiesForAutoKey,
  leerListaTrabajo,
  leerPaginaTrabajo,
  llamarListaTrabajo,
  llamarPaginaTrabajo,
  llamarCapacidades,
  ordenTrabajo,
  queRepintar,
} from "../../src/editor/solo-lectura.ts";
import { consultaPermitida, lecturaDeTrabajo } from "../../src/servicio/bff/pasarela.ts";

type Obj = Record<string, unknown>;
const KB = "kb-publicacion";
const NADA = { soloLectura: false, portada: null, floorMap: null };
/** El resultado de kb/query.get de MAE (v0.14.296), tal cual: su PROCEDENCIA. */
const GET = JSON.parse(
  readFileSync(
    join(import.meta.dirname, "..", "datos", "trabajo", "query_get_attachments.json"),
    "utf8",
  ),
) as Obj;
const NODO = GET["node_id"] as string;
/** kb/query.capabilities antes y después de `kb set-writers --none`, y la negativa de una escritura (MAE v0.14.299): su PROCEDENCIA. */
const ESCRITORES = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", "datos", "kb-writers", "read_only.json"), "utf8"),
) as Record<"capabilities_read_only" | "capabilities_writable" | "write_refused", Obj>;
const sobre = (result: unknown): Obj => ({ jsonrpc: "2.0", id: 1, result });
const negativa = (kind: string): Obj => ({
  jsonrpc: "2.0",
  id: 1,
  error: { code: -32603, message: kind, data: { kind } },
});
/** Una fila de la lista de trabajo, con lo que MAE pone en ella (las propiedades, como en get). */
const fila = (id: string, title: string, properties: Obj = {}): Obj => ({
  id,
  version: "v1",
  title,
  tags: [],
  aliases: [],
  kind: null,
  properties,
});

/** Un demonio de mentira: guarda lo pedido y contesta lo que diga `contestar`. */
function falso(
  contestar: (cuerpo: Obj) => unknown,
  estado = 200,
): { pedir: Pedir; pedidos: Obj[] } {
  const pedidos: Obj[] = [];
  const pedir: Pedir = (_u, i) => {
    const cuerpo = JSON.parse(i.body as string) as Obj;
    pedidos.push(cuerpo);
    return Promise.resolve(
      new Response(JSON.stringify(contestar(cuerpo)), {
        status: estado,
        headers: { "Content-Type": "application/json" },
      }),
    );
  };
  return { pedir, pedidos };
}

describe("si la KB es de solo lectura", () => {
  const caps = (r: Obj): Obj => sobre({ kb_id: KB, review_enabled: false, ...r });

  it("sí, solo con read_only exactamente true y de la misma KB", () => {
    expect(leerCapacidades(caps({ read_only: true }), KB).soloLectura).toBe(true);
  });

  it.each([
    ["read_only false", caps({ read_only: false })],
    ["sin read_only (un demonio de antes de read_only)", caps({})],
    ["read_only como texto", caps({ read_only: "true" })],
    ["read_only 1", caps({ read_only: 1 })],
    ["de otra KB", sobre({ kb_id: "otra", read_only: true })],
    ["sin kb_id", sobre({ read_only: true })],
    ["una negativa", negativa("not_a_member")],
    ["una negativa que trae también un resultado", { ...caps({ read_only: true }), error: {} }],
    ["sin jsonrpc", { id: 1, result: { kb_id: KB, read_only: true } }],
    ["un resultado que no es un objeto", sobre([true])],
    ["nada", null],
  ])("no: %s", (_n, r) => {
    expect(leerCapacidades(r, KB).soloLectura).toBe(false);
  });

  it("con lo que da MAE (read_only.json): después de set-writers --none, sí; antes, no", () => {
    const ro = ESCRITORES.capabilities_read_only;
    const kb = ro["kb_id"] as string;
    expect(leerCapacidades(sobre(ro), kb).soloLectura).toBe(true);
    expect(leerCapacidades(sobre(ESCRITORES.capabilities_writable), kb).soloLectura).toBe(false);
  });

  it("una KB sembrada y de solo lectura (capabilities_seeded.json, con seed): sí", () => {
    const f = JSON.parse(
      readFileSync(
        join(import.meta.dirname, "..", "datos", "kb-writers", "capabilities_seeded.json"),
        "utf8",
      ),
    ) as { capabilities: Obj };
    expect(f.capabilities["seed"]).not.toBeNull();
    expect(
      leerCapacidades(sobre(f.capabilities), f.capabilities["kb_id"] as string).soloLectura,
    ).toBe(true);
  });

  it("la negativa de una escritura que da MAE (read_only.json) llega al editor como kb_read_only", () => {
    const e = ESCRITORES.write_refused as { code: number; data: Obj };
    expect(new ErrorMae(e.code, "", e.data).tipo).toBe("kb_read_only");
  });

  it("pregunta solo kb/query.capabilities con {kb_id}, lo que la pasarela deja pasar", async () => {
    const d = falso(() => caps({ read_only: true }));
    expect((await llamarCapacidades(KB, d.pedir)).soloLectura).toBe(true);
    expect(d.pedidos).toEqual([
      { jsonrpc: "2.0", id: 1, method: "kb/query.capabilities", params: { kb_id: KB } },
    ]);
    expect(consultaPermitida(d.pedidos[0] as Obj)).toBe(true);
  });

  it("un fallo de la red, un 403 de la pasarela o una respuesta que no es JSON: no, sin lanzar", async () => {
    const red: Pedir = () => Promise.reject(new TypeError("sin red"));
    expect(await llamarCapacidades(KB, red)).toEqual(NADA);
    expect(await llamarCapacidades(KB, falso(() => ({ error: "forbidden" }), 403).pedir)).toEqual(
      NADA,
    );
    const noJson: Pedir = () => Promise.resolve(new Response("<html>", { status: 200 }));
    expect(await llamarCapacidades(KB, noJson)).toEqual(NADA);
  });

  it("un kb_id que no vale no se pregunta", async () => {
    const d = falso(() => caps({ read_only: true }));
    expect(await llamarCapacidades("../x", d.pedir)).toEqual(NADA);
    expect(d.pedidos).toEqual([]);
  });
});

describe("una página de la copia de trabajo", () => {
  it("la del ejemplo de MAE: su texto tal cual, su título, sus adjuntos y su fecha", () => {
    expect(leerPaginaTrabajo(sobre(GET), NODO)).toEqual({
      node_id: NODO,
      anchor: null,
      title: "One",
      body: GET["body"],
      tags: [],
      modified_at: "2020-09-13T12:26:40Z",
      // basis «seed» sin modified_at_source (el ejemplo es de un demonio anterior a ella): podría ser
      // la hora de la importación, así que no se dice.
      // modified_at_source «git» (#1253): la fecha del commit, no la de la importación.
      actualizado: { instante: "2020-09-13T12:26:40Z" },
      attachments: GET["attachments"],
      properties: { ID: NODO },
      // Los destinos de los enlaces, los del ejemplo tal cual (desde MAE 0.14.306; antes, ninguno).
      targets: GET["targets"],
    });
    expect(GET["modified_at_basis"]).toBe("seed");
  });

  it("se pide con lo que la pasarela deja pasar como lectura de trabajo: sin view", async () => {
    const d = falso(() => sobre(GET));
    await llamarPaginaTrabajo(KB, NODO, d.pedir);
    expect(d.pedidos).toEqual([
      { jsonrpc: "2.0", id: 1, method: "kb/query.get", params: { kb_id: KB, node_id: NODO } },
    ]);
    expect(lecturaDeTrabajo(d.pedidos[0] as Obj)).toBe(KB);
  });

  it("cortada, no se da (CuerpoCortado)", () => {
    expect(() => leerPaginaTrabajo(sobre({ ...GET, body_truncated: true }), NODO)).toThrow(
      CuerpoCortado,
    );
    expect(() => leerPaginaTrabajo(sobre({ ...GET, body_truncated: undefined }), NODO)).toThrow(
      FormaInvalida,
    );
  });

  it("la de otro nodo no se da por la pedida", () => {
    expect(() => leerPaginaTrabajo(sobre(GET), "otro")).toThrow(FormaInvalida);
  });

  it("el id de un apartado: la página que lo tiene, con ese id como ancla", () => {
    // MAE (kb_query.rs, get): `anchor` solo cuando el id era de un apartado, y es ese id.
    const APARTADO = "paso:1";
    const p = leerPaginaTrabajo(sobre({ ...GET, anchor: APARTADO }), APARTADO);
    expect([p.node_id, p.anchor, p.body]).toEqual([NODO, APARTADO, GET["body"]]);
    for (const anchor of ["otro", NODO, 1, "", true])
      expect(() => leerPaginaTrabajo(sobre({ ...GET, anchor }), APARTADO)).toThrow(FormaInvalida);
    expect(() => leerPaginaTrabajo(sobre({ ...GET, anchor: NODO }), NODO)).toThrow(FormaInvalida);
    // null es como si no estuviera: la página pedida, sin ancla.
    expect(leerPaginaTrabajo(sobre({ ...GET, anchor: null }), NODO).anchor).toBeNull();
  });

  it("una fecha que no es RFC 3339 no se enseña como fecha", () => {
    for (const m of ["ayer", "2020-09-13", "2020-13-45T99:99:99Z", 1600000000, null, undefined])
      expect(leerPaginaTrabajo(sobre({ ...GET, modified_at: m }), NODO).modified_at).toBeNull();
  });

  it("una negativa es ErrorRevision con su kind (node_not_in_kb: la vista dice que no está)", () => {
    expect(() => leerPaginaTrabajo(negativa("node_not_in_kb"), NODO)).toThrow(ErrorRevision);
    try {
      leerPaginaTrabajo(negativa("node_not_in_kb"), NODO);
    } catch (e) {
      expect((e as ErrorRevision).kind).toBe("node_not_in_kb");
    }
  });
});

describe("dónde está cada página que enlaza (kb/query.get targets)", () => {
  const b1 = JSON.parse(
    readFileSync(
      join(import.meta.dirname, "..", "datos", "kb-targets", "query_get_targets.json"),
      "utf8",
    ),
  ) as Obj;

  it("pasan tal cual, para cross-kb-links.ts; un demonio que no los da, undefined", () => {
    expect(leerPaginaTrabajo(sobre(b1), "a1").targets).toEqual(b1["targets"]);
    const sin = { ...b1 };
    delete sin["targets"];
    expect(leerPaginaTrabajo(sobre(sin), "a1").targets).toBeUndefined();
  });
});

describe("la lista de la copia de trabajo", () => {
  it("sus filas: id, título, etiquetas y las propiedades de texto; las que no se leen, fuera", () => {
    const r = leerListaTrabajo(
      sobre({
        nodes: [
          fila("a", "Alfa", { KIND: "procedure", PART_OF: "h", CHILD_ORDER: "title-descending" }),
          { id: "b", unavailable: true, title: "un título que no vale" },
          { ...fila("c", "Ce"), properties: { KIND: 3, OTRA: ["x"], BUENA: "sí" } },
        ],
        next_after: null,
      }),
    );
    expect(r).toEqual({
      nodes: [
        {
          node_id: "a",
          title: "Alfa",
          tags: [],
          properties: { KIND: "procedure", PART_OF: "h", CHILD_ORDER: "title-descending" },
        },
        { node_id: "c", title: "Ce", tags: [], properties: { BUENA: "sí" } },
      ],
      next_after: null,
    });
  });

  it("entera, página a página, cada una con lo que la pasarela deja pasar", async () => {
    const d = falso((c) => {
      const after = (c["params"] as Obj)["after"];
      return after === undefined
        ? sobre({ nodes: [fila("a", "A")], next_after: "a" })
        : sobre({ nodes: [fila("b", "B")], next_after: null });
    });
    expect(await llamarListaTrabajo(KB, d.pedir)).toEqual({
      nodes: [
        { node_id: "a", title: "A", tags: [], properties: {} },
        { node_id: "b", title: "B", tags: [], properties: {} },
      ],
      entera: true,
    });
    expect(d.pedidos.map((p) => p["params"])).toEqual([
      { kb_id: KB, limit: POR_PAGINA },
      { kb_id: KB, limit: POR_PAGINA, after: "a" },
    ]);
    for (const p of d.pedidos) expect(lecturaDeTrabajo(p)).toBe(KB);
  });

  it("una lista que no avanza es un error, no un bucle", async () => {
    const mismo = falso(() => sobre({ nodes: [], next_after: "a" }));
    await expect(llamarListaTrabajo(KB, mismo.pedir)).rejects.toThrow(FormaInvalida);
    let n = 0;
    const vuelve = falso(() => sobre({ nodes: [], next_after: ["a", "b"][n++ % 2] }));
    await expect(llamarListaTrabajo(KB, vuelve.pedir)).rejects.toThrow(FormaInvalida);
  });

  it("con más páginas de las que se leen, dice que no está entera", async () => {
    let n = 0;
    const d = falso(() =>
      sobre({ nodes: [fila(`n${String(n)}`, "x")], next_after: `c${String(n++)}` }),
    );
    const r = await llamarListaTrabajo(KB, d.pedir);
    expect(r.entera).toBe(false);
    expect(d.pedidos).toHaveLength(MAX_PAGINAS_LISTA);
  });

  it("otra forma no se da por buena", () => {
    expect(() => leerListaTrabajo(sobre({ nodes: {} }))).toThrow(FormaInvalida);
    expect(() => leerListaTrabajo(sobre({ nodes: [{ title: "sin id" }] }))).toThrow(FormaInvalida);
    expect(() => leerListaTrabajo(sobre({ nodes: [], next_after: 3 }))).toThrow(FormaInvalida);
  });

  it("el índice, por título y, a igual título, por id", () => {
    const f = (node_id: string, title: string) => ({ node_id, title, tags: [], properties: {} });
    expect(
      [f("2", "Beta"), f("3", "alfa"), f("1", "Beta")].sort(ordenTrabajo).map((x) => x.node_id),
    ).toEqual(["3", "1", "2"]);
  });
});

describe("la portada que declara el operador (home_node, MAE ADR-119 enmienda 2 B3)", () => {
  /** El resultado de capabilities del ejemplo de MAE (kb-writers/read_only.json), con más. */
  const con = (mas: Obj, kb = KB) =>
    sobre({ ...ESCRITORES.capabilities_read_only, kb_id: kb, ...mas });
  it("con home_node, esa; sin él, ninguna (la de siempre)", () => {
    const home = "8d25f512-a46f-4fa8-9cbc-5f4c1e724a90";
    expect(leerCapacidades(con({ home_node: home }), KB).portada).toBe(home);
    expect(leerCapacidades(con({}), KB).portada).toBeNull();
  });
  it("de otra KB, una negativa o un home_node que no es un id: ninguna", () => {
    const home = "8d25f512-a46f-4fa8-9cbc-5f4c1e724a90";
    expect(leerCapacidades(con({ home_node: home }, "otra"), KB)).toEqual(NADA);
    expect(
      leerCapacidades({ jsonrpc: "2.0", id: 1, error: { code: -32603, message: "x" } }, KB).portada,
    ).toBeNull();
    for (const v of [null, 1, "", "a\nb", "x".repeat(513), ["a"]])
      expect(leerCapacidades(con({ home_node: v }), KB).portada, JSON.stringify(v)).toBeNull();
  });
  it("read_only, solo el booleano true", () => {
    expect(leerCapacidades(con({ read_only: true }), KB).soloLectura).toBe(true);
    expect(leerCapacidades(con({ read_only: "true" }), KB).soloLectura).toBe(false);
  });
  it("floor_map (#12): true o false tal cual; si falta o es otra cosa, null (no se sabe)", () => {
    expect(leerCapacidades(con({ floor_map: true }), KB).floorMap).toBe(true);
    expect(leerCapacidades(con({ floor_map: false }), KB).floorMap).toBe(false);
    // El ejemplo de MAE lo trae (false): sin él, un demonio que aún no lo dice.
    expect(leerCapacidades(con({}), KB).floorMap).toBe(false);
    expect(leerCapacidades(con({ floor_map: undefined }), KB).floorMap).toBeNull();
    for (const v of ["true", 1, null, {}])
      expect(leerCapacidades(con({ floor_map: v }), KB).floorMap, JSON.stringify(v)).toBeNull();
    expect(leerCapacidades(con({ floor_map: true }, "otra"), KB).floorMap).toBeNull();
  });
});

describe("strictCapabilities (sin respuesta cierta, null)", () => {
  const con = (mas: Obj, kb = KB) =>
    sobre({ ...ESCRITORES.capabilities_read_only, kb_id: kb, ...mas });
  it("las dos respuestas de MAE: de solo lectura y escribible", () => {
    const ro = ESCRITORES.capabilities_read_only;
    const rw = ESCRITORES.capabilities_writable;
    expect(strictCapabilities(sobre(ro), ro["kb_id"] as string)?.soloLectura).toBe(true);
    expect(strictCapabilities(sobre(rw), rw["kb_id"] as string)?.soloLectura).toBe(false);
  });
  it("otra KB, una negativa, sin read_only o read_only que no es booleano: null", () => {
    expect(strictCapabilities(con({}, "otra"), KB)).toBeNull();
    expect(strictCapabilities(negativa("kb_not_found"), KB)).toBeNull();
    const sinCampo: Obj = { ...ESCRITORES.capabilities_writable, kb_id: KB };
    delete sinCampo["read_only"];
    expect(strictCapabilities(sobre(sinCampo), KB)).toBeNull();
    for (const v of ["true", 1, null])
      expect(strictCapabilities(con({ read_only: v }), KB)).toBeNull();
    expect(strictCapabilities(null, KB)).toBeNull();
  });
});

describe("capabilitiesForAutoKey (la clave sola: auto-key.ts, CapsAnswer)", () => {
  const con = (mas: Obj, kb = KB) =>
    sobre({ ...ESCRITORES.capabilities_read_only, kb_id: kb, ...mas });
  const contesta =
    (r: unknown, status = 200) =>
    () =>
      Promise.resolve(Response.json(r, { status }));
  it("una respuesta cierta: de solo lectura o no", async () => {
    expect(await capabilitiesForAutoKey(KB, contesta(con({ read_only: true })))).toEqual({
      readOnly: true,
    });
    expect(await capabilitiesForAutoKey(KB, contesta(con({ read_only: false })))).toEqual({
      readOnly: false,
    });
  });
  it("la negativa a quien no es miembro o no tiene clave vinculada: «refused», en JSON-RPC o en HTTP", async () => {
    // Lo que MAE contesta a quien aún no tiene clave (kb_access: not_member). La página no
    // puede esperar una respuesta cierta de ella.
    for (const kind of ["not_member", "identity_not_bound"]) {
      expect(await capabilitiesForAutoKey(KB, contesta(negativa(kind)))).toBe("refused");
      expect(await capabilitiesForAutoKey(KB, contesta({ kind }, 403))).toBe("refused");
    }
  });
  it("cualquier otra negativa, un fallo o una forma que no vale: null, sin lanzar", async () => {
    for (const kind of ["kb_not_found", "group_required", "internal_error"])
      expect(await capabilitiesForAutoKey(KB, contesta(negativa(kind)))).toBeNull();
    expect(await capabilitiesForAutoKey(KB, contesta({ kind: "group_required" }, 403))).toBeNull();
    expect(await capabilitiesForAutoKey(KB, () => Promise.reject(new Error("red")))).toBeNull();
    expect(
      await capabilitiesForAutoKey(KB, () => Promise.resolve(new Response("no", { status: 502 }))),
    ).toBeNull();
    expect(await capabilitiesForAutoKey("../x", () => Promise.reject(new Error("no")))).toBeNull();
    expect(await capabilitiesForAutoKey(KB, contesta(con({ read_only: "false" })))).toBeNull();
    expect(await capabilitiesForAutoKey(KB, contesta(con({}, "otra")))).toBeNull();
  });
});

describe("qué se vuelve a pintar al llegar las capacidades", () => {
  const caso = (otraPortada: boolean, aSoloLectura: boolean, vistaDeLectura: boolean) =>
    queRepintar({ otraPortada, aSoloLectura, vistaDeLectura });
  it("a solo lectura: la vista otra vez, sea cual sea", () => {
    for (const p of [false, true])
      for (const v of [false, true]) expect(caso(p, true, v)).toBe("todo");
  });
  it("otra portada en una vista de lectura: la vista otra vez (su índice sale de la portada)", () => {
    expect(caso(true, false, true)).toBe("todo");
  });
  it("otra portada en el editor, las plantas o el grafo: solo las migas; la vista no se monta otra vez", () => {
    expect(caso(true, false, false)).toBe("migas");
  });
  it("sin cambios: nada", () => {
    expect(caso(false, false, false)).toBe("nada");
    expect(caso(false, false, true)).toBe("nada");
  });
});

describe("«Actualizado» en la vista de lectura: la fecha de la página, nunca la de la importación", () => {
  const M = "2026-12-01T10:00:00Z";
  it("la propiedad de la página manda, si es un día de verdad (ACTUALIZADO, o UPDATED)", () => {
    expect(
      actualizadoDe({ ACTUALIZADO: "2026-11-15" }, { modified_at: M, modified_at_basis: "seed" }),
    ).toEqual({ dia: "2026-11-15" });
    expect(actualizadoDe({ UPDATED: "2026-11-16" }, {})).toEqual({ dia: "2026-11-16" });
    expect(
      actualizadoDe(
        { ACTUALIZADO: "2026-02-30" },
        { modified_at: M, modified_at_basis: "seed", modified_at_source: "git" },
      ),
    ).toEqual({ instante: M });
    expect(actualizadoDe({ ACTUALIZADO: "15/11/2026" }, {})).toBeNull();
  });
  it("la de MAE, solo si sale de la historia: seed (git) o edit", () => {
    expect(
      actualizadoDe({}, { modified_at: M, modified_at_basis: "seed", modified_at_source: "git" }),
    ).toEqual({ instante: M });
    expect(actualizadoDe({}, { modified_at: M, modified_at_basis: "edit" })).toEqual({
      instante: M,
    });
  });
  it("la hora en que MAE la recibió (la importación), una base que no se conoce, o ninguna: nada", () => {
    expect(
      actualizadoDe(
        {},
        { modified_at: M, modified_at_basis: "seed", modified_at_source: "received" },
      ),
    ).toBeNull();
    expect(
      actualizadoDe({}, { modified_at: M, modified_at_basis: "seed", modified_at_source: "otra" }),
    ).toBeNull();
    // Un demonio anterior a modified_at_source: «seed» puede ser la hora de recibirla.
    expect(actualizadoDe({}, { modified_at: M, modified_at_basis: "seed" })).toBeNull();
    expect(actualizadoDe({}, { modified_at: M, modified_at_basis: "unknown" })).toBeNull();
    expect(actualizadoDe({}, { modified_at: M })).toBeNull();
    expect(actualizadoDe({}, { modified_at: M, modified_at_basis: "import" })).toBeNull();
    expect(actualizadoDe({}, { modified_at: null, modified_at_basis: "seed" })).toBeNull();
    expect(actualizadoDe({}, { modified_at: "ayer", modified_at_basis: "seed" })).toBeNull();
  });
});
