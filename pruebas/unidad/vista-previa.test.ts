// SPDX-License-Identifier: GPL-3.0-or-later
// La vista previa del editor, sin DOM: cuándo compone, con qué entradas, y qué dice mientras.
import { describe, expect, it } from "vitest";
import type { Composicion, EntradaComposicion } from "../../src/mae-org/componer";
import { hrefNodo, mapaDeEnlaces } from "../../src/mae-org/enlaces";
import {
  ControlVistaPrevia,
  destinoDelClic,
  enlaceDelClic,
  ESPERA_VISTA_PREVIA,
  type EstadoVistaPrevia,
  type Temporizador,
} from "../../src/editor/vista-previa";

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
  /** Pasan `ms`: se cumplen, en orden, los plazos que vencen. */
  avanzar(ms: number): void {
    this.ahora += ms;
    for (;;) {
      const vencido = [...this.plazos]
        .filter(([, p]) => p.cuando <= this.ahora)
        .sort(([, a], [, b]) => a.cuando - b.cuando)[0];
      if (!vencido) return;
      this.plazos.delete(vencido[0]);
      vencido[1].f();
    }
  }
  /** Se cumplen todos los plazos pendientes. */
  cumplir(): void {
    this.avanzar(1_000_000);
  }
}

/** Un compositor de mentira: cada petición espera a que la prueba la resuelva o la rechace. */
class Compositor {
  readonly peticiones: {
    entrada: EntradaComposicion;
    ok: (c: Composicion) => void;
    mal: (e: Error) => void;
  }[] = [];
  readonly componer = (entrada: EntradaComposicion) =>
    new Promise<Composicion>((ok, mal) => {
      this.peticiones.push({ entrada, ok, mal });
    });
}

const vacia = (html: string, kinds: string[] = []): Composicion => ({
  html,
  diagnosticos: kinds.map((kind) => ({ kind, start: 0, end: 0 })),
});

/** Que se cumplan las promesas pendientes (then, catch y finally). */
const asentar = () => new Promise((r) => setTimeout(r, 0));

function montar() {
  const reloj = new Reloj();
  const compositor = new Compositor();
  const pintados: string[] = [];
  const estados: EstadoVistaPrevia[] = [];
  let texto = "";
  const control = new ControlVistaPrevia({
    componer: compositor.componer,
    leerTexto: () => texto,
    pintor: { pintar: (h) => pintados.push(h), estado: (e) => estados.push(e) },
    reloj,
  });
  const escribir = (t: string) => {
    texto = t;
    control.cambioElTexto();
  };
  return { reloj, compositor, pintados, estados, control, escribir };
}

/** Como en la página, con el mapa de enlaces ya llegado (vacío). */
function montarConEnlaces() {
  const m = montar();
  m.control.cambiaronLosEnlaces({});
  return m;
}

