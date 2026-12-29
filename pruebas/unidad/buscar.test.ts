// SPDX-License-Identifier: GPL-3.0-or-later
// El buscador de texto de la KB (src/editor/buscar.ts) y el modo lector (src/editor/modo-lector.ts): lo
// puro. El trozo en texto y resaltados, la calma y las respuestas viejas, el teclado y el atajo, lo que
// se recuerda por pestaña, y el catálogo (textos-buscar.ts) en los dos idiomas.
import { describe, expect, it } from "vitest";
import {
  cleanExcerpt,
  closesOnClick,
  highlightPieces,
  hitSnippetPieces,
  isSearchShortcut,
  queryTerms,
  parseSearchAnswer,
  SEARCH_MIN_CHARS,
  SEARCH_SETTLE_MS,
  searchFailure,
  searchKey,
  Searcher,
  searchReader,
  snippetPieces,
  type Piece,
  type SearchState,
} from "../../src/editor/buscar.ts";
import { READER_KEY, readerRemembered, rememberReader } from "../../src/editor/modo-lector.ts";
import { SEARCH_TEXT } from "../../src/editor/textos-buscar.ts";
import { ficherosRevision } from "../comun/datos-revisiones.ts";

const t = SEARCH_TEXT.en;
const marks = (ps: Piece[]) => ps.filter((p) => p.mark).map((p) => p.text);
const joined = (ps: Piece[]) => ps.map((p) => p.text).join("");

describe("el resaltado: el texto en trozos, con lo buscado marcado", () => {
  it("cada aparición, sin mayúsculas; el texto entero se conserva", () => {
    const ps = highlightPieces("La Política nueva y la política de claves", "política");
    expect(marks(ps)).toEqual(["Política", "política"]);
    expect(joined(ps)).toBe("La Política nueva y la política de claves");
    expect(ps[0]).toEqual({ text: "La ", mark: false });
  });
  it("cada palabra por su lado; una frase entre comillas, entera", () => {
    expect(marks(highlightPieces("copia de seguridad y copia diaria", "diaria copia"))).toEqual([
      "copia",
      "copia",
      "diaria",
    ]);
    expect(marks(highlightPieces("copia de seguridad y copia diaria", '"copia de"'))).toEqual([
      "copia de",
    ]);
  });
  it("sin acentos y la «ñ» como «n», como MAE: «arbol» es «árbol»", () => {
    expect(marks(highlightPieces("el árbol", "arbol"))).toEqual(["árbol"]);
    expect(marks(highlightPieces("el ARBOL", "árbol"))).toEqual(["ARBOL"]);
    expect(marks(highlightPieces("la Peña", "pena"))).toEqual(["Peña"]);
  });
  it("una marca que no se compone va con su letra: el resaltado la lleva", () => {
    // «q» + diéresis combinante no tiene forma compuesta (NFC la deja en dos).
    const ps = highlightPieces("aq\u0308b", "q");
    expect(marks(ps)).toEqual(["q\u0308"]);
    expect(joined(ps)).toBe("aq\u0308b");
  });
  it("una #etiqueta no se resalta (no es texto de la página)", () => {
    expect(marks(highlightPieces("la ruta y #ruta", "#ruta"))).toEqual([]);
    expect(queryTerms('#ruta  "Árbol   genealógico" Copia copia')).toEqual([
      "arbol genealogico",
      "copia",
    ]);
    expect(queryTerms('  ""  # ')).toEqual([]);
  });
  it("plegado como MAE: «ß» y «SS», compuesto y descompuesto (NFC)", () => {
    expect(marks(highlightPieces("Straße", "STRASSE"))).toEqual(["Straße"]);
    expect(marks(highlightPieces("Cafe\u0301 solo", "café"))).toEqual(["Café"]);
  });
  it("apariciones que se tocan o se pisan, un solo resaltado; ninguna vacía", () => {
    const ps = highlightPieces("aaaa", "aa");
    expect(ps).toEqual([{ text: "aaaa", mark: true }]);
    expect(highlightPieces("abc", "  ")).toEqual([{ text: "abc", mark: false }]);
    expect(highlightPieces("", "x")).toEqual([]);
  });
  it("un carácter fuera del plano básico no se parte", () => {
    const ps = highlightPieces("nota 𝄞 clave", '"𝄞 cl"');
    expect(marks(ps)).toEqual(["𝄞 cl"]);
    expect(joined(ps)).toBe("nota 𝄞 clave");
  });
  it("un título hostil es texto: lo que parece marcado sale tal cual, en un trozo", () => {
    const ps = highlightPieces("<img src=x onerror=alert(1)>", "img");
    expect(joined(ps)).toBe("<img src=x onerror=alert(1)>");
    expect(marks(ps)).toEqual(["img"]);
  });
});

