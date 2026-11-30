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
  hiddenNotice,
  modelFromNodeAnswer,
  InvalidFloorModel,
  parseFloorModel,
  aspectsOf,
  documentGroups,
  railFor,
  selectionSummary,
} from "../../src/editor/vista-plantas.ts";
import { FLOORS_TEXT } from "../../src/editor/textos-plantas.ts";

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
    expect(() => parseFloorModel({ ...example, schema: "floor_model/2" })).toThrow(
      /another version \(floor_model\/2/,
    );
    expect(() => parseFloorModel({ ...example, schema: undefined })).toThrow(/no schema/);
    expect(() => parseFloorModel({ ...example, floors: [{ id: "f", label: "x" }] })).toThrow(
      /floors\[0\]\.order/,
    );
    expect(() =>
      parseFloorModel({ ...example, nodes: [{ id: "n", kind: "k", label: "x", floor: "f:none" }] }),
    ).toThrow(/nodes\[0\]\.floor: no such floor/);
    expect(() =>
      parseFloorModel({
        ...example,
        nodes: [{ id: "n", kind: "k", label: "x", floor: "f:site", page: { kb: "estate" } }],
      }),
    ).toThrow(/nodes\[0\]\.page\.node_id/);
  });
  it("la página de MAE (floor-model.org) se lee entera: un solo bloque json, y es el ejemplo", () => {
    const org = readFileSync(new URL("../datos/plantas/floor-model.org", import.meta.url), "utf8");
    expect(org).toContain(`:ID:       ${FLOOR_MODEL_NODE}`);
    const m = parseFloorModel(modelFromNodeAnswer({ body: org, body_truncated: false }));
    expect(m.kb).toBe(example["kb"]);
  });
});

describe("some_hidden: algo está en KBs que no se pueden leer (ADR-122)", () => {
  const example = JSON.parse(
    readFileSync(new URL("../datos/plantas/example.json", import.meta.url), "utf-8"),
  ) as Record<string, unknown>;

  it("solo `true` lo dice; ausente, false o de otro tipo, no", () => {
    expect(parseFloorModel(example).someHidden).toBe(true);
    for (const v of [false, undefined, "true", 1, null, {}]) {
      expect(
        parseFloorModel({ ...example, some_hidden: v }).someHidden,
        `${typeof v}:${JSON.stringify(v as never)}`,
      ).toBe(false);
    }
  });

  it("el aviso es el mismo sea lo que sea lo que se ve: sin número, sin planta, sin nombre", () => {
    for (const lang of ["en", "es"] as const) {
      const t = FLOORS_TEXT[lang];
      // Un mapa con todo y otro casi vacío (como si casi todo estuviera oculto): el mismo aviso.
      const lleno = parseFloorModel(example);
      const vacio = parseFloorModel({
        ...example,
        floors: [{ id: "f", label: "Solo", order: 0 }],
        nodes: [{ id: "n", kind: "k", label: "Uno", floor: "f" }],
        unanchored: [],
      });
      const a = hiddenNotice(lleno, t);
      expect(a).toBe(t.someHidden);
      expect(hiddenNotice(vacio, t)).toBe(a);
      expect(a).not.toMatch(/\d/);
      for (const f of lleno.floors) expect(a).not.toContain(f.label);
      expect(hiddenNotice({ someHidden: false }, t)).toBeNull();
    }
    expect(FLOORS_TEXT.en.someHidden).toBe("Some items are in KBs you can't read.");
  });
});

