// SPDX-License-Identifier: GPL-3.0-or-later
// La columna de quien lee (src/editor/columna-lector.ts): de dónde sale el grafo, que se lee por HTTP
// con los parámetros que admite la pasarela, y que el índice de la página sale del cuerpo sin leer nada.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ColumnaLector,
  fuenteDelGrafo,
  GRAFO_EN_LA_PUBLICADA,
  indiceDeFilas,
  llamarGrafo,
  type ColumnaLectorDeps,
} from "../../src/editor/columna-lector.ts";
import type { Pedir } from "../../src/editor/revisiones.ts";
import { lecturaDeTrabajo } from "../../src/servicio/bff/pasarela.ts";

/** Lo justo de un elemento para la columna: hijos, atributos, texto y clic. */
class Falso {
  hijos: Falso[] = [];
  textContent = "";
  hidden = false;
  quitado = false;
  dataset: Record<string, string> = {};
  atributos = new Map<string, string>();
  oyentes: (() => void)[] = [];
  href = "";
  setAttribute(k: string, v: string) {
    this.atributos.set(k, v);
  }
  toggleAttribute() {
    return false;
  }
  append(...h: unknown[]) {
    this.hijos.push(...(h as Falso[]));
  }
  replaceChildren(...h: unknown[]) {
    this.hijos = h as Falso[];
  }
  addEventListener(_t: string, f: () => void) {
    this.oyentes.push(f);
  }
  removeEventListener() {
    return undefined;
  }
  remove() {
    this.quitado = true;
  }
}

/** La plantilla t-nodo-der: sus ids; lo quitado ya no se encuentra. */
function plantilla() {
  const ids = [
    "seccion-grafo",
    "grafo",
    "grafo-aviso",
    "seccion-retroenlaces",
    "retroenlaces",
    "retroenlaces-aviso",
    "retroenlaces-todos",
    "h-esquema",
    "esquema",
    "n-esquema",
    "propiedades-pagina",
  ];
  const por = new Map(ids.map((i) => [i, new Falso()]));
  const dentro: Record<string, string[]> = {
    "seccion-grafo": ["grafo", "grafo-aviso"],
    "seccion-retroenlaces": ["retroenlaces", "retroenlaces-aviso", "retroenlaces-todos"],
  };
  const raiz = {
    querySelector(s: string) {
      const id = s.slice(1);
      const fuera = Object.entries(dentro).some(([p, h]) => por.get(p)?.quitado && h.includes(id));
      const e = por.get(id);
      return fuera || !e || e.quitado ? null : e;
    },
    replaceChildren() {
      return undefined;
    },
  };
  return { por, raiz: raiz as unknown as Element & DocumentFragment };
}

const FILAS = [
  { node_id: "a", title: "Uno", tags: ["t"], properties: { KIND: "policy" } },
  { node_id: "b", title: "Dos", tags: [], properties: {} },
];

let pedidos: Record<string, unknown>[];
const pedir: Pedir = (_u, i) => {
  pedidos.push(JSON.parse(i.body as string) as Record<string, unknown>);
  return Promise.resolve(
    new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: {
          kb_id: "kb",
          encryption: "none",
          nodes: ["a", "b"],
          edges: [["b", "a", "references", "text"]],
          edges_truncated: false,
        },
      }),
      { headers: { "Content-Type": "application/json" } },
    ),
  );
};

function columna(mas: Partial<ColumnaLectorDeps>) {
  const vista: boolean[] = [];
  const lista = vi.fn(() => Promise.resolve({ nodes: FILAS }));
  const c = new ColumnaLector({
    kb: "kb",
    fuente: "trabajo",
    lista,
    visible: (v) => vista.push(v),
    nodeHref: (id) => `/p/${id}`,
    go: () => undefined,
    pedir,
    mountGraph: () => ({ update: () => undefined, destroy: () => undefined }),
    language: "en",
    ...mas,
  });
  return { c, vista, lista };
}