describe("el trozo: el principio del cuerpo, como se lee", () => {
  it("sin el cajón de propiedades, sin líneas #+, sin estrellas, con el texto de los enlaces", () => {
    const raw =
      ":PROPERTIES:\n:ID: abc\n:END:\n#+title: Copias\n* Objeto\nVer [[id:pol][la política]] y [[otra]].";
    expect(cleanExcerpt(raw)).toBe("Objeto Ver la política y otra.");
  });
  it("un cajón que el corte de MAE dejó abierto se quita hasta el final", () => {
    expect(cleanExcerpt("Antes\n:PROPERTIES:\n:ID: ab")).toBe("Antes");
  });
  it("si MAE lo cortó (200 caracteres), termina en «…»", () => {
    const largo = "palabra ".repeat(30).slice(0, 200);
    expect(cleanExcerpt(largo).endsWith("…")).toBe(true);
    expect(cleanExcerpt("corto").endsWith("…")).toBe(false);
  });
  it("lo buscado cerca del principio: el trozo empieza por el principio", () => {
    const ps = snippetPieces("Las copias se hacen cada noche.", "copias");
    expect(joined(ps)).toBe("Las copias se hacen cada noche.");
    expect(marks(ps)).toEqual(["copias"]);
  });
  it("lo buscado lejos: el trozo empieza un poco antes, por un blanco, con «…»", () => {
    const texto = `${"relleno ".repeat(12)}aquí está la clave buscada y sigue`;
    const ps = snippetPieces(texto, "clave", 20);
    const s = joined(ps);
    expect(s.startsWith("…")).toBe(true);
    expect(s).toContain("aquí está la clave");
    expect(s.length).toBeLessThan(texto.length);
    expect(marks(ps)).toEqual(["clave"]);
    // Empieza en una palabra entera.
    expect(s.slice(1)).toMatch(/^[a-zí]+ /);
  });
  it("con el resaltado de MAE: su trozo tal cual, su coincidencia y las demás palabras marcadas", () => {
    const hit = {
      id: "b",
      title: "Notas",
      excerpt: "…Relleno. needle-word y notas al final.",
      highlight: { before: "…Relleno. ", match: "needle-word", after: " y notas al final." },
    };
    const ps = hitSnippetPieces(hit, "needle-word notas");
    expect(joined(ps)).toBe(hit.excerpt);
    expect(marks(ps)).toEqual(["needle-word", "notas"]);
    // El trozo de MAE ya es texto plano: no se limpia ni se recorta otra vez.
    const org = { id: "c", title: "c", excerpt: "* [[x]] :END: y", highlight: null };
    expect(joined(hitSnippetPieces(org, "zz"))).toBe("* [[x]] :END: y");
  });
  it("el resaltado de MAE pegado a otra palabra buscada: un solo resaltado", () => {
    const hit = {
      id: "b",
      title: "b",
      excerpt: "uno dos tres",
      highlight: { before: "uno ", match: "dos", after: " tres" },
    };
    expect(marks(hitSnippetPieces(hit, '"dos tres"'))).toEqual(["dos tres"]);
  });
  it("de un demonio de antes (sin `highlight`): el trozo crudo se limpia como siempre", () => {
    const hit = { id: "d", title: "d", excerpt: ":PROPERTIES:\n:ID: d\n:END:\nLas copias." };
    expect(joined(hitSnippetPieces(hit, "copias"))).toBe("Las copias.");
  });
  it("lo buscado solo en el título (no en el trozo): el principio, sin resaltar", () => {
    const ps = snippetPieces("Un cuerpo sin la palabra.", "inexistente");
    expect(marks(ps)).toEqual([]);
    expect(joined(ps)).toBe("Un cuerpo sin la palabra.");
  });
});