describe("la vista previa del editor", () => {
  it("compone tras la espera, no con cada tecla, y con el texto de entonces", async () => {
    const { reloj, compositor, pintados, estados, escribir } = montarConEnlaces();
    escribir("* a");
    escribir("* ab");
    escribir("* abc");
    expect(compositor.peticiones).toHaveLength(0);
    expect(estados.at(-1)).toEqual({ estado: "actualizando" });
    reloj.cumplir();
    expect(compositor.peticiones.map((p) => p.entrada.texto)).toEqual(["* abc"]);
    compositor.peticiones[0]?.ok(vacia("<h1>abc</h1>"));
    await asentar();
    expect(pintados).toEqual(["<h1>abc</h1>"]);
    expect(estados.at(-1)).toEqual({ estado: "al-dia", diagnosticos: [] });
  });

  it("cada tecla vuelve a empezar la espera: mientras se escribe a menos de la espera, no compone", () => {
    const { reloj, compositor, escribir } = montarConEnlaces();
    escribir("a");
    reloj.avanzar(ESPERA_VISTA_PREVIA - 50);
    escribir("ab");
    reloj.avanzar(ESPERA_VISTA_PREVIA - 50);
    expect(compositor.peticiones).toHaveLength(0);
    reloj.avanzar(50);
    expect(compositor.peticiones.map((p) => p.entrada.texto)).toEqual(["ab"]);
  });

  it("una composición a la vez: lo que cambia mientras se compone después, y entretanto dice que se actualiza", async () => {
    const { reloj, compositor, pintados, estados, escribir } = montarConEnlaces();
    escribir("uno");
    reloj.cumplir();
    escribir("dos");
    reloj.cumplir();
    // La primera sigue en curso: no sale otra.
    expect(compositor.peticiones).toHaveLength(1);
    compositor.peticiones[0]?.ok(vacia("<p>uno</p>"));
    await asentar();
    // Se ve la primera, pero no es lo último: no dice "al día".
    expect(pintados).toEqual(["<p>uno</p>"]);
    expect(estados.at(-1)).toEqual({ estado: "actualizando" });
    expect(compositor.peticiones.map((p) => p.entrada.texto)).toEqual(["uno", "dos"]);
    compositor.peticiones[1]?.ok(vacia("<p>dos</p>"));
    await asentar();
    expect(pintados).toEqual(["<p>uno</p>", "<p>dos</p>"]);
    expect(estados.at(-1)).toEqual({ estado: "al-dia", diagnosticos: [] });
  });

  it("mientras se sigue escribiendo no compone, aunque acabe la anterior", async () => {
    const { reloj, compositor, escribir } = montarConEnlaces();
    escribir("uno");
    reloj.cumplir();
    escribir("dos");
    compositor.peticiones[0]?.ok(vacia("<p>uno</p>"));
    await asentar();
    expect(compositor.peticiones).toHaveLength(1);
    reloj.cumplir();
    expect(compositor.peticiones.map((p) => p.entrada.texto)).toEqual(["uno", "dos"]);
  });

  it("si mae-org no puede componer, lo dice y deja a la vista lo último que compuso", async () => {
    const { reloj, compositor, pintados, estados, escribir } = montarConEnlaces();
    escribir("bien");
    reloj.cumplir();
    compositor.peticiones[0]?.ok(vacia("<p>bien</p>"));
    await asentar();
    escribir("mal");
    reloj.cumplir();
    compositor.peticiones[1]?.mal(new Error("no se pudo"));
    await asentar();
    expect(pintados).toEqual(["<p>bien</p>"]);
    expect(estados.at(-1)).toEqual({ estado: "error", mensaje: "no se pudo" });
    // Y al escribir otra vez, vuelve a intentarlo.
    escribir("bien otra vez");
    reloj.cumplir();
    expect(compositor.peticiones).toHaveLength(3);
  });

  it("compone con el mapa de enlaces de la KB, y otra vez cuando cambia", async () => {
    const { reloj, compositor, control, escribir } = montarConEnlaces();
    escribir("[[id:n2]]");
    reloj.cumplir();
    expect(compositor.peticiones[0]?.entrada.enlaces).toEqual({});
    compositor.peticiones[0]?.ok(vacia(""));
    await asentar();
    const mapa = mapaDeEnlaces([{ id: "n2", titulo: "Dos" }]);
    control.cambiaronLosEnlaces(mapa);
    reloj.cumplir();
    expect(compositor.peticiones[1]?.entrada).toEqual({ texto: "[[id:n2]]", enlaces: mapa });
  });

  it("compone con las páginas de la papelera cuando llegan, y otra vez cuando cambian (antes, sin ellas)", async () => {
    const { reloj, compositor, control, escribir } = montarConEnlaces();
    escribir("[[id:b]]");
    reloj.cumplir();
    expect(compositor.peticiones[0]?.entrada).toEqual({ texto: "[[id:b]]", enlaces: {} });
    compositor.peticiones[0]?.ok(vacia(""));
    await asentar();
    control.cambiaronLasBorradas({ b: "La borrada" });
    reloj.cumplir();
    expect(compositor.peticiones[1]?.entrada).toEqual({
      texto: "[[id:b]]",
      enlaces: {},
      borradas: { b: "La borrada" },
    });
    compositor.peticiones[1]?.ok(vacia(""));
    await asentar();
    // Restaurada: ya no está en la papelera, y se compone otra vez sin ella.
    control.cambiaronLasBorradas({});
    reloj.cumplir();
    expect(compositor.peticiones[2]?.entrada).toEqual({ texto: "[[id:b]]", enlaces: {} });
  });

  it("compone con los adjuntos del nodo cuando llegan, y otra vez al llegar (antes, sin ellos)", async () => {
    const { reloj, compositor, control, escribir } = montarConEnlaces();
    escribir("[[attachment:a.png]]");
    reloj.cumplir();
    expect(compositor.peticiones[0]?.entrada).toEqual({
      texto: "[[attachment:a.png]]",
      enlaces: {},
    });
    compositor.peticiones[0]?.ok(vacia(""));
    await asentar();
    const adjuntos = {
      kb: "k",
      lista: [{ name: "a.png", sha256: "a".repeat(64), media_type: "image/png" }],
    };
    control.cambiaronLosAdjuntos(adjuntos);
    reloj.cumplir();
    expect(compositor.peticiones[1]?.entrada).toEqual({
      texto: "[[attachment:a.png]]",
      enlaces: {},
      adjuntos,
    });
  });

  it("dice qué avisos dio mae-org, una vez cada uno", async () => {
    const { reloj, compositor, estados, escribir } = montarConEnlaces();
    escribir("{{{time(%Y)}}}");
    reloj.cumplir();
    compositor.peticiones[0]?.ok(
      vacia("<p>1970</p>", ["macro_environment", "macro_environment", "broken_link"]),
    );
    await asentar();
    expect(estados.at(-1)).toEqual({
      estado: "al-dia",
      diagnosticos: ["macro_environment", "broken_link"],
    });
  });

  it("sin el mapa de enlaces no compone (no sería la página), y lo dice", () => {
    const { reloj, compositor, estados, control, escribir } = montar();
    escribir("[[id:n2]]");
    reloj.cumplir();
    expect(compositor.peticiones).toHaveLength(0);
    expect(estados.at(-1)).toEqual({ estado: "actualizando" });
    control.cambiaronLosEnlaces(mapaDeEnlaces([{ id: "n2", titulo: "Dos" }]));
    reloj.cumplir();
    expect(compositor.peticiones.map((p) => p.entrada.texto)).toEqual(["[[id:n2]]"]);
  });

  it("sin el texto (antes de abrir el nodo) no compone, aunque haya llegado el mapa", () => {
    const { reloj, compositor, estados, control } = montar();
    control.cambiaronLosEnlaces({});
    reloj.cumplir();
    expect(compositor.peticiones).toHaveLength(0);
    expect(estados.at(-1)).toEqual({ estado: "actualizando" });
  });

  it("el fallo de una composición vieja no se dice si ya viene otra: sigue actualizando", async () => {
    const { reloj, compositor, estados, escribir } = montarConEnlaces();
    escribir("uno");
    reloj.cumplir();
    escribir("dos");
    compositor.peticiones[0]?.mal(new Error("no se pudo"));
    await asentar();
    expect(estados.at(-1)).toEqual({ estado: "actualizando" });
    reloj.cumplir();
    compositor.peticiones[1]?.ok(vacia("<p>dos</p>"));
    await asentar();
    expect(estados.at(-1)).toEqual({ estado: "al-dia", diagnosticos: [] });
  });
});

