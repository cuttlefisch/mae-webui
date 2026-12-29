// SPDX-License-Identifier: GPL-3.0-or-later
// El formato a la vista en CodeMirror (src/editor/formato-cm.ts), sin DOM: qué se oculta según
// la selección, que con el modo quitado no se oculta nada, que lo oculto es atómico para el cursor,
// cómo se mueven los elementos con lo escrito y dónde se recuerda el modo.
import { Compartment, EditorSelection, EditorState, Text } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { formato } from "../../src/mae-org/formato";
import {
  cambiarModo,
  CLAVE_MODO,
  decorar,
  estadoFormato,
  formatoALaVista,
  guardarModo,
  leerModo,
  almacenLocal,
  cambioCasilla,
  recortarBorrado,
  moverElementos,
  ponerElementos,
} from "../../src/editor/formato-cm";
import { maeOrg } from "./maeorg";

/** Lo que se oculta, como el texto que tapa cada tramo. */
function ocultos(conjunto: DecorationSet, texto: string): string[] {
  const r: string[] = [];
  conjunto.between(0, texto.length, (desde, hasta, d) => {
    const spec = d.spec as { widget?: unknown; class?: string; attributes?: unknown };
    if (spec.widget === undefined && desde < hasta && !spec.class && !spec.attributes) {
      r.push(`${String(desde)}:${texto.slice(desde, hasta)}`);
    }
  });
  return r;
}

/** Todos los tramos de un conjunto, sean lo que sean. */
function todos(conjunto: DecorationSet, texto: string): string[] {
  const r: string[] = [];
  conjunto.between(0, texto.length, (desde, hasta) => {
    r.push(`${String(desde)}:${texto.slice(desde, hasta)}`);
  });
  return r;
}

/** Las clases que se pintan (marcas y líneas), con lo que cubren. */
function clases(conjunto: DecorationSet, texto: string): string[] {
  const r: string[] = [];
  conjunto.between(0, texto.length, (desde, hasta, d) => {
    const spec = d.spec as { class?: string; attributes?: Record<string, string> };
    if (spec.class) r.push(`${spec.class}:${texto.slice(desde, hasta)}`);
  });
  return r;
}

const cursor = (p: number) => EditorSelection.single(p);

/** Lo que se cambia por un dibujo (viñetas y casillas): «desde:texto=clase(casilla)». */
function dibujos(conjunto: DecorationSet, texto: string): string[] {
  const r: string[] = [];
  conjunto.between(0, texto.length, (desde, hasta, d) => {
    const w = (
      d.spec as {
        widget?: { casilla?: string; soloLectura?: boolean; constructor: { name: string } };
      }
    ).widget;
    if (!w) return;
    const extra = w.casilla === undefined ? "" : `(${w.casilla}${w.soloLectura ? ",solo" : ""})`;
    r.push(`${String(desde)}:${texto.slice(desde, hasta)}=${w.constructor.name}${extra}`);
  });
  return r;
}

/** Los títulos (el destino de cada enlace), con lo que cubren. */
function titulos(conjunto: DecorationSet, texto: string): string[] {
  const r: string[] = [];
  conjunto.between(0, texto.length, (desde, hasta, d) => {
    const a = (d.spec as { attributes?: Record<string, string> }).attributes;
    if (a?.["title"] !== undefined) r.push(`${texto.slice(desde, hasta)}->${a["title"]}`);
  });
  return r;
}

