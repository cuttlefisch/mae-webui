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
  readFloorModel,
  requestDerivedModel,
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
    // Una KB sin mapa (MAE 0.14.266, ADR-121 D16): dicho, sin el texto del demonio ni «vuelve a cargar».
    expect(
      floorsRefusal(new ErrorDeLectura("no type in this KB declares :MAP: in", "no_map_type"), es),
    ).toBe("Esta KB no tiene mapa de plantas.");
    expect(
      floorsRefusal(new ErrorDeLectura("no type in this KB declares :MAP: in", "no_map_type"), en),
    ).toBe("This KB has no floors map.");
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

describe("el catálogo de las plantas (textos-plantas.ts), entero en los dos idiomas", () => {
  /** Cada texto del catálogo por su ruta; una función, con lo que dice con unos valores de muestra. */
  const hojas = (o: unknown, ruta = ""): [string, string][] => {
    if (typeof o === "string") return [[ruta, o]];
    if (typeof o === "function") {
      const f = o as (...a: unknown[]) => unknown;
      return [[`${ruta}()`, String(f(...Array.from({ length: f.length }, () => "x")))]];
    }
    return Object.entries(o as Record<string, unknown>).flatMap(([k, v]) =>
      hojas(v, ruta === "" ? k : `${ruta}.${k}`),
    );
  };
  const en = new Map(hojas(FLOORS_TEXT.en));
  const es = new Map(hojas(FLOORS_TEXT.es));
  it("las mismas claves en los dos, y ningún texto vacío", () => {
    expect([...es.keys()].sort()).toEqual([...en.keys()].sort());
    for (const [k, v] of [...en, ...es]) expect(v.trim(), k).not.toBe("");
  });
  it("lo nuevo de la vista (mandos, palabras del módulo, puertos, lista anidada), traducido", () => {
    for (const k of [
      "reset",
      "hereHide",
      "hereShow",
      "controlsLabel",
      "canvas",
      "hint",
      "elements",
      "ports",
      "portColumns.port",
      "portColumns.peer",
      "portColumns.peerPort",
      "portColumns.other",
      "portConflict",
      "floorOutline()",
      "unplaced()",
      "groupWhere()",
    ]) {
      expect(en.has(k), k).toBe(true);
      expect(es.get(k), k).not.toBe(en.get(k));
    }
  });
  it("sin lo que se fue: la disposición, el selector de plantas", () => {
    for (const k of en.keys()) expect(k).not.toMatch(/^(layouts?|floor|allFloors|here)\b/);
  });
});