describe("la respuesta de kb/query.search", () => {
  it("la forma de MAE: sus resultados, lo mirado y si paró por su tope", () => {
    expect(
      parseSearchAnswer({
        kb_id: "k",
        results: [{ id: "n1", title: "Uno", excerpt: "uno" }],
        scanned: 500,
        total: 1600,
        truncated: true,
      }),
    ).toEqual({
      hits: [{ id: "n1", title: "Uno", excerpt: "uno" }],
      matched: null,
      nextOffset: null,
      scanned: 500,
      total: 1600,
      truncated: true,
      published: false,
      unavailable: 0,
    });
  });
  it("la búsqueda por palabras (MAE, PR 1237): cuántas coinciden, la página siguiente, el resaltado", () => {
    const a = parseSearchAnswer({
      matched: 3,
      next_offset: 1,
      results: [
        { id: "a", title: "Árbol", excerpt: "Raíz.", highlight: null },
        {
          id: "b",
          title: "Notas",
          excerpt: "Un árbol genealógico.",
          highlight: { before: "Un ", match: "árbol", after: " genealógico." },
        },
      ],
      scanned: 5,
      total: 5,
      truncated: false,
    });
    expect(a?.matched).toBe(3);
    expect(a?.nextOffset).toBe(1);
    expect(a?.hits.map((h) => h.highlight)).toEqual([
      null,
      { before: "Un ", match: "árbol", after: " genealógico." },
    ]);
  });
  it("un resaltado que no casa con su trozo, o mal formado, no se pinta (null); sin la clave, el de antes", () => {
    const hl = (highlight: unknown) =>
      parseSearchAnswer({ results: [{ id: "x", title: "x", excerpt: "abc", highlight }] })?.hits[0]
        ?.highlight;
    expect(hl({ before: "a", match: "X", after: "c" })).toBeNull();
    expect(hl({ before: "abc", match: "", after: "" })).toBeNull();
    expect(hl({ before: "a", match: 1, after: "c" })).toBeNull();
    expect(hl("abc")).toBeNull();
    expect(hl({ before: "a", match: "b", after: "c" })).toEqual({
      before: "a",
      match: "b",
      after: "c",
    });
    expect(
      parseSearchAnswer({ results: [{ id: "x", title: "x", excerpt: "abc" }] })?.hits[0],
    ).not.toHaveProperty("highlight");
  });
  it("una página siguiente o una cuenta que no son un entero ≥ 0: null (no hay «más»)", () => {
    for (const v of [-1, 1.5, "2", Number.NaN, null, undefined]) {
      const a = parseSearchAnswer({ results: [], next_offset: v, matched: v });
      expect(a?.nextOffset, String(v)).toBeNull();
      expect(a?.matched, String(v)).toBeNull();
    }
  });
  it("un resultado sin id se deja; sin título, el id; sin trozo, vacío", () => {
    expect(
      parseSearchAnswer({ results: [{ title: "x" }, { id: "n2", title: " " }, 7, null] })?.hits,
    ).toEqual([{ id: "n2", title: "n2", excerpt: "" }]);
  });
  it("lo que no es una búsqueda: undefined", () => {
    expect(parseSearchAnswer(null)).toBeUndefined();
    expect(parseSearchAnswer({ results: "no" })).toBeUndefined();
    expect(parseSearchAnswer("x")).toBeUndefined();
  });
  it("lo que se dice si falla: la negativa de MAE por su kind, o su mensaje", () => {
    expect(searchFailure({ kind: "e2e_unsupported", message: "x" }, t)).toBe(
      t.refusals["e2e_unsupported"],
    );
    expect(searchFailure(new Error("sin conexión"), t)).toBe(t.failed("sin conexión"));
    expect(searchFailure(undefined, t)).toBe(t.failed(""));
  });
});

/** Relojes a mano: el rato pasa cuando la prueba dice. */
function relojes() {
  let ahora = 0;
  let siguiente = 1;
  const pendientes = new Map<number, { cuando: number; f: () => void }>();
  return {
    timers: {
      setTimeout: ((f: () => void, ms: number) => {
        const id = siguiente++;
        pendientes.set(id, { cuando: ahora + ms, f });
        return id;
      }) as unknown as typeof setTimeout,
      clearTimeout: ((id: number) => {
        pendientes.delete(id);
      }) as unknown as typeof clearTimeout,
    },
    pasar(ms: number) {
      ahora += ms;
      for (const [id, p] of [...pendientes]) {
        if (p.cuando > ahora) continue;
        pendientes.delete(id);
        p.f();
      }
    },
  };
}

/** Un demonio a mano: cada lectura espera hasta que la prueba la contesta. */
function lecturas() {
  const pedidas: {
    query: string;
    offset?: number;
    ok: (r: unknown) => void;
    mal: (e: unknown) => void;
  }[] = [];
  return {
    pedidas,
    read: (query: string, offset?: number) =>
      new Promise<unknown>((ok, mal) => {
        pedidas.push(offset === undefined ? { query, ok, mal } : { query, offset, ok, mal });
      }),
  };
}

