// SPDX-License-Identifier: GPL-3.0-or-later
// El índice de una etiqueta (?etiqueta=…) de quien solo lee: el publicado (vista-publicada.ts) y el de
// una KB de solo lectura (vista-solo-lectura.ts), con un documento mínimo de mentira. Filtran como el de
// trabajo (pagesWithTag) y dicen lo mismo: el título, el camino al índice entero y que no hay ninguna.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pedir } from "../../src/editor/revisiones.ts";
import { PUBLISHED_TEXT } from "../../src/editor/textos-publicada.ts";
import { READ_ONLY_TEXT } from "../../src/editor/textos-solo-lectura.ts";
import { LEFT_TEXT } from "../../src/editor/textos-izquierda.ts";
import { etiquetaDe, tagParams } from "../../src/editor/vista-indice.ts";
import { montarIndicePublicado, olvidarListas } from "../../src/editor/vista-publicada.ts";
import {
  montarIndiceSoloLectura,
  olvidarListasTrabajo,
} from "../../src/editor/vista-solo-lectura.ts";

class Nodo {
  id = "";
  className = "";
  textContent = "";
  href = "";
  dataset: Record<string, string> = {};
  hijos: (Nodo | string)[] = [];
  padre: Nodo | undefined;
  readonly etiqueta: string;
  constructor(etiqueta: string) {
    this.etiqueta = etiqueta;
  }
  append(...h: (Nodo | string)[]): void {
    for (const n of h) if (typeof n !== "string") n.padre = this;
    this.hijos.push(...h);
  }
  after(n: Nodo): void {
    const p = this.padre as Nodo;
    n.padre = p;
    p.hijos.splice(p.hijos.indexOf(this) + 1, 0, n);
  }
  replaceChildren(...h: Nodo[]): void {
    this.hijos = [];
    this.append(...h);
  }
  setAttribute(): void {
    return;
  }
  todos(): Nodo[] {
    return this.hijos.flatMap((n) => (typeof n === "string" ? [] : [n, ...n.todos()]));
  }
}

const KB = "k";
const fila = (id: string, tags: string[]) => ({
  id,
  title: id,
  tags,
  properties: {},
  revision: {
    revision_id: `r-${id}`,
    doc_code: null,
    rev: 1,
    state: "in_force",
    approved_at: null,
    in_force_at: null,
  },
});
// Cortada: cada respuesta deja otra página, con un cursor que avanza (uno repetido es un error).
const lista = (cortada: boolean): Pedir => {
  let pagina = 0;
  return () =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            view: "published",
            nodes: [fila("a", ["Calidad"]), fila("b", ["red"]), fila("c", ["calidad", "red"])],
            next_after: cortada ? String(++pagina).padStart(6, "0") : null,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
};

beforeEach(() => {
  vi.stubGlobal("document", { createElement: (e: string) => new Nodo(e) });
  olvidarListas();
  olvidarListasTrabajo();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("lo que la app pasa a los índices de quien solo lee", () => {
  it("de la dirección: la etiqueta, recortada; vacía o ausente, ninguna", () => {
    expect(etiquetaDe({ search: "?editor=x&etiqueta=%20%C3%A1mbito%20" })).toBe("ámbito");
    for (const search of ["", "?etiqueta=", "?etiqueta=%20", "?otra=x"])
      expect(etiquetaDe({ search }), search).toBeUndefined();
  });

  it("con etiqueta, ella y el camino al entero; sin ella, nada", () => {
    expect(tagParams("red", "/entero")).toEqual({ tag: "red", allHref: "/entero" });
    expect(tagParams(undefined, "/entero")).toEqual({});
  });
});

const t = LEFT_TEXT.es;
const comun = { kb: KB, hrefDe: (n: string) => `/n/${n}`, language: "es" as const };

describe.each([
  ["publicado", montarIndicePublicado, "publicada-aviso", PUBLISHED_TEXT.es.index.incomplete],
  [
    "de solo lectura",
    montarIndiceSoloLectura,
    "solo-lectura-aviso",
    READ_ONLY_TEXT.es.index.incomplete,
  ],
] as const)("el índice %s con ?etiqueta=", (_nombre, montar, idAviso, incompleta) => {
  async function pintar(op: { tag?: string; allHref?: string }, pedir = lista(false)) {
    const el = new Nodo("main");
    await new Promise<void>((alListo) => {
      montar(el as unknown as HTMLElement, { ...comun, ...op, pedir, alListo });
    });
    const todos = el.todos();
    return {
      titulo: todos.find((n) => n.etiqueta === "h1")?.textContent,
      paginas: todos.filter((n) => n.href.startsWith("/n/")).map((n) => n.href),
      vuelta: todos.find((n) => n.className === "indice-todas"),
      aviso: todos.find((n) => n.id === idAviso)?.textContent,
    };
  }

  it("solo las de la etiqueta, sin distinguir mayúsculas, con su título y el camino al entero", async () => {
    const v = await pintar({ tag: "calidad", allHref: "/entero" });
    expect(v.paginas).toEqual(["/n/a", "/n/c"]);
    expect(v.titulo).toBe(t.tagTitle("calidad"));
    expect([v.vuelta?.href, v.vuelta?.textContent]).toEqual(["/entero", t.allPages]);
    expect(v.aviso).toBe("");
  });

  it("una etiqueta que no tiene nadie: se dice, y sin páginas", async () => {
    const v = await pintar({ tag: "nada", allHref: "/entero" });
    expect([v.paginas, v.aviso]).toEqual([[], t.noTagged]);
  });

  it("con la lista cortada y ninguna con la etiqueta: se dice que está incompleta, no que no la hay", async () => {
    // Siempre queda otra página: el cliente corta y la lista no está entera.
    const v = await pintar({ tag: "nada", allHref: "/entero" }, lista(true));
    expect(v.paginas).toEqual([]);
    expect(v.aviso).toBe(incompleta);
    expect(v.aviso).not.toBe(t.noTagged);
  });

  it("sin etiqueta, todas y sin camino de vuelta", async () => {
    const v = await pintar({});
    expect(v.paginas).toEqual(["/n/a", "/n/b", "/n/c"]);
    expect(v.vuelta).toBeUndefined();
    expect(v.titulo).not.toBe(t.tagTitle(""));
  });
});
