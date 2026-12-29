// SPDX-License-Identifier: GPL-3.0-or-later
// La vista previa de un enlace (src/editor/vista-enlace.ts), sin DOM: qué enlace es de una página, el
// texto plano de un cuerpo org, el extracto, la espera antes de enseñarla, dónde va y lo que se lee.
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { hrefNodo, tieneUrl } from "../../src/mae-org/enlaces.ts";
import { destinoDelClic, type Temporizador } from "../../src/editor/vista-previa.ts";
import {
  conConsulta,
  consultaDe,
  enlacePagina,
  type Parametros,
} from "../../src/editor/parametros.ts";
import { hrefSeguro } from "../../src/mae-org/lista-cerrada.ts";
import { FLOOR_MODEL_NODE, leerRuta } from "../../src/editor/rutas.ts";
import {
  inlineText,
  MAX_LINE_CHARS,
  ESPERA_ENLACE,
  forgetPreviews,
  HoverDelay,
  LARGO_EXTRACTO,
  MAX_BODY_CHARS,
  orgToPlainText,
  pageIdOfHref,
  popoverPosition,
  previewOf,
  previewOfPage,
  setPreviewRead,
  snippet,
} from "../../src/editor/vista-enlace.ts";

/** Los caracteres que se ven (grafemas) de un texto. */
const graphemes = (s: string): number =>
  [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s)].length;

describe("el enlace de una página de la KB", () => {
  const kbId = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,62}$/);
  const parametros = (kb: string, editor: string): Parametros => ({
    editor,
    kb,
    url: "",
    consulta: editor === "" ? "" : `?editor=${editor}`,
  });
  it("el que escribe la app (enlacePagina, sin consulta) pasa la lista cerrada de mae-org y lleva a esa página: es una ruta de la app, un clic se queda en ella, y el globo es de esa página", () => {
    const base = "https://mae.ejemplo/_/editor/otra/nodo/x";
    fc.assert(
      fc.property(
        kbId,
        fc.string({ minLength: 1 }).filter(tieneUrl),
        fc.constantFrom("", "editor-a"),
        (kb, id, editor) => {
          // Como en la app (app.ts, paginaHref): la consulta de la vista no va en el href. Tampoco un
          // ancla: mae-org da el href del mapa tal cual, también para [[id:X::#h]].
          const href = enlacePagina({ ...parametros(kb, editor), consulta: "" }, id);
          // Si no la pasa, mae-org no compone la página entera (FueraDeLista).
          expect(hrefSeguro(href)).toBe(true);
          const d = destinoDelClic(href, base);
          expect(d?.tipo).toBe("app");
          const ruta = leerRuta(new URL(d?.tipo === "app" ? d.url : "", base).pathname);
          if (id === FLOOR_MODEL_NODE) {
            // El mapa de las plantas se ve en las plantas (vistaDePagina): sin globo.
            expect(ruta).toEqual({ vista: "plantas", kb });
            expect(pageIdOfHref(href)).toBeUndefined();
          } else {
            expect(ruta).toEqual({ vista: "nodo", kb, nodo: id });
            expect(pageIdOfHref(href)).toBe(id);
          }
        },
      ),
    );
  });
  it("al ir, la consulta de la vista (el editor de pruebas) se pone delante del ancla; sin ella, nada", () => {
    expect(conConsulta("/_/editor/d/nodo/n2", consultaDe("?editor=editor-b&x=1"))).toBe(
      "/_/editor/d/nodo/n2?editor=editor-b",
    );
    expect(conConsulta("/_/editor/d/nodo/n2#h-uno", "?editor=editor-b")).toBe(
      "/_/editor/d/nodo/n2?editor=editor-b#h-uno",
    );
    expect(conConsulta("/_/editor/d/nodo/n2#h-uno", consultaDe(""))).toBe(
      "/_/editor/d/nodo/n2#h-uno",
    );
    // Una que ya lleva consulta se queda como está.
    expect(conConsulta("/_/editor/d/nodo/n2?revision=r1", "?editor=editor-b")).toBe(
      "/_/editor/d/nodo/n2?revision=r1",
    );
    // Un «?» del ancla no es una consulta.
    expect(conConsulta("/_/editor/d/nodo/n2#a?b", "?editor=e")).toBe(
      "/_/editor/d/nodo/n2?editor=e#a?b",
    );
  });
  it("lo demás no: otro sitio, otra ruta, un ancla sola, el /<id> de antes, o mal codificado", () => {
    for (const href of [
      "https://example.org/_/editor/demo/nodo/x",
      "//otro.example/_/editor/demo/nodo/x",
      "/\\otro.example/_/editor/demo/nodo/x",
      "/_/editor/demo/",
      "/_/editor/demo/revisiones",
      "/_/editor/demo/nodo/x/y",
      "/_/editor/Demo/nodo/x",
      "/_/editor/demo/nodo/%E0%A4%A",
      "/_/editor/demo/nodo/",
      hrefNodo("x"),
      "/x?y=1",
      "#h-uno",
      "/",
      "",
      null,
      undefined,
    ])
      expect(pageIdOfHref(href), String(href)).toBeUndefined();
  });
});

