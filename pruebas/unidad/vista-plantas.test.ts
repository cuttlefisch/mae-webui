// SPDX-License-Identifier: GPL-3.0-or-later
// Las plantas de una KB (src/editor/vista-plantas.ts): la ruta, la lectura del modelo (provisional
// hasta el ejemplo de MAE de floor_model/1) y lo que se dice si no se puede leer.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { leerRuta, rutaDe } from "../../src/editor/rutas.ts";
import { ErrorDeLectura } from "../../src/editor/pestana.ts";
import {
  FLOOR_MODEL_NODE,
  floorsRefusal,
  modelFromNodeAnswer,
  InvalidFloorModel,
  parseFloorModel,
  railFor,
} from "../../src/editor/vista-plantas.ts";

describe("la ruta de las plantas", () => {
  it("/_/editor/<kb>/plantas, de ida y vuelta", () => {
    expect(leerRuta("/_/editor/kb1/plantas")).toEqual({ vista: "plantas", kb: "kb1" });
    expect(rutaDe({ vista: "plantas", kb: "kb1" })).toBe("/_/editor/kb1/plantas");
    expect(leerRuta("/_/editor/kb1/plantas/x")).toBeNull();
  });
});

describe("parseFloorModel, con el ejemplo de MAE (pruebas/datos/plantas/example.json)", () => {
  const example = JSON.parse(
    readFileSync(new URL("../datos/plantas/example.json", import.meta.url), "utf8"),
  ) as Record<string, unknown>;
  it("lee sus plantas (por su orden), sus elementos con su página (también en otra KB) y los que no tienen sitio", () => {
    const m = parseFloorModel(example);
    expect(m.kb).toBe(example["kb"]);
    expect(m.floors.length).toBe((example["floors"] as unknown[]).length);
    const orders = m.floors.map((f) => f.order);
    expect(orders).toEqual([...orders].sort((a, b) => a - b));
    expect(m.nodes.length).toBe((example["nodes"] as unknown[]).length);
    expect(m.nodes.find((n) => n.id === "i:room-a")?.page).toEqual({
      kb: "estate",
      nodeId: "room-a",
    });
    expect(m.unanchored).toEqual([{ node: "m:vm-orphan", host: "a laptop outside the map" }]);
    expect(m.raw).toBe(example);
  });
  it("otra versión, sin versión, o algo de otro tipo: error (nunca un mapa a medias)", () => {
    expect(() => parseFloorModel(null)).toThrow(InvalidFloorModel);
    expect(() => parseFloorModel({ ...example, schema: "floor_model/2" })).toThrow(/otra versión/);
    expect(() => parseFloorModel({ ...example, schema: undefined })).toThrow(/sin versión/);
    expect(() => parseFloorModel({ ...example, floors: [{ id: "f", label: "x" }] })).toThrow(
      /orden/,
    );
    expect(() =>
      parseFloorModel({ ...example, nodes: [{ id: "n", kind: "k", label: "x", floor: "f:none" }] }),
    ).toThrow(/planta que no está/);
    expect(() =>
      parseFloorModel({
        ...example,
        nodes: [{ id: "n", kind: "k", label: "x", floor: "f:site", page: { kb: "estate" } }],
      }),
    ).toThrow(/su página/);
  });
  it("la página de MAE (floor-model.org) se lee entera: un solo bloque json, y es el ejemplo", () => {
    const org = readFileSync(new URL("../datos/plantas/floor-model.org", import.meta.url), "utf8");
    expect(org).toContain(`:ID:       ${FLOOR_MODEL_NODE}`);
    const m = parseFloorModel(modelFromNodeAnswer({ body: org, body_truncated: false }));
    expect(m.kb).toBe(example["kb"]);
  });
});

describe("floorsRefusal", () => {
  it("cada negativa, en palabras; un modelo que no se lee, con su porqué", () => {
    expect(floorsRefusal(new ErrorDeLectura("x", "not_found"))).toBe(
      "Esta KB aún no tiene el mapa de sus plantas.",
    );
    expect(floorsRefusal(new InvalidFloorModel("sin plantas ni elementos"))).toContain(
      "sin plantas ni elementos",
    );
    expect(floorsRefusal(new Error("x"))).toMatch(/^No se pudo leer el mapa/);
  });
  it("lo que no tiene palabras propias dice lo que contestó MAE: su kind, o si no, su mensaje", () => {
    expect(floorsRefusal(new ErrorDeLectura("algo", "forbidden"))).toContain("(forbidden)");
    expect(floorsRefusal(new ErrorDeLectura("kb/query.get no contestó a tiempo"))).toContain(
      "(kb/query.get no contestó a tiempo)",
    );
    expect(floorsRefusal(new Error("a\n  b"))).toContain("(a b)");
    expect(floorsRefusal(new Error("x".repeat(500))).length).toBeLessThan(300);
  });
});

describe("modelFromNodeAnswer (el modelo, en el bloque json de una página)", () => {
  const body = (json: string) => `#+title: Mapa\n\n#+begin_src json\n${json}\n#+end_src\n`;
  it("lee el bloque json de la página", () => {
    expect(
      modelFromNodeAnswer({ body: body('{"floors":[],"nodes":[]}'), body_truncated: false }),
    ).toEqual({
      floors: [],
      nodes: [],
    });
  });
  it("cortado (body_truncated), sin bloque, con dos, o con un json que no se lee: error, nunca un mapa a medias", () => {
    expect(() => modelFromNodeAnswer({ body: body("{}"), body_truncated: true })).toThrow(
      /body_truncated/,
    );
    expect(() => modelFromNodeAnswer({ body: "* Sin bloque\n", body_truncated: false })).toThrow(
      /no tiene el bloque json/,
    );
    expect(() =>
      modelFromNodeAnswer({ body: body("{}") + body("{}"), body_truncated: false }),
    ).toThrow(/más de un bloque/);
    expect(() => modelFromNodeAnswer({ body: body("{no"), body_truncated: false })).toThrow(
      /no se lee/,
    );
    expect(() => modelFromNodeAnswer(null)).toThrow(InvalidFloorModel);
  });
});

describe("railFor: los documentos de un elemento (tied y tie_links del ejemplo de MAE)", () => {
  const m = parseFloorModel(
    JSON.parse(readFileSync(new URL("../datos/plantas/example.json", import.meta.url), "utf8")),
  );
  it("lo que lo cubre, con su página en su KB; lo que solo enlaza, después; nada inventado", () => {
    expect(railFor(m, "m:svc-db")).toEqual([
      {
        id: "p:restore-db",
        label: "Restore the database",
        kb: "runbooks",
        rel: "covers",
        page: { kb: "runbooks", nodeId: "restore-db" },
      },
    ]);
    expect(railFor(m, "m:svc-dns").map((d) => [d.id, d.rel])).toEqual([
      ["p:dns-change", "links-to"],
    ]);
    expect(railFor(m, "i:room-a")).toEqual([]);
  });
});
