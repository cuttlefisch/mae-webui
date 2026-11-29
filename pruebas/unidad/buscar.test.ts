// SPDX-License-Identifier: GPL-3.0-or-later
// El buscador de texto de la KB (src/editor/buscar.ts) y el modo lector (src/editor/modo-lector.ts): lo
// puro. El trozo en texto y resaltados, la calma y las respuestas viejas, el teclado y el atajo, lo que
// se recuerda por pestaña, y el catálogo (textos-buscar.ts) en los dos idiomas.
import { describe, expect, it } from "vitest";
import {
  cleanExcerpt,
  highlightPieces,
  isSearchShortcut,
  parseSearchAnswer,
  SEARCH_MIN_CHARS,
  SEARCH_SETTLE_MS,
  searchFailure,
  searchKey,
  Searcher,
  snippetPieces,
  type Piece,
  type SearchState,
} from "../../src/editor/buscar.ts";
import { READER_KEY, readerRemembered, rememberReader } from "../../src/editor/modo-lector.ts";
import { SEARCH_TEXT } from "../../src/editor/textos-buscar.ts";

const t = SEARCH_TEXT.en;
const marks = (ps: Piece[]) => ps.filter((p) => p.mark).map((p) => p.text);
const joined = (ps: Piece[]) => ps.map((p) => p.text).join("");

describe("el resaltado: el texto en trozos, con lo buscado marcado", () => {
  it("cada aparición, sin mayúsculas; el texto entero se conserva", () => {
    const ps = highlightPieces("La Receta de galletas y la política de claves", "política");
    expect(marks(ps)).toEqual(["Política", "política"]);
    expect(joined(ps)).toBe("La Receta de galletas y la política de claves");
    expect(ps[0]).toEqual({ text: "La ", mark: false });
  });
  it("lo buscado entero, con sus blancos, como lo compara MAE (no palabra a palabra)", () => {
    expect(marks(highlightPieces("copia de seguridad y copia diaria", "copia de"))).toEqual([
      "copia de",
    ]);
  });
  it("los acentos cuentan (como en MAE: «arbol» no es «árbol»)", () => {
    expect(marks(highlightPieces("el árbol", "arbol"))).toEqual([]);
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
    const ps = highlightPieces("nota 𝄞 clave", "𝄞 cl");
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
      scanned: 500,
      total: 1600,
      truncated: true,
    });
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
  const pedidas: { query: string; ok: (r: unknown) => void; mal: (e: unknown) => void }[] = [];
  return {
    pedidas,
    read: (query: string) =>
      new Promise<unknown>((ok, mal) => {
        pedidas.push({ query, ok, mal });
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
      follow: 1,
    });
    expect(searchKey(abierto, "Enter", 3)).toEqual({
      state: { open: false, active: -1 },
      handled: false,
    });
    expect(searchKey({ open: true, active: 5 }, "Enter", 3).follow).toBeUndefined();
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