describe("el texto plano de un cuerpo org", () => {
  it("sin palabras clave, cajones, comentarios ni delimitadores de bloque; el contenido del bloque, sí", () => {
    const org = [
      "#+title: No sale",
      ":PROPERTIES:",
      ":ID: abc",
      ":END:",
      "# un comentario",
      "Primer párrafo.",
      "#+begin_src sh",
      "echo hola",
      "#+end_src",
      "-----",
      "Fin.",
    ].join("\n");
    expect(orgToPlainText(org)).toBe("Primer párrafo. echo hola Fin.");
  });
  it("los encabezados, su texto: sin estrellas, TODO, prioridad ni etiquetas", () => {
    expect(orgToPlainText("** TODO [#A] Revisar el plan :trabajo:urgente:\nTexto")).toBe(
      "Revisar el plan Texto",
    );
    expect(orgToPlainText("* Uno\nSCHEDULED: <2026-11-29 dom>\nDos")).toBe("Uno Dos");
  });
  it("los enlaces, su descripción; uno de id sin descripción, nada; otro sin ella, su destino", () => {
    expect(
      orgToPlainText("Ver [[id:abc][la otra página]], [[id:def]] y [[https://example.org]]."),
    ).toBe("Ver la otra página, y https://example.org.");
  });
  it("sin marcas de énfasis, notas, macros ni fragmentos de exportación", () => {
    expect(
      orgToPlainText(
        "Un *negrita*, /cursiva/, _subrayado_, =literal=, ~código~ y +tachado+[fn:1] {{{macro}}} @@html:x@@.",
      ),
    ).toBe("Un negrita, cursiva, subrayado, literal, código y tachado .");
    // Lo que no envuelve texto se queda: 2*3, a/b, un asterisco suelto.
    expect(orgToPlainText("2*3 y a/b * suelto")).toBe("2*3 y a/b * suelto");
  });
  it("las listas y las tablas, su texto", () => {
    expect(orgToPlainText("- uno\n- [X] dos\n1. tres\n| a | b |\n|---+---|\n| 1 | 2 |")).toBe(
      "uno dos tres a b 1 2",
    );
  });
  it("vacío, o solo lo que no se lee: nada", () => {
    expect(orgToPlainText("")).toBe("");
    expect(orgToPlainText("#+title: x\n:PROPERTIES:\n:ID: y\n:END:\n\n")).toBe("");
  });
  it("para cuando tiene bastante, y no lee más allá de MAX_BODY_CHARS", () => {
    const largo = Array.from({ length: 5000 }, (_, i) => `Línea ${String(i)}.`).join("\n");
    const t = orgToPlainText(largo, 100);
    expect(t.length).toBeGreaterThanOrEqual(100);
    expect(t.length).toBeLessThan(130);
    const enorme = `${"x".repeat(MAX_BODY_CHARS)}\nNO SALE`;
    expect(orgToPlainText(enorme, Number.POSITIVE_INFINITY)).not.toContain("NO SALE");
  });
  it("lo que sale es una línea, sin saltos ni espacios dobles, venga lo que venga", () => {
    fc.assert(
      fc.property(fc.string({ unit: "binary" }), (s) => {
        const t = orgToPlainText(s);
        expect(t).not.toMatch(/\s\s|\n/);
        expect(t).toBe(t.trim());
      }),
    );
  });
});