describe("adónde lleva un clic en un enlace de la vista previa", () => {
  const base = "http://localhost:5179/_/editor/demo/nodo/n1";
  it("#… (notas al pie, encabezados), dentro del marco, aunque lleve espacios delante", () => {
    expect(destinoDelClic("#fn-1", base)).toEqual({ tipo: "dentro", id: "fn-1" });
    expect(destinoDelClic(" \n#fn-1 ", base)).toEqual({ tipo: "dentro", id: "fn-1" });
    expect(destinoDelClic("#h-%C3%B1", base)).toEqual({ tipo: "dentro", id: "h-ñ" });
  });
  it("una ruta de la app en este origen (otra página, el índice…), a ella en esta pestaña: ruta, consulta y ancla", () => {
    expect(destinoDelClic("/_/editor/demo/nodo/n2?editor=editor-a#h-uno", base)).toEqual({
      tipo: "app",
      url: "/_/editor/demo/nodo/n2?editor=editor-a#h-uno",
    });
    expect(destinoDelClic("http://localhost:5179/_/editor/demo/", base)).toEqual({
      tipo: "app",
      url: "/_/editor/demo/",
    });
    expect(destinoDelClic("../../otra/nodo/x", base)).toEqual({
      tipo: "app",
      url: "/_/editor/otra/nodo/x",
    });
  });
  it("la misma ruta en otro origen, o lo que no es una ruta de la app, a otra pestaña", () => {
    const casos: [string, string][] = [
      ["https://ejemplo.org/_/editor/demo/nodo/n2", "https://ejemplo.org/_/editor/demo/nodo/n2"],
      ["//ejemplo.org/_/editor/demo/nodo/n2", "http://ejemplo.org/_/editor/demo/nodo/n2"],
      [
        "http://localhost:5180/_/editor/demo/nodo/n2",
        "http://localhost:5180/_/editor/demo/nodo/n2",
      ],
      ["/_/editor/Demo/nodo/n2", "http://localhost:5179/_/editor/Demo/nodo/n2"],
      ["/n2", "http://localhost:5179/n2"],
    ];
    for (const [h, url] of casos)
      expect(destinoDelClic(h, base), h).toEqual({ tipo: "fuera", url });
  });
  it("http(s), a otra pestaña, con la URL entera", () => {
    expect(destinoDelClic("https://ejemplo.org/a", base)).toEqual({
      tipo: "fuera",
      url: "https://ejemplo.org/a",
    });
  });
  it("cualquier otra cosa, a ninguna parte", () => {
    for (const h of ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "", null]) {
      expect(destinoDelClic(h, base)).toBeUndefined();
    }
    expect(destinoDelClic("#%E0%A4%A", base)).toBeUndefined();
  });
});