const respuesta = (ids: string[]) => ({
  results: ids.map((id) => ({ id, title: id, excerpt: "" })),
  scanned: ids.length,
  total: ids.length,
  truncated: false,
});

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("la búsqueda en la vista publicada (MAE v0.14.299, query_search_published.json)", () => {
  type Obj = Record<string, unknown>;
  const F = ficherosRevision().get("query_search_published.json") as Obj;
  const ejemplos = (F["examples"] as Obj[]).filter(
    (e) => (e["request"] as Obj)["method"] === "kb/query.search",
  );
  const resultado = (nombre: string): Obj => {
    const e = ejemplos.find((x) => x["name"] === nombre);
    if (e === undefined) throw new Error(`falta el ejemplo «${nombre}»`);
    return (e["response"] as Obj)["result"] as Obj;
  };
  const LECTOR = "a reader searches the published view";
  const SIN_REVISION = "view published on a KB with review off: the working search's answer";
  const TOPE = "the scan cap ends the scan, and one frozen source fails verification";

  it("los ejemplos de búsqueda de MAE son estos tres, y cada uno se lee", () => {
    expect(ejemplos.map((e) => e["name"])).toEqual([LECTOR, SIN_REVISION, TOPE]);
    for (const e of ejemplos)
      expect(parseSearchAnswer((e["response"] as Obj)["result"])).toBeDefined();
  });
  it("quien solo lee: de la vista publicada, cada resultado con el código y el número de su revisión", () => {
    expect(parseSearchAnswer(resultado(LECTOR))).toEqual({
      hits: [
        {
          id: "1d0c4a2e-6b7f-4e18-9a3c-2f5d6e7a8b91",
          title: "Purchasing procedure",
          excerpt: "Registering a new supplier and raising an order.",
          highlight: {
            before: "Registering a new ",
            match: "supplier",
            after: " and raising an order.",
          },
          revision: { docCode: "PRO-1", rev: 2 },
        },
      ],
      matched: 1,
      nextOffset: null,
      scanned: 4,
      total: 4,
      truncated: false,
      published: true,
      unavailable: 0,
    });
  });
  it("sin revisión en la KB: la respuesta de siempre, sin vista ni revisión", () => {
    const a = parseSearchAnswer(resultado(SIN_REVISION));
    expect(a?.published).toBe(false);
    expect(a?.hits.map((h) => h.revision)).toEqual([undefined]);
  });
  it("el tope y lo que no se pudo leer se cuentan", () => {
    const a = parseSearchAnswer(resultado(TOPE));
    expect(a).toMatchObject({ truncated: true, scanned: 500, total: 812, unavailable: 1 });
  });
  it("una revisión en un resultado de la vista de trabajo no se toma (no es la vista publicada)", () => {
    const r = structuredClone(resultado(LECTOR));
    delete r["view"];
    expect(parseSearchAnswer(r)?.hits[0]?.revision).toBeUndefined();
  });
  it("de la vista publicada, un resultado sin su revisión en vigor: no es una búsqueda", () => {
    const sin = structuredClone(resultado(LECTOR));
    delete ((sin["results"] as Obj[])[0] as Obj)["revision"];
    expect(parseSearchAnswer(sin)).toBeUndefined();
    const aprobada = structuredClone(resultado(LECTOR));
    (((aprobada["results"] as Obj[])[0] as Obj)["revision"] as Obj)["state"] = "approved";
    expect(parseSearchAnswer(aprobada)).toBeUndefined();
    const rota = structuredClone(resultado(LECTOR));
    (((rota["results"] as Obj[])[0] as Obj)["revision"] as Obj)["rev"] = -1;
    expect(parseSearchAnswer(rota)).toBeUndefined();
  });
  it("una vista que no es la publicada no se entiende", () => {
    for (const view of ["working", "", null, 1]) {
      const r = { ...resultado(LECTOR), view };
      expect(parseSearchAnswer(r), String(view)).toBeUndefined();
    }
  });
  it("el código y la revisión, y lo que no se pudo leer, en los dos idiomas", () => {
    expect(SEARCH_TEXT.en.revisionTag("PRO-1", 2)).toBe("PRO-1 · rev 2");
    expect(SEARCH_TEXT.es.revisionTag("PRO-1", 2)).toBe("PRO-1 · rev. 2");
    expect(SEARCH_TEXT.en.revisionTag("PRO-1", null)).toBe("PRO-1");
    expect(SEARCH_TEXT.en.unavailable(1)).toMatch(/^1 in-force page /);
    expect(SEARCH_TEXT.es.unavailable(2)).toMatch(/^2 páginas en vigor /);
  });
});