describe("el extracto", () => {
  it("lo que cabe, tal cual", () => {
    expect(snippet("  corto  ")).toBe("corto");
    const justo = "a".repeat(LARGO_EXTRACTO);
    expect(snippet(justo)).toBe(justo);
  });
  it("lo que no, cortado en el último espacio antes del límite, con «…»", () => {
    const t = `${"palabra ".repeat(100)}fin`;
    const s = snippet(t, 50);
    expect(s.endsWith("…")).toBe(true);
    expect(s).toBe(`${"palabra ".repeat(6).trimEnd()}…`);
    expect(graphemes(s)).toBeLessThanOrEqual(51);
  });
  it("sin un espacio cerca del límite, en el límite", () => {
    expect(snippet("x".repeat(700))).toBe(`${"x".repeat(LARGO_EXTRACTO)}…`);
  });
  it("nunca parte un emoji ni una letra con su acento", () => {
    const familia = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
    const s = snippet(familia.repeat(10), 3);
    expect(s).toBe(`${familia.repeat(3)}…`);
    const e = "e\u0301";
    expect(snippet(e.repeat(10), 4)).toBe(`${e.repeat(4)}…`);
  });
  it("nunca pasa del límite (más «…»), y lo que cabe no cambia", () => {
    fc.assert(
      fc.property(fc.string(), fc.integer({ min: 1, max: 80 }), (s, max) => {
        const r = snippet(s, max);
        const n = graphemes(r);
        expect(n).toBeLessThanOrEqual(max + 1);
        if (!r.endsWith("…") || s.trim().endsWith("…")) return;
        expect(s.trim().startsWith(r.slice(0, -1))).toBe(true);
      }),
    );
  });
});

/** Un reloj de mentira: el tiempo pasa cuando la prueba lo dice. */
class Reloj implements Temporizador {
  private siguiente = 1;
  private ahora = 0;
  readonly plazos = new Map<number, { f: () => void; cuando: number }>();
  poner(f: () => void, ms: number): unknown {
    const id = this.siguiente++;
    this.plazos.set(id, { f, cuando: this.ahora + ms });
    return id;
  }
  quitar(t: unknown): void {
    this.plazos.delete(t as number);
  }
  avanzar(ms: number): void {
    this.ahora += ms;
    for (const [id, p] of [...this.plazos].sort(([, a], [, b]) => a.cuando - b.cuando)) {
      if (p.cuando > this.ahora) break;
      this.plazos.delete(id);
      p.f();
    }
  }
}

function espera() {
  const reloj = new Reloj();
  const visto: string[] = [];
  const d = new HoverDelay<string>({
    show: (k) => visto.push(`ver ${k}`),
    hide: () => visto.push("quitar"),
    clock: reloj,
  });
  return { reloj, visto, d };
}

describe("la espera del globo", () => {
  it("son 300 ms", () => {
    expect(ESPERA_ENLACE).toBe(300);
  });
  it("sale a los 300 ms de llegar, no antes", () => {
    const { reloj, visto, d } = espera();
    d.enter("a");
    reloj.avanzar(ESPERA_ENLACE - 1);
    expect(visto).toEqual([]);
    reloj.avanzar(1);
    expect(visto).toEqual(["ver a"]);
    expect(d.shown).toBe("a");
  });
  it("salir antes de tiempo lo cancela: no sale nunca, y no hay nada que quitar", () => {
    const { reloj, visto, d } = espera();
    d.enter("a");
    reloj.avanzar(200);
    d.leave();
    reloj.avanzar(10_000);
    expect(visto).toEqual([]);
    expect(reloj.plazos.size).toBe(0);
  });
  it("salir con el globo fuera lo quita, una vez", () => {
    const { reloj, visto, d } = espera();
    d.enter("a");
    reloj.avanzar(ESPERA_ENLACE);
    d.leave();
    d.leave();
    expect(visto).toEqual(["ver a", "quitar"]);
    expect(d.shown).toBeUndefined();
  });
  it("volver a entrar en el mismo enlace no vuelve a empezar la espera", () => {
    const { reloj, visto, d } = espera();
    d.enter("a");
    reloj.avanzar(200);
    d.enter("a");
    reloj.avanzar(100);
    expect(visto).toEqual(["ver a"]);
    d.enter("a");
    expect(visto).toEqual(["ver a"]);
  });
  it("otro enlace empieza otra espera y quita el globo del primero", () => {
    const { reloj, visto, d } = espera();
    d.enter("a");
    reloj.avanzar(200);
    d.enter("b");
    reloj.avanzar(200);
    expect(visto).toEqual([]);
    reloj.avanzar(100);
    expect(visto).toEqual(["ver b"]);
    d.enter("c");
    expect(visto).toEqual(["ver b", "quitar"]);
    reloj.avanzar(ESPERA_ENLACE);
    expect(visto).toEqual(["ver b", "quitar", "ver c"]);
  });
  it("Escape lo quita, y también lo que esperaba", () => {
    const { reloj, visto, d } = espera();
    d.enter("a");
    reloj.avanzar(ESPERA_ENLACE);
    d.escape();
    expect(visto).toEqual(["ver a", "quitar"]);
    d.enter("b");
    d.escape();
    reloj.avanzar(ESPERA_ENLACE);
    expect(visto).toEqual(["ver a", "quitar"]);
  });
});