describe("decorar: lo que se oculta según la selección", () => {
  const texto = "x *negrita* y\n";
  const es = formato(maeOrg, texto);
  const doc = Text.of(texto.split("\n"));
  const oculto = (sel: EditorSelection) => ocultos(decorar(es, sel, doc).decoraciones, texto);

  it("lejos del cursor, el énfasis se pinta y sus marcadores se ocultan", () => {
    const d = decorar(es, cursor(0), doc);
    expect(clases(d.decoraciones, texto)).toEqual(["cm-fmt-negrita:*negrita*"]);
    expect(ocultos(d.decoraciones, texto)).toEqual(["2:*", "10:*"]);
  });

  it("el cursor en el énfasis o en sus bordes lo revela; justo fuera, no", () => {
    // El énfasis va de 2 a 11.
    expect(oculto(cursor(1))).toEqual(["2:*", "10:*"]);
    for (const p of [2, 3, 10, 11]) expect(oculto(cursor(p)), `cursor en ${String(p)}`).toEqual([]);
    expect(oculto(cursor(12))).toEqual(["2:*", "10:*"]);
  });

  it("una selección lo revela si uno de sus extremos cae en él; si lo cubre entero, no", () => {
    expect(oculto(EditorSelection.single(0, 5))).toEqual([]);
    expect(oculto(EditorSelection.single(5, 13))).toEqual([]);
    expect(oculto(EditorSelection.single(0, 13))).toEqual(["2:*", "10:*"]);
    // Varios rangos: basta uno.
    expect(oculto(EditorSelection.create([cursor(0).main, cursor(6).main]))).toEqual([]);
  });

  it("anidados: el cursor en el de dentro revela los dos (está en ambos); en el de fuera, solo ese", () => {
    const t = "*a /b/ c* z\n";
    const fs = formato(maeOrg, t);
    const d = Text.of(t.split("\n"));
    expect(ocultos(decorar(fs, cursor(11), d).decoraciones, t)).toEqual([
      "0:*",
      "3:/",
      "5:/",
      "8:*",
    ]);
    expect(ocultos(decorar(fs, cursor(4), d).decoraciones, t)).toEqual([]);
    expect(ocultos(decorar(fs, cursor(1), d).decoraciones, t)).toEqual(["3:/", "5:/"]);
  });

  it("un encabezado: su línea, con su nivel y su papel; las estrellas, reveladas en su línea", () => {
    const t = "* Uno\ntexto\n** Dos\n";
    const fs = formato(maeOrg, t);
    const d = Text.of(t.split("\n"));
    const lejos = decorar(fs, cursor(8), d);
    expect(clases(lejos.decoraciones, t)).toEqual([
      "cm-fmt-titulo cm-fmt-titulo-1:",
      "cm-fmt-titulo cm-fmt-titulo-2:",
    ]);
    const lineas: Record<string, string>[] = [];
    lejos.decoraciones.between(0, t.length, (_a, _b, v) => {
      const at = (v.spec as { attributes?: Record<string, string> }).attributes;
      if (at) lineas.push(at);
    });
    expect(lineas).toEqual([
      { role: "heading", "aria-level": "1" },
      { role: "heading", "aria-level": "2" },
    ]);
    expect(ocultos(lejos.decoraciones, t)).toEqual(["0:* ", "12:** "]);
    // En cualquier punto de su línea, también al final.
    expect(ocultos(decorar(fs, cursor(5), d).decoraciones, t)).toEqual(["12:** "]);
    expect(ocultos(decorar(fs, cursor(18), d).decoraciones, t)).toEqual(["0:* "]);
  });

  it("más allá del nivel 6, el estilo del 6 y el nivel de verdad para la accesibilidad", () => {
    const t = "******** Ocho\nx\n";
    const d = decorar(formato(maeOrg, t), cursor(t.length), Text.of(t.split("\n")));
    const vistos: unknown[] = [];
    d.decoraciones.between(0, t.length, (_a, _b, v) => {
      vistos.push(v.spec);
    });
    expect(vistos).toContainEqual({
      class: "cm-fmt-titulo cm-fmt-titulo-6",
      attributes: { role: "heading", "aria-level": "8" },
    });
  });

  it("lo atómico para el cursor es exactamente lo que se oculta", () => {
    const d = decorar(es, cursor(0), doc);
    expect(todos(d.ocultos, texto)).toEqual(ocultos(d.decoraciones, texto));
    expect(ocultos(decorar(es, cursor(3), doc).ocultos, texto)).toEqual([]);
  });
});

