// SPDX-License-Identifier: GPL-3.0-or-later
// Los avisos de arriba del centro (src/editor/aviso-arriba.ts): el HTML que se hacía a mano en app.ts,
// escrito aquí entero. Las pruebas no tienen DOM: uno de mentira que guarda los atributos en el orden
// en que se ponen, como el de verdad.
import { describe, expect, it } from "vitest";
import { buildTopNotice, type TopNotice } from "../../src/editor/aviso-arriba.ts";

class Fake {
  readonly tag: string;
  private attributes = new Map<string, string>();
  children: (Fake | string)[] = [];
  listeners: [string, () => void][] = [];
  constructor(tag: string) {
    this.tag = tag;
  }
  setAttribute(k: string, v: string) {
    this.attributes.set(k, v);
  }
  set id(v: string) {
    this.setAttribute("id", v);
  }
  set className(v: string) {
    this.setAttribute("class", v);
  }
  set type(v: string) {
    this.setAttribute("type", v);
  }
  set href(v: string) {
    this.setAttribute("href", v);
  }
  set textContent(v: string) {
    this.children = v === "" ? [] : [v];
  }
  append(...c: (Fake | string)[]) {
    this.children.push(...c);
  }
  addEventListener(type: string, f: () => void) {
    this.listeners.push([type, f]);
  }
  get outerHTML(): string {
    const attributes = [...this.attributes].map(([k, v]) => ` ${k}="${v}"`).join("");
    const inside = this.children.map((c) => (typeof c === "string" ? c : c.outerHTML)).join("");
    return `<${this.tag}${attributes}>${inside}</${this.tag}>`;
  }
}
const doc = { createElement: (tag: string) => new Fake(tag) } as unknown as Document;
const build = (n: TopNotice) => buildTopNotice(doc, n) as unknown as Fake;

const nothing = () => undefined;
const cases: [string, TopNotice, string][] = [
  [
    "la versión publicada",
    {
      id: "published-view-notice",
      heading: { id: "h-published-view", text: "Título" },
      text: "Texto",
      items: [{ href: "?vista=indice", text: "Leer" }],
    },
    '<section id="published-view-notice" class="preparar-cuenta" aria-labelledby="h-published-view">' +
      '<h2 id="h-published-view">Título</h2><p>Texto</p>' +
      '<a class="boton-enlace" href="?vista=indice">Leer</a></section>',
  ],
  [
    "preparar la cuenta",
    {
      id: "preparar-cuenta",
      heading: { id: "h-preparar-cuenta", text: "Título" },
      text: "Por qué",
      items: [{ href: "clave.html", text: "Ir" }],
    },
    '<section id="preparar-cuenta" class="preparar-cuenta" aria-labelledby="h-preparar-cuenta">' +
      '<h2 id="h-preparar-cuenta">Título</h2><p>Por qué</p>' +
      '<a class="boton-enlace" href="clave.html">Ir</a></section>',
  ],
  [
    "la clave nueva, con el espacio antes de cerrar y el botón sin clase",
    {
      id: "clave-nueva",
      heading: { id: "h-clave-nueva", text: "Lista" },
      text: "Texto",
      items: [{ href: "clave.html", text: "Copia" }, " ", { text: "Cerrar", onClick: nothing }],
    },
    '<section id="clave-nueva" class="preparar-cuenta" aria-labelledby="h-clave-nueva">' +
      '<h2 id="h-clave-nueva">Lista</h2><p>Texto</p>' +
      '<a class="boton-enlace" href="clave.html">Copia</a> <button type="button">Cerrar</button></section>',
  ],
  [
    "la sesión terminada, con el título sin id",
    {
      id: "session-ended",
      role: "alert",
      heading: { text: "Terminó" },
      text: "Texto",
      items: [{ text: "Entrar", className: "boton-enlace", onClick: nothing }],
    },
    '<section id="session-ended" class="preparar-cuenta" role="alert"><h2>Terminó</h2><p>Texto</p>' +
      '<button type="button" class="boton-enlace">Entrar</button></section>',
  ],
  [
    "sin acceso, sin título y con el párrafo aún vacío",
    {
      id: "no-access-notice",
      role: "alert",
      items: [{ text: "Reintentar", className: "boton-enlace", onClick: nothing }],
    },
    '<section id="no-access-notice" class="preparar-cuenta" role="alert"><p></p>' +
      '<button type="button" class="boton-enlace">Reintentar</button></section>',
  ],
];

describe("el aviso de arriba del centro", () => {
  it.each(cases)("%s", (_name, notice, html) => {
    expect(build(notice).outerHTML).toBe(html);
  });

  it("cada botón escucha el clic con la función dada, y nada más escucha", () => {
    let clicks = 0;
    const onClick = () => clicks++;
    const section = build({ id: "x", items: [{ text: "Cerrar", onClick }] });
    const [p, button] = section.children as Fake[];
    expect([section.listeners, p?.listeners]).toEqual([[], []]);
    expect(button?.listeners).toEqual([["click", onClick]]);
    expect(clicks).toBe(0);
  });
});