describe("dónde va el globo", () => {
  const vista = { width: 1366, height: 768 };
  const tam = { width: 480, height: 200 };
  const enlace = (left: number, top: number) => ({
    left,
    top,
    right: left + 80,
    bottom: top + 20,
  });
  it("bajo el enlace, con el desplazamiento del marco", () => {
    expect(popoverPosition(enlace(100, 50), { left: 300, top: 100 }, tam, vista)).toEqual({
      left: 400,
      top: 176,
    });
  });
  it("encima si debajo no cabe y encima hay más sitio", () => {
    expect(popoverPosition(enlace(100, 600), { left: 0, top: 0 }, tam, vista)).toEqual({
      left: 100,
      top: 394,
    });
  });
  it("dentro de la ventana a lo ancho, con su margen", () => {
    expect(popoverPosition(enlace(1300, 50), { left: 0, top: 0 }, tam, vista).left).toBe(
      1366 - 8 - 480,
    );
    expect(popoverPosition(enlace(-50, 50), { left: 0, top: 0 }, tam, vista).left).toBe(8);
  });
  it("nunca por encima del borde de arriba", () => {
    const alto = { width: 480, height: 700 };
    expect(
      popoverPosition(enlace(10, 400), { left: 0, top: 0 }, alto, vista).top,
    ).toBeGreaterThanOrEqual(8);
  });
});

describe("lo que el globo enseña de una página", () => {
  it("su título y el extracto de su cuerpo; sin título, su id", () => {
    expect(previewOf("p1", { title: " La página ", body: "* Uno\nTexto *fuerte*." })).toEqual({
      title: "La página",
      text: "Uno Texto fuerte.",
    });
    expect(previewOf("p1", { title: "", body: "x" })).toEqual({ title: "p1", text: "x" });
    expect(previewOf("p1", { body: "x" })).toEqual({ title: "p1", text: "x" });
  });
  it("sin cuerpo de texto, o cifrado (e2e), no hay vista previa", () => {
    for (const r of [null, "x", 3, {}, { body: 3 }, { body: "x", encryption: "e2e" }])
      expect(previewOf("p1", r), JSON.stringify(r)).toEqual({ unavailable: true });
  });
  it("el extracto, de LARGO_EXTRACTO caracteres como mucho", () => {
    const p = previewOf("p1", { body: "palabra ".repeat(500) });
    expect("text" in p && graphemes(p.text)).toBeLessThanOrEqual(LARGO_EXTRACTO + 1);
  });
});

describe("las lecturas, una por página mientras dure la pestaña", () => {
  afterEach(() => {
    forgetPreviews();
  });
  it("kb/query.get de la página, una vez: la segunda vez, lo guardado", async () => {
    const pedidas: [string, Record<string, unknown>][] = [];
    setPreviewRead((m, p) => {
      pedidas.push([m, p]);
      return Promise.resolve({ title: "T", body: "B" });
    });
    expect(await previewOfPage("x")).toEqual({ title: "T", text: "B" });
    expect(await previewOfPage("x")).toEqual({ title: "T", text: "B" });
    expect(pedidas).toEqual([["kb/query.get", { node_id: "x" }]]);
  });
  it("una lectura que falla no se guarda: la siguiente vez se vuelve a pedir", async () => {
    let n = 0;
    setPreviewRead(() =>
      ++n === 1 ? Promise.reject(new Error("no")) : Promise.resolve({ body: "B" }),
    );
    expect(await previewOfPage("y")).toEqual({ unavailable: true });
    expect(await previewOfPage("y")).toEqual({ title: "y", text: "B" });
    expect(n).toBe(2);
  });
});

describe("el texto de una línea, con un cuerpo hostil", () => {
  it("«[[», «[fn:» y «{{{» sin cerrar, repetidos: pasan de largo, y el texto se queda", () => {
    expect(inlineText("[[".repeat(30_000))).toBe("[[".repeat(MAX_LINE_CHARS / 2));
    expect(inlineText("[fn:".repeat(20_000))).toBe("[fn:".repeat(MAX_LINE_CHARS / 4));
    expect(inlineText("{{{".repeat(20_000)).length).toBeLessThanOrEqual(MAX_LINE_CHARS);
  });
  it("lo de siempre sigue: un enlace con descripción, su descripción; un id: solo, nada", () => {
    expect(inlineText("ver [[https://e.org][la web]] y [[id:x]].")).toBe("ver la web y .");
    expect(inlineText("una nota[fn:1] y {{{macro}}} aquí")).toBe("una nota y  aquí");
  });
});