describe("decorar: enlaces y listas", () => {
  const texto =
    "Ver [[id:abc][la nota]] y [[https://x.org]] y https://z.org\n- [ ] uno\n- [X] dos\n1. tres\n+ término :: def\n";
  const es = formato(maeOrg, texto);
  const doc = Text.of(texto.split("\n"));
  const d = (sel: EditorSelection, soloLectura = false) => decorar(es, sel, doc, soloLectura);
  // La línea de «- [ ] uno» empieza en 60; la de «- [X] dos», en 70; la de «+ término», en 88.
  const fueraDeTodo = cursor(texto.indexOf("1. tres") + 1);

  it("un enlace se pinta como enlace, con el destino de título; se ocultan corchetes y destino", () => {
    const r = d(fueraDeTodo);
    // El orden en que se recorren las marcas no importa: se comparan ordenadas.
    expect(
      clases(r.decoraciones, texto)
        .filter((c) => c.startsWith("cm-fmt-enlace"))
        .sort(),
    ).toEqual(
      [
        "cm-fmt-enlace:[[id:abc][la nota]]",
        "cm-fmt-enlace:[[https://x.org]]",
        "cm-fmt-enlace:https://z.org",
      ].sort(),
    );
    expect(titulos(r.decoraciones, texto).sort()).toEqual(
      [
        "[[id:abc][la nota]]->id:abc",
        "[[https://x.org]]->https://x.org",
        "https://z.org->https://z.org",
      ].sort(),
    );
    expect(ocultos(r.decoraciones, texto)).toEqual(["4:[[id:abc][", "21:]]", "26:[[", "41:]]"]);
  });

  it("el cursor en un enlace o en su borde lo revela; los demás siguen ocultos", () => {
    for (const p of [4, 10, 23]) {
      expect(ocultos(d(cursor(p)).decoraciones, texto), `cursor en ${String(p)}`).toEqual([
        "26:[[",
        "41:]]",
      ]);
    }
  });

  it("viñetas y casillas se dibujan fuera de su línea; en su línea, el texto tal cual", () => {
    expect(dibujos(d(fueraDeTodo).decoraciones, texto)).toEqual([
      "60:-=Vineta",
      "62:[ ]=Casilla([ ])",
      "70:-=Vineta",
      "72:[X]=Casilla([X])",
      "88:+=Vineta",
    ]);
    // El cursor al final de «- [ ] uno»: esa línea, tal cual; las otras, dibujadas.
    expect(dibujos(d(cursor(67)).decoraciones, texto)).toEqual([
      "70:-=Vineta",
      "72:[X]=Casilla([X])",
      "88:+=Vineta",
    ]);
  });

  it("lo dibujado es atómico para el cursor, como lo oculto", () => {
    expect(todos(d(fueraDeTodo).ocultos, texto)).toEqual([
      "4:[[id:abc][",
      "21:]]",
      "26:[[",
      "41:]]",
      "60:-",
      "62:[ ]",
      "70:-",
      "72:[X]",
      "88:+",
    ]);
  });

  it("el término de una lista de descripciones se pinta y no oculta nada, tampoco lejos del cursor", () => {
    expect(clases(d(fueraDeTodo).decoraciones, texto)).toContain("cm-fmt-termino:término");
    expect(clases(d(cursor(90)).decoraciones, texto)).toContain("cm-fmt-termino:término");
  });

  it("en solo lectura, las casillas se dibujan sin poder marcarse", () => {
    expect(dibujos(d(fueraDeTodo, true).decoraciones, texto)).toContain("62:[ ]=Casilla([ ],solo)");
  });

  it("una casilla cuyo texto ya no es una casilla no se dibuja", () => {
    const otro = "- [ ] uno\n- [ ] dos\n";
    const els = formato(maeOrg, otro);
    const cambiado = Text.of(otro.replace("[ ] dos", "[Y] dos").split("\n"));
    expect(dibujos(decorar(els, cursor(0), cambiado).decoraciones, otro)).toEqual(["10:-=Vineta"]);
  });
});

describe("cambioCasilla: marcar y desmarcar escribe en el texto", () => {
  const doc = Text.of(["- [ ] a", "- [X] b", "- [-] c", "- x"]);
  it("el espacio y el guion pasan a «X»; la «X», a espacio", () => {
    expect(cambioCasilla(doc, 2)).toEqual({ from: 3, to: 4, insert: "X" });
    expect(cambioCasilla(doc, 10)).toEqual({ from: 11, to: 12, insert: " " });
    expect(cambioCasilla(doc, 18)).toEqual({ from: 19, to: 20, insert: "X" });
  });
  it("donde no hay una casilla, o fuera del texto, nada", () => {
    expect(cambioCasilla(doc, 0)).toBeNull();
    expect(cambioCasilla(doc, 26)).toBeNull();
    expect(cambioCasilla(doc, doc.length - 2)).toBeNull();
    expect(cambioCasilla(doc, -1)).toBeNull();
  });
});

