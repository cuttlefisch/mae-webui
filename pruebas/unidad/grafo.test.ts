// SPDX-License-Identifier: GPL-3.0-or-later
// El grafo de la KB y los retroenlaces (src/editor/grafo.ts): los slugs, los enlaces que se quedan y
// los que no, los avisos, las respuestas que no tienen forma, y cuándo se vuelve a leer.
import { describe, expect, it } from "vitest";
import {
  backlinksOf,
  BACKLINKS_SHOWN,
  foldersOf,
  graphData,
  graphLocale,
  GraphSource,
  sameIds,
  shownBacklinks,
  slugCandidate,
  slugMap,
  type GraphState,
} from "../../src/editor/grafo.ts";
import type { NodoDelIndice } from "../../src/editor/mensajes.ts";
import { ErrorDeLectura } from "../../src/editor/pestana.ts";
import {
  graphCurrent,
  graphNotice,
  graphReadFailure,
  INDEX_CURRENT,
} from "../../src/editor/vista-derecha.ts";
import { RIGHT_TEXT } from "../../src/editor/textos-derecha.ts";

const nodo = (id: string, titulo = id, etiquetas: string[] = []): NodoDelIndice => ({
  id,
  titulo,
  alias: [],
  etiquetas,
});
const respuesta = (edges: unknown, extra: Record<string, unknown> = {}) => ({
  kb_id: "kb1",
  encryption: "none",
  nodes: [],
  edges,
  edges_truncated: false,
  ...extra,
});

describe("los slugs", () => {
  it("«prefijo:resto» pasa a «prefijo/resto»; lo demás, tal cual", () => {
    expect(slugCandidate("hub:start-here")).toBe("hub/start-here");
    expect(slugCandidate("atom:a:b")).toBe("atom/a:b");
    expect(slugCandidate("5e1ec70a-0000-4000-8000-000000000001")).toBe(
      "5e1ec70a-0000-4000-8000-000000000001",
    );
    expect(slugCandidate(":sin-prefijo")).toBe(":sin-prefijo");
    expect(slugCandidate("sin-resto:")).toBe("sin-resto:");
    expect(slugCandidate("con espacio:x")).toBe("con espacio:x");
  });

  it("de ida y vuelta, sin choques: el segundo que querría el mismo slug se queda con su id", () => {
    const ids = ["hub:a", "hub/a", "x"];
    const { bySlug, byId } = slugMap(ids);
    // Por orden de id: «hub/a» < «hub:a» («/» antes que «:»), así que «hub/a» se lo queda.
    expect(byId.get("hub/a")).toBe("hub/a");
    expect(byId.get("hub:a")).toBe("hub:a");
    expect(byId.get("x")).toBe("x");
    for (const id of ids) expect(bySlug.get(byId.get(id) ?? "")).toBe(id);
    expect(new Set(byId.values()).size).toBe(ids.length);
  });

  it("el resultado no depende del orden del índice", () => {
    const ids = ["a:b", "a/b", "a/b~2", "c:d"];
    const uno = slugMap(ids);
    const otro = slugMap([...ids].reverse());
    expect([...uno.byId.entries()].sort()).toEqual([...otro.byId.entries()].sort());
    const slugs = [...uno.byId.values()];
    expect(new Set(slugs).size).toBe(ids.length);
    for (const id of ids) expect(uno.bySlug.get(uno.byId.get(id) ?? "")).toBe(id);
  });

  it("muchos ids que chocan: todos distintos y todos de vuelta", () => {
    const ids = ["p:q", "p/q", "p/q~2", "p/q~3", "p:q~2", "q", "r:s:t", "r/s:t"];
    const { bySlug, byId } = slugMap(ids);
    expect(new Set(byId.values()).size).toBe(ids.length);
    for (const id of ids) expect(bySlug.get(byId.get(id) ?? "")).toBe(id);
  });
});

