// SPDX-License-Identifier: GPL-3.0-or-later
// La página en el centro, lectura primero (src/editor/modo-pagina.ts), y su catálogo de textos
// (src/editor/textos-pagina.ts).
import { describe, expect, it } from "vitest";
import {
  afterCollapseAll,
  collapseAllAction,
  countWords,
  escapeLeavesEditing,
  modeFromUrl,
  PAGE_MODE_KEY,
  urlForMode,
  pageLayout,
  readingMinutes,
  readPageMode,
  savePageMode,
  WORDS_PER_MINUTE,
} from "../../src/editor/modo-pagina.ts";
import { PAGE_TEXT } from "../../src/editor/textos-pagina.ts";

const almacen = (inicial: Record<string, string> = {}) => {
  const m = new Map(Object.entries(inicial));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => {
      m.set(k, v);
    },
  };
};
const roto = {
  getItem: (): string | null => {
    throw new DOMException("bloqueado", "SecurityError");
  },
  setItem: (): void => {
    throw new DOMException("bloqueado", "SecurityError");
  },
};

describe("el modo de la página, recordado en la pestaña", () => {
  it("sin nada recordado, leer: la página se abre como en el sitio", () => {
    expect(readPageMode(almacen())).toBe("reading");
    expect(readPageMode(undefined)).toBe("reading");
  });
  it("lo que se guarda es lo que se lee después; cualquier otra cosa, leer", () => {
    const a = almacen();
    savePageMode(a, "editing");
    expect(readPageMode(a)).toBe("editing");
    savePageMode(a, "reading");
    expect(readPageMode(a)).toBe("reading");
    expect(readPageMode(almacen({ [PAGE_MODE_KEY]: "edicion" }))).toBe("reading");
  });
  it("sin almacenamiento (privado, bloqueado), leer, y guardar no rompe la página", () => {
    expect(readPageMode(roto)).toBe("reading");
    expect(() => {
      savePageMode(roto, "editing");
    }).not.toThrow();
  });
});

describe("el modo en la URL (?modo=editar): «Atrás» desde editar vuelve a leer", () => {
  const leer = "https://ed.example/_/editor/kb/nodo/n1?editor=editor-a#apartado";
  it("sin el parámetro, leer; con modo=editar, editar; cualquier otro valor, leer", () => {
    expect(modeFromUrl(leer)).toBe("reading");
    expect(modeFromUrl("https://ed.example/_/editor/kb/nodo/n1?modo=editar")).toBe("editing");
    expect(modeFromUrl("https://ed.example/_/editor/kb/nodo/n1?modo=otro")).toBe("reading");
    expect(modeFromUrl("no es una URL")).toBe("reading");
  });
  it("ida y vuelta: los demás parámetros y el fragmento no cambian", () => {
    const editar = urlForMode(leer, "editing");
    expect(editar).toBe(
      "https://ed.example/_/editor/kb/nodo/n1?editor=editor-a&modo=editar#apartado",
    );
    expect(modeFromUrl(editar)).toBe("editing");
    expect(urlForMode(editar, "reading")).toBe(leer);
    expect(urlForMode(leer, "reading")).toBe(leer);
  });
  it("Escape sale de editar, salvo si ya lo tomó otro (un panel del editor) o dentro de un diálogo o un menú", () => {
    const e = { key: "Escape", defaultPrevented: false, insideDialogOrMenu: false };
    expect(escapeLeavesEditing(e)).toBe(true);
    expect(escapeLeavesEditing({ ...e, defaultPrevented: true })).toBe(false);
    expect(escapeLeavesEditing({ ...e, insideDialogOrMenu: true })).toBe(false);
    expect(escapeLeavesEditing({ ...e, key: "Enter" })).toBe(false);
  });
});