describe("el campo del modo en un estado de CodeMirror", () => {
  const texto = "x *negrita* y\n* Título\n";
  const nuevo = (inicial: boolean) =>
    EditorState.create({
      doc: texto,
      selection: { anchor: 0 },
      extensions: [
        formatoALaVista({ formatear: () => Promise.resolve([]), inicial: () => inicial }),
      ],
    });
  const conElementos = (s: EditorState) =>
    s.update({ effects: ponerElementos.of(formato(maeOrg, texto)) }).state;
  const decoraciones = (s: EditorState): DecorationSet[] =>
    s
      .facet(EditorView.decorations)
      .map((f) => (typeof f === "function" ? f({ state: s } as unknown as EditorView) : f));
  const atomicos = (s: EditorState) =>
    s
      .facet(EditorView.atomicRanges)
      .flatMap((f) => todos(f({ state: s } as unknown as EditorView) as DecorationSet, texto));

  it("con el modo quitado (el texto plano), ninguna decoración y nada atómico", () => {
    const s = conElementos(nuevo(false));
    expect(estadoFormato(s)?.activo).toBe(false);
    expect(decoraciones(s).flatMap((d) => ocultos(d, texto))).toEqual([]);
    expect(decoraciones(s).flatMap((d) => clases(d, texto))).toEqual([]);
    expect(atomicos(s)).toEqual([]);
  });

  it("con el modo puesto, lo oculto se pinta y es atómico; al quitarlo, nada", () => {
    let s = conElementos(nuevo(true));
    expect(decoraciones(s).flatMap((d) => ocultos(d, texto))).toEqual(["2:*", "10:*", "14:* "]);
    expect(atomicos(s)).toEqual(["2:*", "10:*", "14:* "]);
    s = s.update({ effects: cambiarModo.of(false) }).state;
    expect(decoraciones(s).flatMap((d) => ocultos(d, texto))).toEqual([]);
    expect(atomicos(s)).toEqual([]);
    // Al volver a ponerlo no queda nada de antes: hasta el próximo análisis, nada que ocultar.
    s = s.update({ effects: cambiarModo.of(true) }).state;
    expect(estadoFormato(s)?.elementos).toEqual([]);
  });

  it("al mover el cursor, se revela y se vuelve a ocultar", () => {
    let s = conElementos(nuevo(true));
    s = s.update({ selection: { anchor: 5 } }).state;
    expect(decoraciones(s).flatMap((d) => ocultos(d, texto))).toEqual(["14:* "]);
    s = s.update({ selection: { anchor: 16 } }).state;
    expect(decoraciones(s).flatMap((d) => ocultos(d, texto))).toEqual(["2:*", "10:*"]);
  });

  it("lo que no toca el texto, la selección ni el modo deja las mismas decoraciones", () => {
    const s = conElementos(nuevo(true));
    const otro = s.update({ effects: cambiarModo.of(true) }).state;
    expect(estadoFormato(otro)?.decoraciones).toBe(estadoFormato(s)?.decoraciones);
    expect(estadoFormato(s.update({}).state)?.decoraciones).toBe(estadoFormato(s)?.decoraciones);
  });

  it("lo escrito mueve los elementos con el texto", () => {
    let s = conElementos(nuevo(true));
    s = s.update({ changes: { from: 0, insert: "ññ " } }).state;
    const t = s.doc.toString();
    expect(decoraciones(s).flatMap((d) => ocultos(d, t))).toEqual(["5:*", "13:*", "17:* "]);
  });
});

describe("el campo y el solo lectura", () => {
  it("al pasar a solo lectura, las casillas se vuelven a dibujar sin poder marcarse", () => {
    const texto = "- [ ] a\nx\n";
    const solo = new Compartment();
    let s = EditorState.create({
      doc: texto,
      selection: { anchor: texto.length },
      extensions: [
        solo.of(EditorState.readOnly.of(false)),
        formatoALaVista({ formatear: () => Promise.resolve([]), inicial: () => true }),
      ],
    });
    s = s.update({ effects: ponerElementos.of(formato(maeOrg, texto)) }).state;
    expect(dibujos(estadoFormato(s)?.decoraciones ?? Decoration.none, texto)).toContain(
      "2:[ ]=Casilla([ ])",
    );
    s = s.update({ effects: solo.reconfigure(EditorState.readOnly.of(true)) }).state;
    expect(dibujos(estadoFormato(s)?.decoraciones ?? Decoration.none, texto)).toContain(
      "2:[ ]=Casilla([ ],solo)",
    );
  });
});