describe("las carpetas del grafo, las del explorador", () => {
  const conTipo = (id: string, tipo?: string): NodoDelIndice => ({
    ...nodo(id),
    ...(tipo === undefined ? {} : { tipo }),
  });
  const grouping = {
    folderOf: (n: NodoDelIndice) =>
      n.tipo === undefined ? undefined : `${n.tipo.charAt(0).toUpperCase()}${n.tipo.slice(1)}s`,
    otherFolder: "Other pages",
  };
  const u1 = "00000000-0000-4000-8000-000000000001";
  const u2 = "00000000-0000-4000-8000-000000000002";
  const u3 = "00000000-0000-4000-8000-000000000003";

  it("sin prefijo, «carpeta/id»; con prefijo, el prefijo manda; «index» y lo sin carpeta, tal cual", () => {
    expect(slugCandidate(u1, "Procedures")).toBe(`Procedures/${u1}`);
    expect(slugCandidate("hub:a", "Procedures")).toBe("hub/a");
    expect(slugCandidate("index", "Other pages")).toBe("index");
    expect(slugCandidate(u1)).toBe(u1);
    expect(slugCandidate(u1, "a/b")).toBe(`a-b/${u1}`);
  });

  it("como el explorador: el tipo da la carpeta; sin él, «Other pages» si hay otras, y si no, ninguna", () => {
    const f = foldersOf([conTipo(u1, "procedure"), conTipo(u2)], grouping);
    expect(f.get(u1)).toBe("Procedures");
    expect(f.get(u2)).toBe("Other pages");
    expect(foldersOf([conTipo(u1), conTipo(u2)], grouping).size).toBe(0);
    expect(foldersOf([conTipo(u1, "procedure")], undefined).size).toBe(0);
  });

  it("una KB de UUID con tipos: varios grupos (antes, uno solo), de ida y vuelta, con sus enlaces", () => {
    const index = [conTipo(u1, "procedure"), conTipo(u2, "diagram"), conTipo(u3)];
    const answer = respuesta([
      [u1, u2],
      [u3, u1],
    ]);
    const grupos = (b: ReturnType<typeof graphData>) =>
      new Set(Object.keys(b.data).map((k) => (k.includes("/") ? k.split("/")[0] : "")));
    // Sin agrupar, como hasta ahora: todo en un mismo grupo (el anillo único que se veía).
    expect([...grupos(graphData(index, answer))]).toEqual([""]);
    const b = graphData(index, answer, grouping);
    expect([...grupos(b)].sort()).toEqual(["Diagrams", "Other pages", "Procedures"]);
    for (const n of index) expect(b.idOf(b.slugOf(n.id))).toBe(n.id);
    expect(b.data[b.slugOf(u1)]?.links).toEqual([b.slugOf(u2)]);
    expect(b.data[b.slugOf(u3)]?.links).toEqual([b.slugOf(u1)]);
  });
});