describe("lo que se ve en cada modo", () => {
  it("leyendo: la página compuesta a lo ancho, sin editor ni barra, con las acciones de leer; da igual la vista previa al lado", () => {
    for (const alLado of [false, true])
      expect(pageLayout("reading", alLado)).toEqual({
        zone: "lectura",
        toolbar: false,
        editor: false,
        rendered: true,
        readingActions: true,
      });
  });
  it("editando: el editor y su barra; la página compuesta, solo al lado si se pidió", () => {
    expect(pageLayout("editing", false)).toEqual({
      zone: "sola",
      toolbar: true,
      editor: true,
      rendered: false,
      readingActions: false,
    });
    expect(pageLayout("editing", true)).toMatchObject({
      zone: "dividida",
      editor: true,
      rendered: true,
    });
  });
  it("la barra se ve si y solo si se edita, y siempre hay algo que leer o editar", () => {
    for (const modo of ["reading", "editing"] as const)
      for (const alLado of [false, true]) {
        const l = pageLayout(modo, alLado);
        expect(l.toolbar).toBe(modo === "editing");
        expect(l.toolbar).toBe(l.editor);
        expect(l.readingActions).toBe(!l.editor);
        expect(l.editor || l.rendered).toBe(true);
      }
  });
});

describe("las palabras y el tiempo de lectura", () => {
  it("cuenta los tramos entre blancos con letra o cifra; la puntuación suelta no", () => {
    expect(countWords("")).toBe(0);
    expect(countWords("   \n\t ")).toBe(0);
    expect(countWords("uno dos\n\ntres\tcuatro")).toBe(4);
    expect(countWords("uno — dos · tres")).toBe(3);
    expect(countWords("co-op, 2026-11-29.")).toBe(2);
    expect(countWords("Ñandú über ĉiu")).toBe(3);
  });
  it("cada ideograma o kana cuenta como una palabra (no se separan con espacios)", () => {
    expect(countWords("日本語")).toBe(3);
    expect(countWords("ひらがな abc")).toBe(5);
  });
  it("los minutos, como el sitio: palabras entre 200, hacia arriba; sin palabras, 0 (no se dice)", () => {
    expect(WORDS_PER_MINUTE).toBe(200);
    expect(readingMinutes(0)).toBe(0);
    expect(readingMinutes(1)).toBe(1);
    expect(readingMinutes(200)).toBe(1);
    expect(readingMinutes(201)).toBe(2);
    expect(readingMinutes(600)).toBe(3);
    expect(readingMinutes(601)).toBe(4);
  });
  it("del texto a los minutos: 450 palabras son 3 min", () => {
    expect(readingMinutes(countWords(Array.from({ length: 450 }, () => "palabra").join(" ")))).toBe(
      3,
    );
  });
});

describe("«Contraer todo»", () => {
  const todas = ["h-uno", "h-dos", "h-tres"];
  it("contrae mientras quede algo abierto; despliega si ya está todo plegado", () => {
    expect(collapseAllAction(todas, new Set())).toBe("collapse");
    expect(collapseAllAction(todas, new Set(["h-uno", "h-dos"]))).toBe("collapse");
    expect(collapseAllAction(todas, new Set(todas))).toBe("expand");
    // Sin apartados, nada que desplegar.
    expect(collapseAllAction([], new Set())).toBe("collapse");
  });
  it("pulsarlo pliega todos, o los despliega todos; dos veces, vuelve a como estaba todo abierto", () => {
    const plegados = afterCollapseAll(todas, new Set(["h-dos"]));
    expect([...plegados].sort()).toEqual([...todas].sort());
    expect(afterCollapseAll(todas, plegados).size).toBe(0);
  });
});

describe("el catálogo de la página", () => {
  it("los dos idiomas tienen los mismos textos, y ninguno vacío (también los que llevan datos)", () => {
    expect(Object.keys(PAGE_TEXT.en).sort()).toEqual(Object.keys(PAGE_TEXT.es).sort());
    for (const idioma of ["en", "es"] as const)
      for (const [k, v] of Object.entries(PAGE_TEXT[idioma]) as [string, unknown][]) {
        const texto: unknown =
          typeof v === "function" ? (v as (...a: unknown[]) => unknown)(7, "x") : v;
        expect(typeof texto, `${idioma}.${k}`).toBe("string");
        expect(String(texto).trim(), `${idioma}.${k}`).not.toBe("");
      }
  });
  it("el tiempo de lectura dice los minutos, como el sitio en cada idioma", () => {
    expect(PAGE_TEXT.en.readingTime(3)).toBe("3 min read");
    expect(PAGE_TEXT.es.readingTime(3)).toBe("Se lee en 3 min");
  });
});