describe("moverElementos", () => {
  const texto = "a *b* c\n";
  const es = formato(maeOrg, texto);
  const tras = (from: number, to: number, insert: string) => {
    const s = EditorState.create({ doc: texto });
    const tr = s.update({ changes: { from, to, insert } });
    const t = tr.state.doc.toString();
    return moverElementos(es, tr.changes).map((e) => t.slice(e.desde, e.hasta));
  };

  it("lo escrito en un borde queda fuera del elemento", () => {
    expect(tras(2, 2, "x")).toEqual(["*b*"]);
    expect(tras(5, 5, "x")).toEqual(["*b*"]);
    expect(tras(3, 3, "x")).toEqual(["*xb*"]);
  });

  it("un elemento al que se le borra un marcador se quita hasta el próximo análisis", () => {
    expect(tras(2, 3, "")).toEqual([]);
    expect(tras(4, 5, "")).toEqual([]);
    expect(tras(0, 7, "")).toEqual([]);
    expect(tras(3, 4, "")).toEqual(["**"]);
  });

  it("una casilla sigue al marcarla (cambia lo de dentro); al borrarle un corchete, se quita", () => {
    const t = "- [ ] a\n";
    const els = formato(maeOrg, t).filter((e) => e.tipo === "casilla");
    const s = EditorState.create({ doc: t });
    expect(
      moverElementos(els, s.update({ changes: { from: 3, to: 4, insert: "X" } }).changes),
    ).toHaveLength(1);
    expect(moverElementos(els, s.update({ changes: { from: 4, to: 5 } }).changes)).toHaveLength(0);
    // Un énfasis con un marcador cambiado por otro, en cambio, se quita (abajo).
  });

  it("el destino de un enlace se mueve con lo escrito delante", () => {
    const t = "[[id:x][d]]\n";
    const [e] = formato(maeOrg, t);
    const s = EditorState.create({ doc: t });
    const [m] = moverElementos(
      e ? [e] : [],
      s.update({ changes: { from: 0, insert: "ññ " } }).changes,
    );
    expect(m?.tipo === "enlace" ? m.destino : null).toEqual({ desde: 5, hasta: 9 });
  });

  it("un marcador cambiado por otro del mismo largo también lo quita (un coeditor cambia «*» por «/»)", () => {
    expect(tras(2, 3, "/")).toEqual([]);
    expect(tras(4, 5, "/")).toEqual([]);
  });

  it("un encabezado cuyo espacio oculto se cambia por un salto de línea se quita (no oculta un salto)", () => {
    const doc = "** Dos\n";
    const [h] = formato(maeOrg, doc);
    const s = EditorState.create({ doc });
    const tr = s.update({ changes: { from: 2, to: 3, insert: "\n" } });
    if (!h) throw new Error("mae-org no dio el encabezado");
    expect(moverElementos([h], tr.changes)).toEqual([]);
  });
});

describe("el modo recordado en el navegador", () => {
  const almacen = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => {
        m.set(k, v);
      },
      m,
    };
  };

  it("por omisión, el formato a la vista; se recuerda lo que se elige", () => {
    const a = almacen();
    expect(leerModo(a)).toBe(true);
    guardarModo(a, false);
    expect(a.m.get(CLAVE_MODO)).toBe("texto");
    expect(leerModo(a)).toBe(false);
    guardarModo(a, true);
    expect(leerModo(a)).toBe(true);
    a.m.set(CLAVE_MODO, "otra cosa");
    expect(leerModo(a)).toBe(true);
  });

  it("sin localStorage (o uno que falla), el formato a la vista y sin error", () => {
    const roto = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(leerModo(roto)).toBe(true);
    expect(() => {
      guardarModo(roto, true);
    }).not.toThrow();
    expect(leerModo(undefined)).toBe(true);
    // El propio acceso a localStorage puede lanzar (datos del sitio bloqueados).
    const bloqueado = Object.defineProperty({}, "localStorage", {
      get: () => {
        throw new Error("SecurityError");
      },
    });
    expect(almacenLocal(bloqueado)).toBeUndefined();
  });
});

