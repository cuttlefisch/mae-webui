// SPDX-License-Identifier: GPL-3.0-or-later
// La línea bajo el título (meta-line.ts) con un documento mínimo de mentira: el marcado, las clases y
// los enlaces que fijan las dos vistas (solo lectura y publicada). Los enlaces los decide valor-enlace.ts
// (valor-enlace.test.ts); aquí, que la línea los lleva como se pintan.
import { describe, expect, it } from "vitest";
import { buildMetaLine } from "../../src/editor/meta-line.ts";

class Nodo {
  className = "";
  textContent = "";
  href = "";
  target = "";
  rel = "";
  hidden = false;
  dataset: Record<string, string> = {};
  hijos: (Nodo | string)[] = [];
  readonly etiqueta: string;
  constructor(etiqueta: string) {
    this.etiqueta = etiqueta;
  }
  append(...h: (Nodo | string)[]): void {
    this.hijos.push(...h);
  }
}
const doc = { createElement: (e: string) => new Nodo(e) } as unknown as Document;
const hrefDe = (n: string): string => `/k/${n}`;
const BASE = "https://forja.example/grupo/";
const hijo = (n: Nodo, i: number): Nodo => n.hijos[i] as Nodo;

describe("buildMetaLine", () => {
  const pagina = {
    RELACIONADA: "[[id:index][La portada]]",
    EVIDENCIA: "[[repo:equipo/ejemplo:pruebas/run.sh@0a1b2c3:7][La ejecución]]",
    VIGENCIA: "en-vigor",
  };
  const portada = { META_PROPERTIES: "RELACIONADA EVIDENCIA VIGENCIA", REPO_BASE: BASE };

  it("id: a la página, repo: a la forja con la base de la portada, lo demás texto", () => {
    const linea = buildMetaLine(doc, pagina, portada, hrefDe) as unknown as Nodo;
    expect(linea.etiqueta).toBe("p");
    expect(linea.className).toBe("meta-propiedades");
    const items = linea.hijos as Nodo[];
    expect(items.map((i) => [i.className, i.dataset["clave"]])).toEqual([
      ["meta-propiedad", "RELACIONADA"],
      ["meta-propiedad", "EVIDENCIA"],
      ["meta-propiedad", "VIGENCIA"],
    ]);
    const enlace = (i: Nodo): Nodo => hijo(hijo(i, 1), 0);
    const id = enlace(items[0] as Nodo);
    expect([id.etiqueta, id.href, id.target]).toEqual(["a", "/k/index", ""]);
    expect(hijo(id, 0).etiqueta).toBe("bdi");
    expect(hijo(id, 0).textContent).toBe("La portada");
    const repo = enlace(items[1] as Nodo);
    expect([repo.href, repo.target, repo.rel]).toEqual([
      `${BASE}equipo/ejemplo/-/blob/0a1b2c3/pruebas/run.sh#L7`,
      "_blank",
      "noopener noreferrer",
    ]);
    const texto = enlace(items[2] as Nodo);
    expect([texto.etiqueta, texto.textContent]).toEqual(["bdi", "en-vigor"]);
  });

  it("repo: sin base en la portada, texto sin enlace", () => {
    const sin = { META_PROPERTIES: "EVIDENCIA" };
    const linea = buildMetaLine(doc, pagina, sin, hrefDe) as unknown as Nodo;
    const v = hijo(hijo(hijo(linea, 0), 1), 0);
    expect([v.etiqueta, v.textContent]).toEqual(["bdi", "La ejecución"]);
  });

  it("nada que enseñar: ninguna línea", () => {
    expect(buildMetaLine(doc, pagina, undefined, hrefDe)).toBeNull();
    expect(buildMetaLine(doc, {}, portada, hrefDe)).toBeNull();
  });
});