describe("la calma y las respuestas viejas (Searcher)", () => {
  const montar = () => {
    const r = relojes();
    const l = lecturas();
    const estados: SearchState[] = [];
    const s = new Searcher({
      read: l.read,
      text: t,
      timers: r.timers,
      onState: (e) => estados.push(e),
    });
    return { r, l, estados, s };
  };

  it("teclas seguidas: una sola búsqueda, con lo último, pasado el rato", () => {
    const { r, l, s } = montar();
    s.type("co");
    r.pasar(SEARCH_SETTLE_MS - 1);
    s.type("cop");
    r.pasar(SEARCH_SETTLE_MS - 1);
    s.type("copi");
    expect(l.pedidas).toEqual([]);
    r.pasar(SEARCH_SETTLE_MS);
    expect(l.pedidas.map((p) => p.query)).toEqual(["copi"]);
  });

  it(`menos de ${String(SEARCH_MIN_CHARS)} caracteres (sin los blancos): no busca, y el panel se cierra`, () => {
    const { r, l, s, estados } = montar();
    s.type(" c ");
    r.pasar(SEARCH_SETTLE_MS * 2);
    expect(l.pedidas).toEqual([]);
    s.type("𝄞");
    r.pasar(SEARCH_SETTLE_MS * 2);
    expect(l.pedidas).toEqual([]);
    expect(estados.every((e) => e.kind === "closed")).toBe(true);
    s.type("ab");
    r.pasar(SEARCH_SETTLE_MS);
    expect(l.pedidas.map((p) => p.query)).toEqual(["ab"]);
  });

  it("una respuesta vieja que llega después de la nueva no se pinta", async () => {
    const { r, l, s } = montar();
    s.type("pol");
    r.pasar(SEARCH_SETTLE_MS);
    s.type("polí");
    r.pasar(SEARCH_SETTLE_MS);
    expect(l.pedidas.map((p) => p.query)).toEqual(["pol", "polí"]);
    l.pedidas[1]?.ok(respuesta(["nueva"]));
    await settle();
    l.pedidas[0]?.ok(respuesta(["vieja"]));
    await settle();
    expect(s.state).toMatchObject({ kind: "results", query: "polí" });
    expect(s.state.kind === "results" && s.state.answer.hits.map((h) => h.id)).toEqual(["nueva"]);
  });

  it("una respuesta que llega con el buscador ya por debajo del mínimo no abre el panel", async () => {
    const { r, l, s } = montar();
    s.type("pol");
    r.pasar(SEARCH_SETTLE_MS);
    s.type("p");
    l.pedidas[0]?.ok(respuesta(["x"]));
    await settle();
    expect(s.state).toEqual({ kind: "closed" });
  });

  it("un fallo viejo tampoco se pinta; uno de la última, sí, con su porqué", async () => {
    const { r, l, s } = montar();
    s.type("ab");
    r.pasar(SEARCH_SETTLE_MS);
    s.type("abc");
    r.pasar(SEARCH_SETTLE_MS);
    l.pedidas[0]?.mal({ kind: "not_member" });
    await settle();
    expect(s.state.kind).toBe("searching");
    l.pedidas[1]?.mal({ kind: "not_member" });
    await settle();
    expect(s.state).toEqual({ kind: "failed", query: "abc", message: t.refusals["not_member"] });
  });

  it("mientras busca, lo de antes sigue a la vista; lo mismo otra vez no vuelve a buscar, tras un fallo sí", async () => {
    const { r, l, s } = montar();
    s.type("ab");
    r.pasar(SEARCH_SETTLE_MS);
    l.pedidas[0]?.ok(respuesta(["n1"]));
    await settle();
    s.type("abc");
    r.pasar(SEARCH_SETTLE_MS);
    expect(s.state).toMatchObject({ kind: "searching", previous: { hits: [{ id: "n1" }] } });
    l.pedidas[1]?.mal(new Error("x"));
    await settle();
    s.type("abc ");
    r.pasar(SEARCH_SETTLE_MS);
    expect(l.pedidas.map((p) => p.query)).toEqual(["ab", "abc", "abc"]);
    l.pedidas[2]?.ok(respuesta(["n2"]));
    await settle();
    s.type("abc");
    r.pasar(SEARCH_SETTLE_MS);
    expect(l.pedidas).toHaveLength(3);
  });

  it("volver a lo que ya se ve antes de que pase el rato: no busca otra vez", async () => {
    const { r, l, s } = montar();
    s.type("ab");
    r.pasar(SEARCH_SETTLE_MS);
    l.pedidas[0]?.ok(respuesta(["n1"]));
    await settle();
    s.type("abc");
    s.type("ab");
    r.pasar(SEARCH_SETTLE_MS * 2);
    expect(l.pedidas).toHaveLength(1);
    expect(s.state).toMatchObject({ kind: "results", query: "ab" });
  });

  it("una misma tecla dos veces (dos «input» iguales) no pierde la búsqueda", () => {
    const { r, l, s } = montar();
    s.type("abc");
    s.type("abc");
    r.pasar(SEARCH_SETTLE_MS);
    expect(l.pedidas.map((p) => p.query)).toEqual(["abc"]);
  });

  it("flush busca ya; reset tira lo que esté en camino", async () => {
    const { l, s } = montar();
    s.type("ab");
    s.flush();
    expect(l.pedidas.map((p) => p.query)).toEqual(["ab"]);
    s.reset();
    l.pedidas[0]?.ok(respuesta(["n1"]));
    await settle();
    expect(s.state).toEqual({ kind: "closed" });
  });

  it("si leer lanza en vez de rechazar, es un fallo de la búsqueda, no una excepción", async () => {
    const r = relojes();
    const s = new Searcher({
      read: () => {
        throw new Error("roto");
      },
      text: t,
      timers: r.timers,
      onState: () => undefined,
    });
    s.type("ab");
    r.pasar(SEARCH_SETTLE_MS);
    await settle();
    expect(s.state).toEqual({ kind: "failed", query: "ab", message: t.failed("roto") });
  });

  it("una respuesta sin la forma de una búsqueda: falla con lo que se dice", async () => {
    const { r, l, s } = montar();
    s.type("ab");
    r.pasar(SEARCH_SETTLE_MS);
    l.pedidas[0]?.ok({ otra: "cosa" });
    await settle();
    expect(s.state).toEqual({ kind: "failed", query: "ab", message: t.unexpected });
  });
});