describe("floorsRefusal", () => {
  const es = FLOORS_TEXT.es;
  const en = FLOORS_TEXT.en;
  it("cada negativa, en palabras, en los dos idiomas; un modelo que no se lee, con su porqué", () => {
    expect(floorsRefusal(new ErrorDeLectura("x", "not_found"), es)).toBe(
      "Esta KB aún no tiene el mapa de sus plantas.",
    );
    expect(floorsRefusal(new ErrorDeLectura("x", "not_found"), en)).toBe(
      "This KB has no floors map yet.",
    );
    expect(floorsRefusal(new InvalidFloorModel("no floors and no nodes"), es)).toBe(
      "El mapa de las plantas no se puede leer (no floors and no nodes).",
    );
    expect(floorsRefusal(new Error("x"), es)).toMatch(/^No se pudo leer el mapa/);
    expect(floorsRefusal(new Error("x"), en)).toMatch(/^The floors map couldn't be read \(x\)/);
  });
  it("sin idioma elegido, en inglés (29/11)", () => {
    expect(floorsRefusal(new ErrorDeLectura("x", "not_member"))).toBe("You can't read this KB.");
  });
  it("lo que no tiene palabras propias dice lo que contestó MAE: su kind, o si no, su mensaje", () => {
    expect(floorsRefusal(new ErrorDeLectura("algo", "forbidden"), es)).toContain("(forbidden)");
    expect(floorsRefusal(new ErrorDeLectura("kb/query.get no contestó a tiempo"), es)).toContain(
      "(kb/query.get no contestó a tiempo)",
    );
    expect(floorsRefusal(new Error("a\n  b"), en)).toContain("(a b)");
    expect(floorsRefusal(new Error("x".repeat(500)), es).length).toBeLessThan(300);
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
      /no json block/,
    );
    expect(() =>
      modelFromNodeAnswer({ body: body("{}") + body("{}"), body_truncated: false }),
    ).toThrow(/more than one json block/);
    expect(() => modelFromNodeAnswer({ body: body("{no"), body_truncated: false })).toThrow(
      /doesn't parse/,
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

describe("los controles de la vista (documentGroups, aspectsOf, selectionSummary), con el ejemplo de MAE", () => {
  const m = parseFloorModel(
    JSON.parse(readFileSync(new URL("../datos/plantas/example.json", import.meta.url), "utf8")),
  );
  it("los documentos, por su grupo de tied (en su orden) y, dentro, por su nombre", () => {
    expect(documentGroups(m).map((g) => [g.type, g.kb, g.docs.map((d) => d.label)])).toEqual([
      ["procedure", "runbooks", ["Change a DNS record", "Restore the database"]],
      ["design", "designs", ["Web application design"]],
    ]);
  });
  it("un grupo sin nada legible no sale; una entrada sin id o sin nombre, tampoco", () => {
    const raw = {
      ...m.raw,
      tied: [
        { kb: "k", type: "t", nodes: [{ id: "x" }, { label: "sin id" }] },
        {
          kb: "k",
          type: "u",
          nodes: [
            { id: "y", label: "Y" },
            { id: 3, label: "Z" },
          ],
        },
      ],
    };
    expect(documentGroups({ ...m, raw }).map((g) => [g.type, g.docs.map((d) => d.id)])).toEqual([
      ["u", ["y"]],
    ]);
  });
  it("los aspectos, con de qué tratan", () => {
    expect(aspectsOf(m)).toEqual([
      { id: "a:backups", label: "Nightly backups", about: ["m:svc-db", "m:vm-db"] },
      { id: "a:break-glass", label: "Emergency accounts", about: [] },
    ]);
  });
  it("un elemento: su planta y los documentos que lo cubren, antes que los que solo enlazan", () => {
    const s = selectionSummary(m, "m:svc-db");
    expect(s?.kind).toBe("node");
    expect(s?.label).toBe("Database");
    expect(s?.floor).toBe("Services");
    expect(s?.related.map((r) => [r.id, r.rel])).toEqual([["p:restore-db", "covers"]]);
  });
  it("un documento: lo que cubre, y luego a lo que enlaza (solo los suyos, de su KB)", () => {
    const s = selectionSummary(m, "p:restore-db");
    expect(s?.kind).toBe("document");
    expect(s?.label).toBe("Restore the database");
    expect(s?.related.map((r) => [r.label, r.rel])).toEqual([
      ["Database", "covers"],
      ["Database VM", "covers"],
    ]);
    expect(selectionSummary(m, "d:web-design")?.related.map((r) => [r.label, r.rel])).toEqual([
      ["Web application", "links-to"],
    ]);
    // Un lazo de otra KB con el mismo id de documento no es suyo.
    const otra = {
      ...m.raw,
      tie_links: [{ src_kb: "otra", src: "p:restore-db", dst: "m:svc-web", rel: "covers" }],
    };
    expect(selectionSummary({ ...m, raw: otra }, "p:restore-db")?.related).toEqual([]);
  });
  it("un aspecto: los elementos de los que trata; sin ninguno, vacío", () => {
    expect(selectionSummary(m, "a:backups")?.related.map((r) => [r.label, r.rel])).toEqual([
      ["Database", "about"],
      ["Database VM", "about"],
    ]);
    expect(selectionSummary(m, "a:break-glass")?.related).toEqual([]);
  });
  it("sin elección, o un id que el mapa no tiene: nada", () => {
    expect(selectionSummary(m, null)).toBeNull();
    expect(selectionSummary(m, "no-existe")).toBeNull();
  });
});

describe("los nombres de los grupos (textos-plantas.ts)", () => {
  it("cada tipo de documento del ejemplo de MAE tiene su nombre, en los dos idiomas", () => {
    const m = parseFloorModel(
      JSON.parse(readFileSync(new URL("../datos/plantas/example.json", import.meta.url), "utf8")),
    );
    for (const g of documentGroups(m)) {
      expect(FLOORS_TEXT.en.documentTypes[g.type], g.type).toBeDefined();
      expect(FLOORS_TEXT.es.documentTypes[g.type], g.type).toBeDefined();
    }
    expect(FLOORS_TEXT.en.documentTypes["procedure"]).toBe("Procedures");
  });
});