describe("graphData", () => {
  const indice = [
    nodo("hub:inicio", "Inicio", ["hub"]),
    nodo("atom:uno", "Uno"),
    nodo("plain", ""),
  ];

  it("una entrada por página, con su título (o su id) y sus etiquetas; los enlaces, en slugs", () => {
    const g = graphData(
      indice,
      respuesta([
        ["hub:inicio", "atom:uno"],
        ["atom:uno", "plain"],
      ]),
    );
    expect(g.invalid).toBe(false);
    expect(g.noLinks).toBe(false);
    expect(g.truncated).toBe(false);
    expect(g.data).toEqual({
      "hub/inicio": { slug: "hub/inicio", title: "Inicio", links: ["atom/uno"], tags: ["hub"] },
      "atom/uno": { slug: "atom/uno", title: "Uno", links: ["plain"] },
      plain: { slug: "plain", title: "plain", links: [] },
    });
    expect(g.idOf("hub/inicio")).toBe("hub:inicio");
    expect(g.slugOf("atom:uno")).toBe("atom/uno");
    expect(g.idOf("no/esta")).toBeUndefined();
  });

  it("la arista de MAE 0.14.260 ([origen, destino, rel, origin], #1119), como un par", () => {
    const g = graphData(
      indice,
      respuesta([
        ["hub:inicio", "atom:uno", "links-to", "body"],
        ["atom:uno", "plain", "part-of", "property"],
      ]),
    );
    expect(g.data["hub/inicio"]?.links).toEqual(["atom/uno"]);
    expect(g.data["atom/uno"]?.links).toEqual(["plain"]);
  });

  it("fuera: lo roto o de otra KB (a un lado o al otro), a sí misma, repetido y lo que no es un par de textos", () => {
    const g = graphData(
      indice,
      respuesta([
        ["hub:inicio", "atom:uno"],
        ["hub:inicio", "atom:uno"],
        ["hub:inicio", "hub:inicio"],
        ["hub:inicio", "otra-kb:x"],
        ["fuera", "atom:uno"],
        ["hub:inicio"],
        ["hub:inicio", "plain", "x"],
        ["hub:inicio", "plain", 3, "body"],
        ["hub:inicio", "plain", "links-to", null],
        ["hub:inicio", "plain", "links-to", "body", "x"],
        ["hub:inicio", 3],
        "hub:inicio->plain",
        null,
      ]),
    );
    expect(g.data["hub/inicio"]?.links).toEqual(["atom/uno"]);
    expect(g.data["atom/uno"]?.links).toEqual([]);
    expect(g.data["plain"]?.links).toEqual([]);
  });

  it("truncada: lo dice (edges_truncated), y lo que llegó se enseña", () => {
    const g = graphData(indice, respuesta([["atom:uno", "plain"]], { edges_truncated: true }));
    expect(g.truncated).toBe(true);
    expect(g.noLinks).toBe(false);
    expect(g.data["atom/uno"]?.links).toEqual(["plain"]);
    expect(graphNotice(g, RIGHT_TEXT.en)).toBe(RIGHT_TEXT.en.truncated);
  });

  it("cifrada de extremo a extremo: sin enlaces, aunque los trajera; y lo dice", () => {
    const g = graphData(indice, respuesta([["atom:uno", "plain"]], { encryption: "e2e" }));
    expect(g.encrypted).toBe(true);
    expect(g.noLinks).toBe(true);
    expect(g.invalid).toBe(false);
    expect(Object.values(g.data).every((e) => e.links.length === 0)).toBe(true);
    expect(Object.keys(g.data)).toHaveLength(3);
    expect(graphNotice(g, RIGHT_TEXT.en)).toBe(RIGHT_TEXT.en.encrypted);
  });

  it("sin el campo edges: sin enlaces (noLinks), no cifrada", () => {
    const resto: Record<string, unknown> = respuesta([]);
    delete resto["edges"];
    const g = graphData(indice, resto);
    expect(g.noLinks).toBe(true);
    expect(g.encrypted).toBe(false);
    expect(g.invalid).toBe(false);
    expect(graphNotice(g, RIGHT_TEXT.en)).toBe(RIGHT_TEXT.en.noLinks);
  });

  it("lo que no es una respuesta no lanza: datos vacíos e invalid", () => {
    for (const basura of [
      null,
      undefined,
      "x",
      42,
      [],
      [["a", "b"]],
      { edges: "a->b" },
      { edges: {} },
    ]) {
      const g = graphData(indice, basura);
      expect(g.invalid, JSON.stringify(basura)).toBe(true);
      expect(g.data, JSON.stringify(basura)).toEqual({});
      expect(graphNotice(g, RIGHT_TEXT.en)).toBe(RIGHT_TEXT.en.readFailed("kb/query.graph"));
    }
  });

  it("un índice sin páginas y un nodo «__proto__»: claves propias, sin tocar el prototipo", () => {
    expect(graphData([], respuesta([])).data).toEqual({});
    const g = graphData([nodo("__proto__", "Proto"), nodo("b")], respuesta([["b", "__proto__"]]));
    expect(Object.keys(g.data).sort()).toEqual(["__proto__", "b"]);
    expect(Object.getPrototypeOf(g.data)).toBe(Object.prototype);
    expect(g.data["b"]?.links).toEqual(["__proto__"]);
  });

  it("los enlaces apuntan al slug de cada página también cuando hubo choque", () => {
    const g = graphData(
      [nodo("hub:a", "Dos puntos"), nodo("hub/a", "Barra"), nodo("z")],
      respuesta([
        ["z", "hub:a"],
        ["z", "hub/a"],
      ]),
    );
    expect(g.data["z"]?.links.map((s) => g.idOf(s)).sort()).toEqual(["hub/a", "hub:a"]);
  });
});

