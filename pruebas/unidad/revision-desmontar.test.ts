// SPDX-License-Identifier: GPL-3.0-or-later
// Las cuatro partes de la página de las revisiones se desmontan: no quedan escuchas en la ventana, ni
// lecturas que sigan, y la app suelta la sección de la política. Con un documento mínimo de mentira.
import { readFileSync } from "node:fs";
import { sinComentarios } from "../comun/sin-comentarios.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { montarPolitica } from "../../src/editor/politica-vista.ts";
import {
  montarHistoria,
  montarListaMaestra,
  montarRevision,
} from "../../src/editor/revision-vista.ts";
import type { Pedir } from "../../src/editor/revisiones.ts";

/** Lo justo de un elemento: sus escuchas, para dispararlas, y sus partes por selector. */
class Nodo {
  textContent = "";
  className = "";
  id = "";
  value = "";
  hidden = false;
  disabled = false;
  dataset: Record<string, string> = {};
  tHead = null;
  tBodies: Nodo[] = [];
  readonly on = new Map<string, (e: unknown) => void>();
  private readonly parts = new Map<string, Nodo>();
  addEventListener(t: string, f: (e: unknown) => void): void {
    this.on.set(t, f);
  }
  querySelector(s: string): Nodo {
    let n = this.parts.get(s);
    if (!n) this.parts.set(s, (n = new Nodo()));
    return n;
  }
  querySelectorAll(): Nodo[] {
    return [];
  }
  setAttribute(): void {
    return;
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

/** Las escuchas vivas de la ventana y las clases de <body>. */
const inWindow = new Set<unknown>();
const bodyClasses = new Set<string>();

beforeEach(() => {
  inWindow.clear();
  bodyClasses.clear();
  vi.stubGlobal("document", {
    createElement: () => new Nodo(),
    body: {
      classList: {
        add: (c: string) => bodyClasses.add(c),
        remove: (c: string) => bodyClasses.delete(c),
      },
    },
  });
  vi.stubGlobal("addEventListener", (_t: string, f: unknown) => inWindow.add(f));
  vi.stubGlobal("removeEventListener", (_t: string, f: unknown) => inWindow.delete(f));
  vi.stubGlobal("print", () => undefined);
  vi.stubGlobal("navigator", { language: "es" });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** Un servidor que contesta cuando se le dice, y apunta lo pedido. */
function server() {
  const asked: string[] = [];
  const waiting: ((result: unknown) => void)[] = [];
  const pedir: Pedir = (_url, init) => {
    asked.push((JSON.parse(init.body as string) as { method: string }).method);
    return new Promise((ok) => {
      waiting.push((result) => {
        ok(
          new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), {
            headers: { "Content-Type": "application/json" },
          }),
        );
      });
    });
  };
  const answer = async (result: unknown): Promise<void> => {
    waiting.shift()?.(result);
    await new Promise((ok) => setTimeout(ok, 0));
  };
  return { asked, pedir, answer };
}

const raiz = () => new Nodo();
/** Una respuesta de kb/review.events. */
const events = (next_cursor: string | null) => ({
  kb_id: "k",
  header: { type: "header", format: "f", kb_id: "k", daemon_key: "d" },
  events: [],
  head: null,
  next_cursor,
});
const asRoot = (n: Nodo) => n as unknown as HTMLElement;
/**
 * Lanza el evento `tipo` en `n`; sin oyente, falla (con «?.()» una prueba
 * pasaría sin él).
 */
function emitir(n: Nodo, tipo: string, ev: unknown = {}): void {
  const oyente = n.on.get(tipo);
  if (oyente === undefined) throw new Error(`sin oyente de «${tipo}»`);
  oyente(ev);
}

describe("las partes de la página de revisiones se desmontan", () => {
  it("los eventos dejan de leerse", async () => {
    // Without unmounting, the next page is asked for: the answer below is a readable one.
    const control = server();
    const other = raiz();
    montarHistoria(asRoot(other), { kb: "k", pedir: control.pedir });
    emitir(other.querySelector("#historia-form"), "submit", { preventDefault: () => undefined });
    await control.answer(events("more"));
    expect(control.asked).toHaveLength(2);

    const s = server();
    const r = raiz();
    const view = montarHistoria(asRoot(r), { kb: "k", pedir: s.pedir });
    emitir(r.querySelector("#historia-form"), "submit", { preventDefault: () => undefined });
    view.desmontar();
    await s.answer(events("more"));
    expect(s.asked).toEqual(["kb/review.events"]);
  });

  it("la lista maestra deja de leerse y no imprime nada después", async () => {
    // Sin desmontar, sí imprime al acabar de leer (el control: la prueba de abajo ve algo).
    const control = server();
    const otra = raiz();
    const impreso = vi.fn();
    vi.stubGlobal("print", impreso);
    montarListaMaestra(asRoot(otra), { kb: "k", pedir: control.pedir });
    await control.answer({ kb_id: "k", rows: [], next_cursor: "more" });
    emitir(otra.querySelector("#en-vigor-imprimir"), "click");
    await control.answer({ kb_id: "k", rows: [], next_cursor: null });
    await new Promise((ok) => setTimeout(ok, 0));
    expect(impreso).toHaveBeenCalledTimes(1);

    const s = server();
    const r = raiz();
    const printed = vi.fn();
    vi.stubGlobal("print", printed);
    const view = montarListaMaestra(asRoot(r), { kb: "k", pedir: s.pedir });
    await s.answer({ kb_id: "k", rows: [], next_cursor: "more" });
    emitir(r.querySelector("#en-vigor-imprimir"), "click", {});
    view.desmontar();
    await s.answer({ kb_id: "k", rows: [], next_cursor: null });
    expect(printed).not.toHaveBeenCalled();
  });

  it.each([
    [
      "the master list",
      montarListaMaestra,
      null,
      "#en-vigor-imprimir",
      { kb_id: "k", rows: [], next_cursor: null },
    ],
    [
      "the policy",
      montarPolitica,
      "#politica-ver",
      "#politica-imprimir",
      {
        kb_id: "k",
        policy: {
          review_enabled: false,
          required_acts: [],
          in_force_on_approval: false,
          approval_requires_rendered_pdf: false,
          approval_requires_mfa: false,
          approval_record: "act",
          reauth_max_age_secs: null,
          attachment_retention_days: null,
          code_prefixes: [],
          reviewers: [],
          approvers: [],
        },
        you: { may_set_policy: false, owner: true, capacities: [] },
        owner_kind: "person",
      },
    ],
  ] as const)("%s leaves nothing on the window", async (_name, mount, open, print, result) => {
    const s = server();
    const r = raiz();
    const view = mount(asRoot(r), { kb: "k", pedir: s.pedir });
    // Only the policy is opened first (the master list has no such button).
    if (open !== null) emitir(r.querySelector(open), "click", {});
    await s.answer(result);
    emitir(r.querySelector(print), "click", {});
    await new Promise((ok) => setTimeout(ok, 0));
    expect(inWindow.size).toBe(1);
    expect(bodyClasses.size).toBe(1);
    view.desmontar();
    expect(inWindow.size).toBe(0);
    expect(bodyClasses.size).toBe(0);
  });

  it("las solicitudes pendientes no se vuelven a leer", async () => {
    const s = server();
    const r = raiz();
    const view = montarRevision(asRoot(r), { kb: "k", pedir: s.pedir });
    view.desmontar();
    await s.answer({ kb_id: "k", requests: [], next_cursor: null });
    emitir(r.querySelector("#pendientes-mas"), "click", {});
    expect(s.asked).toEqual(["kb/review.pending"]);
    expect(r.dataset["listo"]).toBeUndefined();
  });

  // app.ts runs on import and cannot be mounted here: its wiring is read from the source.
  it("app.ts desmonta las cuatro y suelta la sección de la política", () => {
    const app = sinComentarios(
      readFileSync(new URL("../../src/editor/app.ts", import.meta.url), "utf8"),
    );
    const view = /if \(r\.vista === "revisiones"\) \{([\s\S]*?)\n {2}\}/.exec(app)?.[1];
    const unmount = /desmontar = \(\) => \{([\s\S]*?)\};/.exec(view ?? "")?.[1];
    for (const part of ["pendientes", "listaMaestra", "historia", "politica"])
      expect(unmount).toContain(`${part}.desmontar();`);
    expect(unmount).toContain("seccionPolitica = undefined;");
  });
});