describe("los borrados no se llevan un marcador oculto (Ctrl+Retroceso, Ctrl+Supr)", () => {
  const oculto = (desde: number, hasta: number) =>
    Decoration.set([Decoration.replace({}).range(desde, hasta)]);

  it("hacia atrás: «*bar*, y» con el cursor tras la coma borra sólo la coma, no el «*» oculto", () => {
    expect(recortarBorrado(4, 6, 6, oculto(4, 5))).toEqual({ desde: 5, hasta: 6 });
  });
  it("hacia delante: «x *bar*» con el cursor tras la x borra sólo el espacio", () => {
    expect(recortarBorrado(1, 3, 1, oculto(2, 3))).toEqual({ desde: 1, hasta: 2 });
  });
  it("sin nada oculto en medio, el borrado no se toca", () => {
    expect(recortarBorrado(0, 2, 2, oculto(4, 5))).toBeNull();
  });

  it("en un estado con el modo puesto: el borrado que pide CodeMirror se recorta", () => {
    const doc = "*bar*, y\n";
    let s = EditorState.create({
      doc,
      selection: { anchor: 6 },
      extensions: [formatoALaVista({ formatear: () => Promise.resolve([]), inicial: () => true })],
    });
    s = s.update({ effects: ponerElementos.of(formato(maeOrg, doc)) }).state;
    expect(estadoFormato(s)?.ocultos.size).toBeGreaterThan(0);
    const t = s.update({
      changes: { from: 4, to: 6 },
      selection: { anchor: 4 },
      userEvent: "delete.backward",
    });
    expect(t.state.doc.toString()).toBe("*bar* y\n");
  });
});

describe("la hoja: el código y el literal se distinguen sin depender del color", async () => {
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("../../src/editor/estilos.css", import.meta.url), "utf8");
  it("un borde continuo en el código y discontinuo en el literal, de al menos 3:1", () => {
    // El 3:1 del borde, en cada paleta y modo: pruebas/unidad/estilos-paleta.test.ts.
    expect(css).toMatch(
      /\.cm-fmt-codigo,\s*\.cm-fmt-literal \{[^}]*border: 1px solid var\(--borde-control\);/,
    );
    expect(css).toMatch(/\.cm-fmt-literal \{\s*border-style: dashed;/);
  });
  it("el subrayado, más grueso que un enlace", () => {
    expect(css).toMatch(/\.cm-fmt-subrayado \{[^}]*text-decoration-thickness: 2px;/);
  });
});

describe("decorar: las tablas", () => {
  const texto = "| Nombre | Código |\n|--------+--------|\n| a      | b      |\nfin\n";
  const es = formato(maeOrg, texto);
  const doc = Text.of(texto.split("\n"));
  const lineas = (d: DecorationSet) => {
    const r: string[] = [];
    d.between(0, texto.length, (desde, _hasta, deco) => {
      const c = (deco.spec as { class?: string }).class ?? "";
      if (c.startsWith("cm-fmt-tabla") || c === "cm-fmt-barra") r.push(`${String(desde)}:${c}`);
    });
    return r;
  };
  it("la cabecera en negrita, la regla dibujada y las barras tenues, lejos del cursor", () => {
    const r = lineas(decorar(es, cursor(texto.indexOf("fin")), doc).decoraciones);
    expect(r).toContain("0:cm-fmt-tabla cm-fmt-tabla-cabecera");
    expect(r).toContain("20:cm-fmt-tabla-regla");
    expect(r.filter((x) => x.endsWith(":cm-fmt-barra"))).toHaveLength(6);
  });
  it("con el cursor en la regla, se ve tal cual", () => {
    expect(lineas(decorar(es, cursor(22), doc).decoraciones)).not.toContain(
      "20:cm-fmt-tabla-regla",
    );
  });
});

describe("moverElementos: lo que un cambio deja vacío", () => {
  it("reescribir una tabla entera (alinearla) quita sus filas y barras hasta el próximo análisis", () => {
    const t = "| a | b |\n|-\n";
    const es = formato(maeOrg, t);
    const s = EditorState.create({ doc: t });
    const cambio = s.update({
      changes: { from: 0, to: t.length - 1, insert: "| a | b |\n|---+---|" },
    }).changes;
    expect(moverElementos(es, cambio)).toEqual([]);
  });
});

