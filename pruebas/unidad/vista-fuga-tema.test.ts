// SPDX-License-Identifier: GPL-3.0-or-later
// Las tres vistas que crean un pintor (pintorDeMarco) lo sueltan al desmontarse: montar y desmontar
// muchas veces no deja observadores ni escuchas vivos en <html>, en el modo del sistema ni en la
// página. Con un documento mínimo de mentira que los cuenta.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pedir } from "../../src/editor/revisiones.ts";
import { montarLectura } from "../../src/editor/vista-lectura.ts";
import { montarPaginaPublicada, olvidarListas } from "../../src/editor/vista-publicada.ts";
import {
  montarPaginaSoloLectura,
  olvidarListasTrabajo,
} from "../../src/editor/vista-solo-lectura.ts";

/** Las escuchas vivas de un destino: quitar o abortar la señal las descuenta. */
class Escuchas {
  readonly vivas = new Set<unknown>();
  addEventListener(_t: string, f: unknown, op?: { signal?: AbortSignal }): void {
    this.vivas.add(f);
    op?.signal?.addEventListener("abort", () => this.vivas.delete(f));
  }
  removeEventListener(_t: string, f: unknown): void {
    this.vivas.delete(f);
  }
}

/** Lo justo de un elemento para montar las vistas. */
class Nodo extends Escuchas {
  id = "";
  className = "";
  textContent = "";
  dataset: Record<string, string> = {};
  style = { removeProperty: () => undefined };
  classList = { add: () => undefined, toggle: () => false };
  contentDocument = null;
  private readonly partes = new Map<string, Nodo>();
  querySelector(s: string): Nodo {
    let n = this.partes.get(s);
    if (!n) this.partes.set(s, (n = new Nodo()));
    return n;
  }
  setAttribute(): void {
    return;
  }
  removeAttribute(): void {
    return;
  }
  toggleAttribute(): boolean {
    return false;
  }
  append(): void {
    return;
  }
  after(): void {
    return;
  }
  replaceChildren(): void {
    return;
  }
}

const observados = new Set<object>();
class Observador {
  observe(): void {
    observados.add(this);
  }
  disconnect(): void {
    observados.delete(this);
  }
}

let pagina: Escuchas;
let ventana: Escuchas;
let sistema: Escuchas;

beforeEach(() => {
  observados.clear();
  pagina = new Escuchas();
  ventana = new Escuchas();
  sistema = new Escuchas();
  vi.stubGlobal(
    "document",
    Object.assign(pagina, {
      documentElement: new Nodo(),
      createElement: () => new Nodo(),
      createElementNS: () => new Nodo(),
      getElementById: () => null,
    }),
  );
  vi.stubGlobal("addEventListener", ventana.addEventListener.bind(ventana));
  vi.stubGlobal("removeEventListener", ventana.removeEventListener.bind(ventana));
  vi.stubGlobal("matchMedia", () => sistema);
  vi.stubGlobal("MutationObserver", Observador);
  vi.stubGlobal("ResizeObserver", Observador);
  vi.stubGlobal("location", new URL("https://web.example/kb/k/n/a"));
  vi.stubGlobal("navigator", { language: "es" });
  olvidarListas();
  olvidarListasTrabajo();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const vivos = () => ({
  observadores: observados.size,
  sistema: sistema.vivas.size,
  pagina: pagina.vivas.size,
  ventana: ventana.vivas.size,
});
const NINGUNO = { observadores: 0, sistema: 0, pagina: 0, ventana: 0 };

// La respuesta de la página (la línea bajo el título y los enlaces van sin lista).
const PAGINA = {
  view: "published",
  node_id: "a",
  title: "Uno",
  body: "texto",
  body_truncated: false,
  tags: [],
  anchor: null,
  attachments: [],
  targets: {},
  properties: {},
  updated_at: null,
  revision: {
    revision_id: "r-a",
    doc_code: null,
    rev: 1,
    state: "in_force",
    approved_at: null,
    in_force_at: null,
  },
};
const pedir: Pedir = () =>
  Promise.resolve(
    new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: PAGINA }), {
      headers: { "Content-Type": "application/json" },
    }),
  );

const VECES = 5;

describe("el pintor se suelta al desmontar su vista", () => {
  it("la página del editor", () => {
    for (let i = 0; i < VECES; i++) {
      const lectura = montarLectura(new Nodo() as unknown as HTMLElement, "a", "k");
      expect(observados.size).toBeGreaterThan(0);
      expect(sistema.vivas.size).toBeGreaterThan(0);
      lectura.soltar();
      expect(vivos()).toEqual(NINGUNO);
    }
  });

  it.each([
    ["publicada", montarPaginaPublicada],
    ["de solo lectura", montarPaginaSoloLectura],
  ] as const)("la página %s", async (_nombre, montar) => {
    for (let i = 0; i < VECES; i++) {
      let desmontar: () => void = () => undefined;
      await new Promise<void>((alListo) => {
        desmontar = montar(new Nodo() as unknown as HTMLElement, {
          kb: "k",
          nodo: "a",
          hrefDe: (n: string) => `/n/${n}`,
          language: "es",
          pedir,
          alListo,
          componer: () => Promise.resolve({ html: "<p>texto</p>", diagnosticos: [] }),
        });
      });
      // Se pintó: hubo pintor.
      expect(sistema.vivas.size).toBeGreaterThan(0);
      desmontar();
      expect(vivos()).toEqual(NINGUNO);
    }
  });
});