describe("el inventario ficticio (pruebas/datos/plantas/inventario.json)", () => {
  const texto = readFileSync(new URL("../datos/plantas/inventario.json", import.meta.url), "utf8");
  const inv = JSON.parse(texto) as {
    kb: string;
    nodes: { id: string; kind: string }[];
    anchors: Record<string, string[]>;
    ports: Record<string, { port: string; peer?: string[] }[]>;
    port_links: { a: { node: string; port: string }; b: { node: string; port?: string } }[];
  };
  const en = (padre: string, tipo: string) =>
    inv.nodes.filter((n) => n.kind === tipo && inv.anchors[n.id]?.includes(padre)).map((n) => n.id);
  it("es un floor_model/1 que esta vista lee entero", () => {
    const m = parseFloorModel(inv);
    expect(m.floors.map((f) => f.label)).toEqual([
      "Physical",
      "Data link",
      "Network",
      "Hosts",
      "Services and applications",
      "Organisation",
    ]);
    // 69, más las ocho piezas que MAE puso en los armarios con sus posiciones (PR #1160), más las 36
    // de su inventario de la enmienda 3 de ADR-121 (pilas, módulos, un panel, un clúster: b232377b).
    expect(m.nodes.length).toBe(113);
    expect(m.someHidden).toBe(true);
  });
  it("lo que pide la prueba: el CPD con 2 armarios, el laboratorio con 5, la oficina con mesas y salas", () => {
    expect(en("room:server", "rack")).toEqual(["rack:s1", "rack:s2"]);
    expect(en("room:lab", "rack")).toHaveLength(5);
    expect(en("room:open-plan", "desk").length).toBeGreaterThanOrEqual(4);
    expect(en("area:office", "room")).toEqual(["room:lyra", "room:open-plan", "room:orion"]);
    expect(en("hv:s1-1", "vm").length).toBeGreaterThanOrEqual(8);
    expect(inv.nodes.filter((n) => n.kind === "app").length).toBeGreaterThanOrEqual(5);
  });
  it("nuestros tres switches, con su tabla entera (24 puertos), y cada enlace de puerto, en la fila de quien lo dice", () => {
    // Los de MAE de la enmienda 3 (pilas, módulos) traen sus tablas tal cual; los nuestros, enteras.
    for (const sw of inv.nodes.filter((n) => ["sw:s1", "sw:s2", "sw:l1"].includes(n.id))) {
      const puertos = (inv.ports[sw.id] ?? []).map((r) => r.port);
      for (let i = 1; i <= 24; i++) expect(puertos, sw.id).toContain(`ge-${String(i)}`);
    }
    // Un enlace lo dice la tabla de un lado o las de los dos (stated_by); el otro lado puede no tener
    // tabla, o no esa fila (el router de MAE, del que solo habla la pila). Quien lo dice, la tiene.
    const fila = (n: string, p: string | undefined) =>
      p === undefined || (inv.ports[n] ?? []).some((r) => r.port === p);
    for (const l of inv.port_links as ((typeof inv.port_links)[number] & {
      stated_by: string[];
    })[]) {
      expect(l.stated_by.length, JSON.stringify(l)).toBeGreaterThan(0);
      for (const e of [l.a, l.b])
        if (l.stated_by.includes(e.node))
          expect(fila(e.node, e.port), JSON.stringify(l)).toBe(true);
    }
  });
  it("ficticio: sus direcciones, solo de los rangos de documentación (RFC 5737); su KB, sintética", () => {
    const ips = [...texto.matchAll(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g)].map((m) => m[0]);
    expect(ips.length).toBeGreaterThan(0);
    for (const ip of ips) expect(ip).toMatch(/^(192\.0\.2|198\.51\.100|203\.0\.113)\./);
    expect(inv.kb).toMatch(/^[0-9a-f]{4}0000-0000-4000-8000-0000000000\d\d$/);
  });
});