beforeEach(() => {
  pedidos = [];
  vi.stubGlobal("document", { createElement: () => new Falso() });
  vi.stubGlobal("navigator", { language: "en" });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("de dónde sale el grafo de quien lee", () => {
  it("de solo lectura, de la copia de trabajo; en la publicada, apagado hasta que MAE lo sirva", () => {
    expect(GRAFO_EN_LA_PUBLICADA).toBe(false);
    expect(fuenteDelGrafo(true)).toBe("trabajo");
    expect(fuenteDelGrafo(false)).toBeNull();
    expect(fuenteDelGrafo(false, true)).toBe("publicada");
    expect(fuenteDelGrafo(true, true)).toBe("trabajo");
  });

  it("lo que pide la copia de trabajo lo admite la pasarela; con view (la publicada), todavía no", async () => {
    await llamarGrafo("kb", "trabajo", pedir);
    await llamarGrafo("kb", "publicada", pedir);
    expect(pedidos.map((p) => p["params"])).toEqual([
      { kb_id: "kb", reading: "all" },
      { kb_id: "kb", reading: "all", view: "published" },
    ]);
    expect(pedidos.map((p) => lecturaDeTrabajo(p))).toEqual(["kb", null]);
  });

  it("el índice, de la lista", () => {
    expect(indiceDeFilas(FILAS)).toEqual([
      { id: "a", titulo: "Uno", alias: [], etiquetas: ["t"], tipo: "policy" },
      { id: "b", titulo: "Dos", alias: [], etiquetas: [] },
    ]);
  });
});

describe("la columna", () => {
  it("de solo lectura: retroenlaces del grafo leído por HTTP, una sola lectura de una página a otra", async () => {
    const { c, vista, lista } = columna({});
    const una = plantilla();
    const v = c.mostrar(una.raiz, una.raiz, "a");
    await vi.waitFor(() => {
      expect(una.por.get("retroenlaces")?.hijos).toHaveLength(1);
    });
    expect(una.por.get("retroenlaces")?.hijos[0]?.hijos[0]?.href).toBe("/p/b");
    expect(vista).toEqual([true]);
    expect(una.por.get("propiedades-pagina")?.quitado).toBe(true);
    v.soltar();
    const otra = plantilla();
    c.mostrar(otra.raiz, otra.raiz, "b");
    expect(otra.por.get("retroenlaces")?.hijos).toHaveLength(0);
    expect(otra.por.get("retroenlaces-aviso")?.textContent).not.toBe("");
    expect(pedidos.map((p) => p["method"])).toEqual(["kb/query.graph"]);
    expect(lista).toHaveBeenCalledTimes(1);
  });

  it("si la lista falla, el grafo lo dice", async () => {
    const { c } = columna({ lista: () => Promise.reject(new Error("sin lista")) });
    const p = plantilla();
    c.mostrar(p.raiz, p.raiz, "a");
    await vi.waitFor(() => {
      expect(p.por.get("grafo-aviso")?.textContent).toContain("sin lista");
    });
  });

  it("una lista que falla una vez: en la página siguiente se lee otra vez, y el grafo sale", async () => {
    let veces = 0;
    const { c } = columna({
      lista: () => {
        veces++;
        return veces === 1
          ? Promise.reject(new Error("sin lista"))
          : Promise.resolve({ nodes: [], truncated: false } as never);
      },
    });
    const una = plantilla();
    const v = c.mostrar(una.raiz, una.raiz, "a");
    await vi.waitFor(() => {
      expect(una.por.get("grafo-aviso")?.textContent).toContain("sin lista");
    });
    v.soltar();
    const otra = plantilla();
    c.mostrar(otra.raiz, otra.raiz, "b");
    await vi.waitFor(() => {
      expect(veces).toBe(2);
    });
    await vi.waitFor(() => {
      expect(pedidos.filter((x) => x["method"] === "kb/query.graph")).toHaveLength(2);
    });
    expect(otra.por.get("grafo-aviso")?.textContent ?? "").not.toContain("sin lista");
  });

  it("publicada: sin grafo ni retroenlaces, sin leer nada, y a la vista solo con apartados", () => {
    const { c, vista, lista } = columna({ fuente: null });
    const p = plantilla();
    const v = c.mostrar(p.raiz, p.raiz, "a");
    for (const id of ["seccion-grafo", "seccion-retroenlaces", "propiedades-pagina"])
      expect(p.por.get(id)?.quitado, id).toBe(true);
    v.texto("sin apartados", () => undefined);
    expect(vista).toEqual([false, false]);
    const ir: number[] = [];
    v.texto("* Uno\ntexto\n** Dos\n", (n) => ir.push(n));
    expect(vista.at(-1)).toBe(true);
    const botones = p.por.get("esquema")?.hijos.map((li) => li.hijos[0]);
    expect(botones?.map((b) => b?.textContent ?? "")).toEqual(["Uno", "Dos"]);
    botones?.[1]?.oyentes[0]?.();
    expect(ir).toEqual([1]);
    expect(pedidos).toEqual([]);
    expect(lista).not.toHaveBeenCalled();
  });
});