describe("el enlace en el que cae un clic de la vista previa", () => {
  const XLINK = "http://www.w3.org/1999/xlink";
  /** Un nodo de mentira: elemento (con sus atributos) o texto, con su padre. */
  const nodo = (
    localName: string | undefined,
    atributos: Record<string, string> = {},
    padre: unknown = null,
  ) => ({
    nodeType: localName === undefined ? 3 : 1,
    localName,
    parentNode: padre,
    getAttribute: (n: string) => atributos[n] ?? null,
    getAttributeNS: (ns: string, n: string) =>
      ns === XLINK ? (atributos[`xlink:${n}`] ?? null) : null,
  });
  it("un <a> con href, el objetivo o un antepasado (el texto de dentro, un elemento anidado)", () => {
    const a = nodo("a", { href: "/n2" });
    expect(enlaceDelClic(a)).toEqual({ href: "/n2" });
    expect(enlaceDelClic(nodo(undefined, {}, nodo("b", {}, a)))).toEqual({ href: "/n2" });
  });
  it("un <a> de SVG con solo xlink:href, un <area>, y cualquier elemento con href (MathML en Firefox)", () => {
    expect(enlaceDelClic(nodo("a", { "xlink:href": "/svg" }))).toEqual({ href: "/svg" });
    expect(enlaceDelClic(nodo("area", { href: "/area" }))).toEqual({ href: "/area" });
    expect(enlaceDelClic(nodo("mi", {}, nodo("mrow", { href: "/mrow" })))).toEqual({
      href: "/mrow",
    });
  });
  it("lo que no tiene destino, no (un <a> sin href, un <span>, nada)", () => {
    expect(enlaceDelClic(nodo("a"))).toBeUndefined();
    expect(enlaceDelClic(nodo("span", {}, nodo("p")))).toBeUndefined();
    expect(enlaceDelClic(null)).toBeUndefined();
  });
});

describe("el mapa de enlaces de una KB", () => {
  it("cada nodo, a su página con su título; el identificador, codificado en la URL", () => {
    expect(
      mapaDeEnlaces([
        { id: "n1", titulo: "Uno" },
        { id: "a b/c?d", titulo: "Raro" },
      ]),
    ).toEqual({
      n1: { href: "/n1", title: "Uno" },
      "a b/c?d": { href: "/a%20b%2Fc%3Fd", title: "Raro" },
    });
    expect(hrefNodo("n1")).toBe("/n1");
    expect(hrefNodo("...")).toBe("/...");
    // "." y ".." no pueden ser un tramo de ruta (el navegador los quita, también como %2E): sin URL,
    // y fuera del mapa.
    expect(() => hrefNodo(".")).toThrow(RangeError);
    expect(() => hrefNodo("..")).toThrow(RangeError);
    expect(
      mapaDeEnlaces([
        { id: ".", titulo: "Punto" },
        { id: "..", titulo: "Dos" },
        { id: "a.b", titulo: "Con punto" },
      ]),
    ).toEqual({ "a.b": { href: "/a.b", title: "Con punto" } });
  });
  it("con la URL que da quien compone (la app: la ruta de la página), y sin «.» ni «..» igual", () => {
    expect(
      mapaDeEnlaces(
        [
          { id: "n1", titulo: "Uno" },
          { id: ".", titulo: "Punto" },
          { id: "..", titulo: "Dos" },
        ],
        (id) => `/_/editor/demo/nodo/${encodeURIComponent(id)}`,
      ),
    ).toEqual({ n1: { href: "/_/editor/demo/nodo/n1", title: "Uno" } });
  });
});