describe("readFloorModel: la página del mapa si la hay; si no, el mapa que deriva MAE", () => {
  const MODELO = { schema: "floor_model/1", floors: [], nodes: [] };
  const pagina = { body: `#+begin_src json\n${JSON.stringify(MODELO)}\n#+end_src\n` };
  /** Un cliente que contesta por método, y apunta lo que se le pide. */
  const cliente = (respuestas: Record<string, () => unknown>) => {
    const pedidas: { metodo: string; params: Record<string, unknown> }[] = [];
    return {
      pedidas,
      leer: (metodo: string, params: Record<string, unknown>) => {
        pedidas.push({ metodo, params });
        const r = respuestas[metodo];
        if (!r) return Promise.reject(new Error(`sin respuesta para ${metodo}`));
        return new Promise((bien) => {
          bien(r());
        });
      },
    };
  };
  const derivado = { schema: "floor_model/1", kb: "k", floors: [{ id: "f" }], nodes: [] };

  it("con la página del mapa: su modelo, y no se pide a MAE que lo derive", async () => {
    const c = cliente({ "kb/query.get": () => pagina, "kb/query.floor_model": () => derivado });
    await expect(
      readFloorModel(c, FLOOR_MODEL_NODE, () => c.leer("kb/query.floor_model", {})),
    ).resolves.toEqual(MODELO);
    expect(c.pedidas).toEqual([{ metodo: "kb/query.get", params: { node_id: FLOOR_MODEL_NODE } }]);
  });

  it("sin la página (node_not_in_kb, lo que dice MAE 0.14.260): el mapa derivado (kb/query.floor_model, sin más parámetros: la KB la pone la sesión)", async () => {
    const c = cliente({
      "kb/query.get": () => {
        throw new ErrorDeLectura("node is not in this KB", "node_not_in_kb");
      },
      "kb/query.floor_model": () => derivado,
    });
    await expect(
      readFloorModel(c, FLOOR_MODEL_NODE, () => c.leer("kb/query.floor_model", {})),
    ).resolves.toBe(derivado);
    expect(c.pedidas.map((p) => p.metodo)).toEqual(["kb/query.get", "kb/query.floor_model"]);
    expect(c.pedidas[1]?.params).toEqual({});
  });

  it("sin página que buscar (null): el derivado, directamente", async () => {
    const c = cliente({ "kb/query.floor_model": () => derivado });
    await expect(readFloorModel(c, null, () => c.leer("kb/query.floor_model", {}))).resolves.toBe(
      derivado,
    );
    expect(c.pedidas.map((p) => p.metodo)).toEqual(["kb/query.floor_model"]);
  });

  it("otra negativa al leer la página (no es de la KB, solo la publicada): esa, y nunca el derivado", async () => {
    for (const kind of ["not_member", "published_view_only"]) {
      const c = cliente({
        "kb/query.get": () => {
          throw new ErrorDeLectura("no", kind);
        },
        "kb/query.floor_model": () => derivado,
      });
      await expect(
        readFloorModel(c, FLOOR_MODEL_NODE, () => c.leer("kb/query.floor_model", {})),
      ).rejects.toMatchObject({ kind });
      expect(c.pedidas.map((p) => p.metodo)).toEqual(["kb/query.get"]);
    }
  });

  it("sin sesión en /ws (cliente null): el derivado, por HTTP, sin pedir nada por /ws", async () => {
    const derive = () => Promise.resolve(derivado);
    await expect(readFloorModel(null, FLOOR_MODEL_NODE, derive)).resolves.toBe(derivado);
  });

  it("la página falla por la conexión (sin kind): el derivado", async () => {
    for (const said of ["sin conexión con MAE", "kb/query.get no contestó a tiempo"]) {
      const c = cliente({
        "kb/query.get": () => {
          throw new ErrorDeLectura(said);
        },
      });
      await expect(
        readFloorModel(c, FLOOR_MODEL_NODE, () => Promise.resolve(derivado)),
      ).resolves.toBe(derivado);
      expect(c.pedidas.map((p) => p.metodo)).toEqual(["kb/query.get"]);
    }
  });

  it("sin sesión y sin permiso: la negativa de MAE, en el idioma de la interfaz", async () => {
    const e = await readFloorModel(null, FLOOR_MODEL_NODE, () =>
      Promise.reject(new ErrorDeLectura("no", "not_member")),
    ).catch((x: unknown) => x);
    expect(floorsRefusal(e, FLOORS_TEXT.en)).toBe(FLOORS_TEXT.en.refusals["not_member"]);
  });

  it("si MAE no puede derivarlo (invalid_params): un mapa que no se lee, con la razón de MAE", async () => {
    const porque =
      "no type in this KB declares :MAP: in: a declaration error, never inferred from content (D16)";
    const c = cliente({
      "kb/query.get": () => {
        throw new ErrorDeLectura("node is not in this KB", "node_not_in_kb");
      },
      "kb/query.floor_model": () => {
        throw new ErrorDeLectura(porque, "invalid_params");
      },
    });
    const e = await readFloorModel(c, FLOOR_MODEL_NODE, () =>
      c.leer("kb/query.floor_model", {}),
    ).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(InvalidFloorModel);
    expect(floorsRefusal(e, FLOORS_TEXT.es)).toBe(FLOORS_TEXT.es.unreadable(porque));
  });

  it("las demás negativas del derivado, por su kind (quien solo lee una KB con revisión)", async () => {
    const c = cliente({
      "kb/query.get": () => {
        throw new ErrorDeLectura("node is not in this KB", "node_not_in_kb");
      },
      "kb/query.floor_model": () => {
        throw new ErrorDeLectura("published view only", "published_view_only");
      },
    });
    const e = await readFloorModel(c, FLOOR_MODEL_NODE, () =>
      c.leer("kb/query.floor_model", {}),
    ).catch((x: unknown) => x);
    expect(floorsRefusal(e, FLOORS_TEXT.es)).toBe(FLOORS_TEXT.es.refusals["published_view_only"]);
  });
});