describe("la página siguiente: «más» (Searcher.more)", () => {
  const pagina = (ids: string[], next: number | null, matched = 3) => ({
    ...respuesta(ids),
    matched,
    next_offset: next,
  });
  const montar = async (primera: unknown) => {
    const r = relojes();
    const l = lecturas();
    const estados: SearchState[] = [];
    const s = new Searcher({
      read: l.read,
      text: t,
      timers: r.timers,
      onState: (e) => estados.push(e),
    });
    s.type("arbol");
    r.pasar(SEARCH_SETTLE_MS);
    l.pedidas[0]?.ok(primera);
    await settle();
    return { r, l, estados, s };
  };
  const ids = (s: Searcher) =>
    s.state.kind === "results" ? s.state.answer.hits.map((h) => h.id) : [];

  it("la primera página no manda offset; «más» pide desde next_offset y añade detrás, sin repetir", async () => {
    const { l, s } = await montar(pagina(["a", "b"], 2));
    expect(l.pedidas[0]).not.toHaveProperty("offset");
    s.more();
    expect(s.state.kind === "results" && s.state.more).toBe("loading");
    s.more(); // otra vez mientras llega: no pide dos veces
    expect(l.pedidas.map((p) => p.offset)).toEqual([undefined, 2]);
    l.pedidas[1]?.ok(pagina(["b", "c"], null));
    await settle();
    expect(ids(s)).toEqual(["a", "b", "c"]);
    expect(s.state.kind === "results" && s.state.answer.nextOffset).toBeNull();
    expect(s.state.kind === "results" && s.state.more).toBeUndefined();
    s.more(); // la última página: nada más que pedir
    expect(l.pedidas).toHaveLength(2);
  });
  it("si se escribe otra cosa mientras llega, la página se tira", async () => {
    const { r, l, s } = await montar(pagina(["a"], 1));
    s.more();
    s.type("otra cosa");
    r.pasar(SEARCH_SETTLE_MS);
    l.pedidas[1]?.ok(pagina(["viejo"], null));
    await settle();
    // Llegó tarde: no se pinta (se sigue buscando lo nuevo).
    expect(s.state.kind).toBe("searching");
    l.pedidas[2]?.ok(pagina(["nuevo"], null, 1));
    await settle();
    expect(ids(s)).toEqual(["nuevo"]);
  });
  it("si falla, lo de antes se queda y se puede volver a pedir", async () => {
    const { l, s } = await montar(pagina(["a"], 1));
    s.more();
    l.pedidas[1]?.mal(new Error("red"));
    await settle();
    expect(s.state.kind === "results" && s.state.more).toBe("failed");
    expect(ids(s)).toEqual(["a"]);
    s.more();
    l.pedidas[2]?.ok("no es una búsqueda");
    await settle();
    expect(s.state.kind === "results" && s.state.more).toBe("failed");
    s.more();
    l.pedidas[3]?.ok(pagina(["b"], null));
    await settle();
    expect(ids(s)).toEqual(["a", "b"]);
  });
  it("una página que no avanza no da otra «más» (no se pide lo mismo sin fin)", async () => {
    const { l, s } = await montar(pagina(["a"], 1));
    s.more();
    l.pedidas[1]?.ok(pagina(["b"], 1));
    await settle();
    expect(s.state.kind === "results" && s.state.answer.nextOffset).toBeNull();
  });
  it("una página de otra vista (publicada frente a la de trabajo) no se mezcla: falla", async () => {
    const { l, s } = await montar(pagina(["a"], 1));
    s.more();
    l.pedidas[1]?.ok({ ...pagina([], null), view: "published", unavailable: 0 });
    await settle();
    expect(s.state.kind === "results" && s.state.more).toBe("failed");
    expect(ids(s)).toEqual(["a"]);
  });
  it("la cuenta: «n de m» si hay más coincidencias que las vistas", () => {
    expect(SEARCH_TEXT.en.foundOf(20, 57)).toBe("20 of 57 pages");
    expect(SEARCH_TEXT.es.foundOf(20, 57)).toBe("20 de 57 páginas");
  });
});