describe("backlinksOf", () => {
  it("las que enlazan aquí, por título (y a igual título, por slug); ella misma no", () => {
    const g = graphData(
      [
        nodo("t", "Destino"),
        nodo("b", "beta"),
        nodo("a", "Alfa"),
        nodo("c2", "Gamma"),
        nodo("c1", "Gamma"),
        nodo("n", "Nada"),
      ],
      respuesta([
        ["b", "t"],
        ["a", "t"],
        ["c2", "t"],
        ["c1", "t"],
        ["t", "n"],
      ]),
    );
    expect(backlinksOf(g.data, "t").map((e) => e.slug)).toEqual(["a", "b", "c1", "c2"]);
    expect(backlinksOf(g.data, "n").map((e) => e.slug)).toEqual(["t"]);
    expect(backlinksOf(g.data, "a")).toEqual([]);
  });

  it("con más de 20, se ven 20 y «Show all (N)»; pedidos todos, todos", () => {
    const items = Array.from({ length: 25 }, (_, i) => i);
    expect(BACKLINKS_SHOWN).toBe(20);
    expect(shownBacklinks(items, false)).toEqual({ shown: items.slice(0, 20), capped: true });
    expect(shownBacklinks(items, true)).toEqual({ shown: items, capped: true });
    expect(shownBacklinks(items.slice(0, 20), false)).toEqual({
      shown: items.slice(0, 20),
      capped: false,
    });
    expect(RIGHT_TEXT.en.showAll(25)).toBe("Show all (25)");
  });
});

describe("lo que se dice", () => {
  it("el idioma del paquete, del de la interfaz", () => {
    expect(graphLocale("en")).toBe("en-US");
    expect(graphLocale("es")).toBe("es-ES");
  });
  it("si no se pudo leer: el kind de MAE, o su mensaje", () => {
    expect(graphReadFailure(new ErrorDeLectura("x", "not_member"), RIGHT_TEXT.en)).toBe(
      RIGHT_TEXT.en.readFailed("not_member"),
    );
    expect(graphReadFailure(new Error("sin  conexión\ncon MAE"), RIGHT_TEXT.es)).toBe(
      RIGHT_TEXT.es.readFailed("sin conexión con MAE"),
    );
  });
});

describe("la página actual del grafo", () => {
  it("en una página, su slug; en el índice, «index»: la portada de la KB si la tiene, y si no, ninguna", () => {
    const conPortada = graphData([nodo("index", "Inicio"), nodo("hub:a")], respuesta([]));
    expect(graphCurrent("hub:a", conPortada)).toBe("hub/a");
    expect(graphCurrent(undefined, conPortada)).toBe(INDEX_CURRENT);
    // Con una página de id «index», el índice la marca, como la portada del sitio de Quartz.
    expect(Object.keys(conPortada.data)).toContain(INDEX_CURRENT);
    // Sin ella, el índice no marca ninguna: ningún slug es «index».
    const sinPortada = graphData([nodo("a"), nodo("hub:index")], respuesta([]));
    expect(graphCurrent(undefined, sinPortada)).toBe(INDEX_CURRENT);
    expect(Object.keys(sinPortada.data)).not.toContain(INDEX_CURRENT);
  });
});

describe("sameIds", () => {
  it("las mismas páginas, aunque cambien los títulos o el orden; una más o una menos, no", () => {
    const ids = new Set(["a", "b"]);
    expect(sameIds(ids, [nodo("b", "B"), nodo("a", "otro")])).toBe(true);
    expect(sameIds(ids, [nodo("a")])).toBe(false);
    expect(sameIds(ids, [nodo("a"), nodo("b"), nodo("c")])).toBe(false);
    expect(sameIds(ids, [nodo("a"), nodo("c")])).toBe(false);
  });
});

/** Un GraphSource con todo de mentira: el índice, la sesión y las lecturas, a mano. */
function fuente() {
  const pedidas: { ok: (v: unknown) => void; mal: (e: unknown) => void }[] = [];
  let alIndice: ((n: readonly NodoDelIndice[]) => void) | undefined;
  let sesion: (() => void) | undefined;
  const estados: GraphState[] = [];
  let soltado = false;
  const s = new GraphSource({
    read: () =>
      new Promise((ok, mal) => {
        pedidas.push({ ok, mal });
      }),
    onIndex: (f) => {
      alIndice = f;
      return () => {
        soltado = true;
      };
    },
    whenSession: (r) => {
      sesion = r;
      return () => {
        sesion = undefined;
      };
    },
    onChange: (e) => estados.push(e),
  });
  const listos = () =>
    estados.flatMap((e) => (e.kind === "ready" ? [Object.keys(e.build.data).sort()] : []));
  return {
    s,
    pedidas,
    estados,
    listos,
    indice: (n: readonly NodoDelIndice[]) => alIndice?.(n),
    haySesion: () => sesion?.(),
    soltado: () => soltado,
  };
}
const tic = () => new Promise((r) => setTimeout(r, 0));