describe("parseFloorModel lee lo que deriva MAE (pruebas/datos/plantas/derivado/esperado.json, v0.14.260)", () => {
  it("sus plantas y sus elementos, tal cual los da kb/query.floor_model", () => {
    const derivado = JSON.parse(
      readFileSync(new URL("../datos/plantas/derivado/esperado.json", import.meta.url), "utf8"),
    ) as { floors: unknown[]; nodes: unknown[] };
    const m = parseFloorModel(derivado);
    expect(m.floors.length).toBe(derivado.floors.length);
    expect(m.floors.length).toBeGreaterThan(0);
    expect(m.nodes.length).toBe(derivado.nodes.length);
  });
});

describe("requestDerivedModel: el mapa derivado, por el servidor (/_/kb/query)", () => {
  /** Un fetch que contesta `cuerpo` con `estado`, y apunta lo que se le pidió. */
  const servidor = (estado: number, cuerpo: unknown) => {
    const pedidas: { url: string; cuerpo: unknown }[] = [];
    return {
      pedidas,
      pedir: (url: string, init: RequestInit) => {
        pedidas.push({
          url,
          cuerpo: JSON.parse(typeof init.body === "string" ? init.body : "null") as unknown,
        });
        return Promise.resolve(new Response(JSON.stringify(cuerpo), { status: estado }));
      },
    };
  };

  it("pide kb/query.floor_model con solo la KB, y da su result", async () => {
    const s = servidor(200, { jsonrpc: "2.0", id: 1, result: { schema: "floor_model/1" } });
    await expect(requestDerivedModel("kb-1", s.pedir)).resolves.toEqual({
      schema: "floor_model/1",
    });
    expect(s.pedidas).toEqual([
      {
        url: "/_/kb/query",
        cuerpo: {
          jsonrpc: "2.0",
          id: 1,
          method: "kb/query.floor_model",
          params: { kb_id: "kb-1" },
        },
      },
    ]);
  });

  it("la negativa de MAE: su kind (solo si es un identificador) y su mensaje", async () => {
    const porque = "no type in this KB declares :MAP: in";
    const s = servidor(200, {
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32602, message: porque, data: { kind: "invalid_params", param: "kb_id" } },
    });
    await expect(requestDerivedModel("kb-1", s.pedir)).rejects.toMatchObject({
      name: "ErrorDeLectura",
      kind: "invalid_params",
      message: porque,
    });
    const raro = servidor(200, {
      jsonrpc: "2.0",
      id: 1,
      error: { message: "x", data: { kind: "<b>no</b>" } },
    });
    const e = await requestDerivedModel("kb-1", raro.pedir).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErrorDeLectura);
    expect((e as ErrorDeLectura).kind).toBeUndefined();
  });

  it("la negativa del servidor (sin JSON-RPC): por su estado, como ErrorDeLectura", async () => {
    const s = servidor(403, {});
    await expect(requestDerivedModel("kb-1", s.pedir)).rejects.toMatchObject({
      name: "ErrorDeLectura",
      kind: "http_403",
    });
  });

  it("una respuesta sin result ni error: un mapa que no se lee", async () => {
    const s = servidor(200, { jsonrpc: "2.0", id: 1 });
    await expect(requestDerivedModel("kb-1", s.pedir)).rejects.toBeInstanceOf(InvalidFloorModel);
  });
});

describe("floorsRefusal: solo los kinds que tienen texto", () => {
  it("un kind que es una propiedad de Object («constructor», «toString») se dice como kind, nunca como texto", () => {
    for (const kind of ["constructor", "tostring", "valueof", "hasownproperty"]) {
      expect(floorsRefusal(new ErrorDeLectura("x", kind), FLOORS_TEXT.es)).toBe(
        FLOORS_TEXT.es.readFailed(kind),
      );
    }
    expect(floorsRefusal(new ErrorDeLectura("x", "constructor"), FLOORS_TEXT.en)).toBe(
      FLOORS_TEXT.en.readFailed("constructor"),
    );
  });
});