describe("lo que es del archivo, oculto: las palabras clave y los cajones de propiedades", () => {
  const TEXTO =
    "#+title: Inicio\n#+language: es\n\nUn párrafo.\n\n* Si pasa algo\n:PROPERTIES:\n:CUSTOM_ID: 071d22bb\n:END:\n- uno\n* Solo su ancla\n:PROPERTIES:\n:CUSTOM_ID: 3f2d9b68\n:END:\nDos.\n";
  const cajones = (t: string) => {
    const r: { desde: number; hasta: number }[] = [];
    for (let i = t.indexOf(":PROPERTIES:"); i >= 0; i = t.indexOf(":PROPERTIES:", i + 1))
      r.push({ desde: i, hasta: t.indexOf(":END:\n", i) + ":END:\n".length });
    return r;
  };
  const estado = (sel = 0, texto = TEXTO) =>
    EditorState.create({
      doc: texto,
      selection: { anchor: sel },
      extensions: [formatoALaVista({ formatear: () => Promise.resolve([]), inicial: () => true })],
    }).update({ effects: ponerElementos.of(formato(maeOrg, texto)) }).state;

  it("se ocultan enteros, con su salto de línea: las dos palabras clave y los dos cajones", () => {
    const s = estado(TEXTO.indexOf("Un párrafo"));
    const o = ocultos(estadoFormato(s)?.decoraciones ?? Decoration.none, TEXTO);
    expect(o).toEqual(
      expect.arrayContaining([
        "0:#+title: Inicio\n",
        "16:#+language: es\n",
        ...cajones(TEXTO).map((c) => `${String(c.desde)}:${TEXTO.slice(c.desde, c.hasta)}`),
      ]),
    );
  });

  it("con el cursor dentro, se ve; en su borde (el principio del cuerpo, tras el cajón), no", () => {
    const [c] = cajones(TEXTO);
    if (!c) throw new Error("sin cajón");
    const dentro = estado(c.desde + 3);
    expect(ocultos(estadoFormato(dentro)?.decoraciones ?? Decoration.none, TEXTO)).not.toContain(
      `${String(c.desde)}:${TEXTO.slice(c.desde, c.hasta)}`,
    );
    const borde = estado(c.hasta);
    expect(ocultos(estadoFormato(borde)?.decoraciones ?? Decoration.none, TEXTO)).toContain(
      `${String(c.desde)}:${TEXTO.slice(c.desde, c.hasta)}`,
    );
  });

  for (const ev of ["input.type", "input.paste", "input.drop", "move.drop"] as const) {
    it(`lo que cae al principio de un cajón oculto (${ev}) va detrás de su :END:, y el cajón queda igual, byte a byte`, () => {
      for (const c of cajones(TEXTO)) {
        const s = estado(TEXTO.indexOf("Un párrafo"));
        const t = s.update({
          changes: { from: c.desde, insert: "[[id:abc][Enlace]]" },
          userEvent: ev,
        });
        expect(t.state.sliceDoc(c.desde, c.hasta)).toBe(TEXTO.slice(c.desde, c.hasta));
        expect(t.state.sliceDoc(c.hasta, c.hasta + 18)).toBe("[[id:abc][Enlace]]");
        expect(t.state.selection.main.head).toBe(c.hasta + 18);
      }
    });
  }

  it("un cursor puesto al principio de un cajón oculto se va detrás de su :END:", () => {
    const [c] = cajones(TEXTO);
    if (!c) throw new Error("sin cajón");
    const s = estado(TEXTO.indexOf("Un párrafo"));
    const t = s.update({ selection: { anchor: c.desde }, userEvent: "select.pointer" });
    expect(t.state.selection.main.head).toBe(c.hasta);
  });

  it("un cambio que no es de quien edita (de otro, o del programa) no se mueve; ni lo que no cae en el principio", () => {
    const [c] = cajones(TEXTO);
    if (!c) throw new Error("sin cajón");
    const s = estado(TEXTO.indexOf("Un párrafo"));
    const remoto = s.update({ changes: { from: c.desde, insert: "x" } });
    expect(remoto.state.sliceDoc(c.desde, c.desde + 1)).toBe("x");
    const enOtroSitio = s.update({
      changes: { from: c.desde - 1, insert: "y" },
      userEvent: "input.type",
    });
    expect(enOtroSitio.state.sliceDoc(c.desde - 1, c.desde)).toBe("y");
  });

  it("sin el formato a la vista, nada se oculta ni se mueve", () => {
    const [c] = cajones(TEXTO);
    if (!c) throw new Error("sin cajón");
    const s = EditorState.create({
      doc: TEXTO,
      extensions: [formatoALaVista({ formatear: () => Promise.resolve([]), inicial: () => false })],
    }).update({ effects: ponerElementos.of(formato(maeOrg, TEXTO)) }).state;
    const t = s.update({ changes: { from: c.desde, insert: "z" }, userEvent: "input.type" });
    expect(t.state.sliceDoc(c.desde, c.desde + 1)).toBe("z");
  });
});