describe("el teclado en el buscador (searchKey)", () => {
  const abierto = { open: true, active: -1 };
  it("↓ y ↑ eligen, dando la vuelta", () => {
    let s = abierto;
    const seq: number[] = [];
    for (const k of ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp", "ArrowUp"]) {
      const o = searchKey(s, k, 3);
      expect(o.handled).toBe(true);
      s = o.state;
      seq.push(s.active);
    }
    expect(seq).toEqual([0, 1, 2, 0, 2, 1]);
    expect(searchKey(abierto, "ArrowUp", 3).state.active).toBe(2);
  });
  it("sin resultados o cerrado, las flechas no son del panel", () => {
    expect(searchKey(abierto, "ArrowDown", 0)).toEqual({ state: abierto, handled: false });
    const cerrado = { open: false, active: -1 };
    expect(searchKey(cerrado, "ArrowDown", 3).handled).toBe(false);
  });
  it("un elegido que ya no está (menos resultados) vuelve al primero o al último", () => {
    expect(searchKey({ open: true, active: 7 }, "ArrowDown", 3).state.active).toBe(0);
    expect(searchKey({ open: true, active: 7 }, "ArrowUp", 3).state.active).toBe(2);
  });
  it("Intro con un elegido lo abre y cierra el panel; sin elegido, sigue al buscador (la primera del explorador)", () => {
    expect(searchKey({ open: true, active: 1 }, "Enter", 3)).toEqual({
      state: { open: false, active: -1 },
      handled: true,
      follow: { index: 1, newTab: false },
    });
    expect(searchKey(abierto, "Enter", 3)).toEqual({
      state: { open: false, active: -1 },
      handled: false,
    });
    expect(searchKey({ open: true, active: 5 }, "Enter", 3).follow).toBeUndefined();
  });
  it("Ctrl, ⌘ o Mayús + Intro abren el elegido en otra pestaña y el panel se queda con el elegido", () => {
    const sin = { ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };
    for (const mod of ["ctrlKey", "metaKey", "shiftKey"] as const) {
      expect(searchKey({ open: true, active: 2 }, "Enter", 3, { ...sin, [mod]: true })).toEqual({
        state: { open: true, active: 2 },
        handled: true,
        follow: { index: 2, newTab: true },
      });
    }
    // Varios seguidos: tras abrir uno, ↓ y otra vez Ctrl+Intro abren el siguiente.
    const ctrl = { ...sin, ctrlKey: true };
    let s = searchKey({ open: true, active: 0 }, "Enter", 3, ctrl).state;
    s = searchKey(s, "ArrowDown", 3).state;
    expect(searchKey(s, "Enter", 3, ctrl).follow).toEqual({ index: 1, newTab: true });
    // Con Alt es Intro a secas: abre aquí y cierra el panel.
    expect(searchKey({ open: true, active: 1 }, "Enter", 3, { ...ctrl, altKey: true })).toEqual({
      state: { open: false, active: -1 },
      handled: true,
      follow: { index: 1, newTab: false },
    });
    // Sin elegido, con modificadoras, sigue al buscador como Intro.
    expect(searchKey({ open: true, active: -1 }, "Enter", 3, ctrl)).toEqual({
      state: { open: false, active: -1 },
      handled: false,
    });
    expect(searchKey({ open: false, active: 1 }, "Enter", 3, ctrl).handled).toBe(false);
  });
  it("Esc cierra el panel abierto y se queda la tecla; cerrado, sigue (el cajón se cierra)", () => {
    expect(searchKey({ open: true, active: 2 }, "Escape", 3)).toEqual({
      state: { open: false, active: -1 },
      handled: true,
    });
    expect(searchKey({ open: false, active: -1 }, "Escape", 3).handled).toBe(false);
  });
  it("las demás teclas no son del panel", () => {
    expect(searchKey({ open: true, active: 1 }, "a", 3)).toEqual({
      state: { open: true, active: 1 },
      handled: false,
    });
  });
});

describe("un clic en un resultado (closesOnClick)", () => {
  const clic = { button: 0, ctrlKey: false, metaKey: false, shiftKey: false };
  it("a secas, con el botón principal, cierra el panel", () => {
    expect(closesOnClick(clic)).toBe(true);
  });
  it("con Ctrl, ⌘ o Mayús (otra pestaña o ventana) el panel se queda", () => {
    for (const mod of ["ctrlKey", "metaKey", "shiftKey"] as const)
      expect(closesOnClick({ ...clic, [mod]: true })).toBe(false);
  });
  it("con el botón central o el secundario el panel se queda", () => {
    expect(closesOnClick({ ...clic, button: 1 })).toBe(false);
    expect(closesOnClick({ ...clic, button: 2 })).toBe(false);
  });
});