describe("GraphSource: cuándo se lee", () => {
  it("nada hasta que hay sesión; una lectura; con el índice y la respuesta, los datos", async () => {
    const f = fuente();
    f.indice([nodo("a"), nodo("b")]);
    expect(f.pedidas).toHaveLength(0);
    expect(f.estados).toEqual([{ kind: "reading" }]);
    f.haySesion();
    expect(f.pedidas).toHaveLength(1);
    f.pedidas[0]?.ok(respuesta([["a", "b"]]));
    await tic();
    expect(f.listos()).toEqual([["a", "b"]]);
  });

  it("cambian los títulos: los datos otra vez, sin volver a leer", async () => {
    const f = fuente();
    f.indice([nodo("a", "A"), nodo("b", "B")]);
    f.haySesion();
    f.pedidas[0]?.ok(respuesta([["a", "b"]]));
    await tic();
    f.indice([nodo("a", "A bis"), nodo("b", "B")]);
    expect(f.pedidas).toHaveLength(1);
    const ultimo = f.estados.at(-1);
    expect(ultimo?.kind === "ready" ? ultimo.build.data["a"]?.title : undefined).toBe("A bis");
  });

  it("cambian las páginas (una nueva): otra lectura, una a la vez; y otra si cambiaron mientras", async () => {
    const f = fuente();
    f.indice([nodo("a")]);
    f.haySesion();
    f.pedidas[0]?.ok(respuesta([]));
    await tic();
    f.indice([nodo("a"), nodo("b")]);
    expect(f.pedidas).toHaveLength(2);
    // Mientras se lee, otra más: no se pide otra a la vez.
    f.indice([nodo("a"), nodo("b"), nodo("c")]);
    expect(f.pedidas).toHaveLength(2);
    f.pedidas[1]?.ok(respuesta([["a", "b"]]));
    await tic();
    // La que llegó era de [a, b]; el índice ya tiene c: otra.
    expect(f.pedidas).toHaveLength(3);
    f.pedidas[2]?.ok(respuesta([["c", "a"]]));
    await tic();
    expect(f.pedidas).toHaveLength(3);
    const ultimo = f.estados.at(-1);
    expect(ultimo?.kind === "ready" ? ultimo.build.data["c"]?.links : undefined).toEqual(["a"]);
  });

  it("la respuesta antes que el índice: los datos al llegar el índice, sin otra lectura", async () => {
    const f = fuente();
    f.haySesion();
    f.pedidas[0]?.ok(respuesta([["a", "b"]]));
    await tic();
    expect(f.listos()).toEqual([]);
    f.indice([nodo("a"), nodo("b")]);
    expect(f.listos()).toEqual([["a", "b"]]);
    expect(f.pedidas).toHaveLength(1);
  });

  it("la primera lectura falla: se dice; una de después que falla deja los datos de antes", async () => {
    const f = fuente();
    f.indice([nodo("a")]);
    f.haySesion();
    f.pedidas[0]?.mal(new ErrorDeLectura("no", "not_member"));
    await tic();
    expect(f.estados.at(-1)?.kind).toBe("failed");

    const g = fuente();
    g.indice([nodo("a")]);
    g.haySesion();
    g.pedidas[0]?.ok(respuesta([]));
    await tic();
    g.indice([nodo("a"), nodo("b")]);
    g.pedidas[1]?.mal(new Error("sin conexión"));
    await tic();
    expect(g.estados.some((e) => e.kind === "failed")).toBe(false);
    expect(g.s.current()).toBeDefined();
  });

  it("destruida: suelta el índice y la espera de la sesión; lo que llegue después no se pinta", async () => {
    const f = fuente();
    f.indice([nodo("a")]);
    f.haySesion();
    f.s.destroy();
    expect(f.soltado()).toBe(true);
    f.pedidas[0]?.ok(respuesta([]));
    await tic();
    expect(f.listos()).toEqual([]);

    const g = fuente();
    g.s.destroy();
    g.haySesion();
    expect(g.pedidas).toHaveLength(0);
  });
});