describe("el atajo del buscador", () => {
  const tecla = (o: Partial<Parameters<typeof isSearchShortcut>[0]>) => ({
    key: "k",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    ...o,
  });
  it("Ctrl+K y Cmd+K (también con Bloq Mayús)", () => {
    expect(isSearchShortcut(tecla({ ctrlKey: true }))).toBe(true);
    expect(isSearchShortcut(tecla({ metaKey: true }))).toBe(true);
    expect(isSearchShortcut(tecla({ ctrlKey: true, key: "K" }))).toBe(true);
  });
  it("no: sin modificador, con Alt o Mayús, otra tecla, o si el editor ya la tomó (Ctrl+K es su enlace)", () => {
    expect(isSearchShortcut(tecla({}))).toBe(false);
    expect(isSearchShortcut(tecla({ ctrlKey: true, altKey: true }))).toBe(false);
    expect(isSearchShortcut(tecla({ ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isSearchShortcut(tecla({ ctrlKey: true, key: "j" }))).toBe(false);
    expect(isSearchShortcut(tecla({ ctrlKey: true, defaultPrevented: true }))).toBe(false);
  });
});

describe("el modo lector se recuerda por pestaña", () => {
  const almacen = () => {
    const m = new Map<string, string>();
    return {
      m,
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => {
        m.set(k, v);
      },
      removeItem: (k: string) => {
        m.delete(k);
      },
    };
  };
  it("puesto, se recuerda; quitado, se olvida", () => {
    const a = almacen();
    expect(readerRemembered(a)).toBe(false);
    rememberReader(true, a);
    expect(a.m.get(READER_KEY)).toBe("1");
    expect(readerRemembered(a)).toBe(true);
    rememberReader(false, a);
    expect(a.m.has(READER_KEY)).toBe(false);
    expect(readerRemembered(a)).toBe(false);
  });
  it("sin almacenamiento, o si falla (privado, bloqueado): sin modo, y sin romper la página", () => {
    const roto = {
      getItem: () => {
        throw new DOMException("bloqueado", "SecurityError");
      },
      setItem: () => {
        throw new DOMException("bloqueado", "SecurityError");
      },
      removeItem: () => {
        throw new DOMException("bloqueado", "SecurityError");
      },
    };
    expect(readerRemembered(roto)).toBe(false);
    expect(() => {
      rememberReader(true, roto);
    }).not.toThrow();
    expect(readerRemembered(undefined)).toBe(false);
  });
});

describe("el catálogo del buscador y del modo lector", () => {
  it("los dos idiomas tienen los mismos textos, y ninguno vacío", () => {
    const claves = (o: object): string[] =>
      Object.entries(o).flatMap(([k, v]: [string, unknown]) =>
        typeof v === "object" && v !== null ? claves(v).map((c) => `${k}.${c}`) : [k],
      );
    expect(claves(SEARCH_TEXT.en).sort()).toEqual(claves(SEARCH_TEXT.es).sort());
    const vacios = (o: object): string[] =>
      Object.entries(o).flatMap(([k, v]: [string, unknown]) =>
        typeof v === "string"
          ? v.trim() === ""
            ? [k]
            : []
          : typeof v === "function"
            ? (v as (...a: number[]) => string)(1, 2).trim() === ""
              ? [k]
              : []
            : typeof v === "object" && v
              ? vacios(v)
              : [],
      );
    expect(vacios(SEARCH_TEXT.en)).toEqual([]);
    expect(vacios(SEARCH_TEXT.es)).toEqual([]);
  });
});

describe("de dónde busca el panel (searchReader)", () => {
  const RESULTADO = { results: [] };
  function montar(readOnly: boolean, publishedOnly: boolean, respuesta?: unknown, estado = 200) {
    const porSesion: unknown[] = [];
    const porHttp: { ruta: string; cuerpo: unknown }[] = [];
    const read = searchReader({
      kb: "k",
      readOnly: () => readOnly,
      publishedOnly: () => publishedOnly,
      session: (method, params) => {
        porSesion.push([method, params]);
        return Promise.resolve("por la sesión");
      },
      pedir: (ruta, i) => {
        porHttp.push({ ruta, cuerpo: JSON.parse(i.body as string) as unknown });
        return Promise.resolve(
          new Response(JSON.stringify(respuesta ?? { jsonrpc: "2.0", id: 1, result: RESULTADO }), {
            status: estado,
          }),
        );
      },
    });
    return { read, porSesion, porHttp };
  }
  const cuerpo = (params: unknown) => ({
    jsonrpc: "2.0",
    id: 1,
    method: "kb/query.search",
    params,
  });

  it("quien edita: por la sesión, sin HTTP", async () => {
    const m = montar(false, false);
    await expect(m.read("kb/query.search", { query: "ab" })).resolves.toBe("por la sesión");
    expect(m.porSesion).toEqual([["kb/query.search", { query: "ab" }]]);
    expect(m.porHttp).toEqual([]);
  });

  it("quien lee la versión publicada: por HTTP, en ella, con su offset", async () => {
    const m = montar(false, true);
    await expect(m.read("kb/query.search", { query: "ab", offset: 20 })).resolves.toEqual(
      RESULTADO,
    );
    expect(m.porSesion).toEqual([]);
    expect(m.porHttp).toEqual([
      {
        ruta: "/_/kb/query",
        cuerpo: cuerpo({ kb_id: "k", query: "ab", offset: 20, view: "published" }),
      },
    ]);
  });

  it("en una KB de solo lectura: por HTTP, sin view", async () => {
    for (const publicada of [false, true]) {
      const m = montar(true, publicada);
      await m.read("kb/query.search", { query: "ab" });
      expect(m.porHttp.map((p) => p.cuerpo)).toEqual([cuerpo({ kb_id: "k", query: "ab" })]);
    }
  });

  it("la negativa de MAE llega con su kind, y sin red se dice con el texto del catálogo", async () => {
    const negada = montar(false, true, {
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32000, message: "no", data: { kind: "not_member" } },
    });
    await expect(negada.read("kb/query.search", { query: "ab" })).rejects.toMatchObject({
      kind: "not_member",
    });
    const sinRed = searchReader({
      kb: "k",
      readOnly: () => true,
      publishedOnly: () => false,
      session: () => Promise.reject(new Error("no")),
      pedir: () => Promise.reject(new TypeError("Failed to fetch")),
    });
    const e: unknown = await sinRed("kb/query.search", { query: "ab" }).catch((x: unknown) => x);
    for (const t of [SEARCH_TEXT.es, SEARCH_TEXT.en])
      expect(searchFailure(e, t)).toBe(t.refusals["no_connection"]);
  });
});
