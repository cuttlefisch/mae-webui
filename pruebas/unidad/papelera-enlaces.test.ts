// SPDX-License-Identifier: GPL-3.0-or-later
// El diálogo de borrar una página dice cuántas páginas enlazan a ella (ADR-125 D2 de MAE;
// src/editor/vista-paginas.ts): la cuenta de la respuesta de kb/query.links, sus palabras en los dos
// idiomas, y el diálogo con un DOM mínimo hecho aquí (las pruebas de unidad corren sin DOM). Lo que
// se guarda: no saber nunca se dice «ninguna», una respuesta tardía no se pinta, y borrar no espera a
// la cuenta.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CONTROLS_TEXT } from "../../src/editor/textos-controles.ts";
import {
  cuentaDeEnlaces,
  montarBorrarPagina,
  textoDeEnlaces,
} from "../../src/editor/vista-paginas.ts";

/** Una respuesta de kb/query.links como la da MAE (daemon/src/kb_query.rs), con `links_to`. */
function respuesta(linksTo: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kb_id: "kb-1",
    node_id: "n-0",
    encryption: "none",
    links_from: [],
    links_to: linksTo,
    edges_from: [],
    edges_to: [],
    truncated: false,
    ...extra,
  };
}

describe("cuentaDeEnlaces", () => {
  it("0, 1 y n: la longitud de links_to, sin filtrar", () => {
    expect(cuentaDeEnlaces(respuesta([]))).toBe(0);
    expect(cuentaDeEnlaces(respuesta(["a"]))).toBe(1);
    expect(cuentaDeEnlaces(respuesta(["a", "b", "c", "d", "e", "f", "g"]))).toBe(7);
    // La propia página entre las que enlazan: cuenta igual que incoming_links al borrar.
    expect(cuentaDeEnlaces(respuesta(["n-0", "a"]))).toBe(2);
  });
  it("una KB cifrada o una lectura con tope: no se sabe", () => {
    const e2e = respuesta([], { encryption: "e2e", unavailable_reason: "e2e" });
    expect(cuentaDeEnlaces(e2e)).toBeUndefined();
    expect(cuentaDeEnlaces(respuesta(["a", "b"], { truncated: true }))).toBeUndefined();
  });
  it("otra forma: no se sabe", () => {
    const sinTruncated = respuesta(["a"]);
    delete sinTruncated.truncated;
    const sinCifrado = respuesta(["a"]);
    delete sinCifrado.encryption;
    for (const r of [
      respuesta("a"),
      respuesta({ length: 1 }),
      respuesta(undefined),
      respuesta(["a", 2]),
      respuesta([null]),
      respuesta(["a"], { truncated: "false" }),
      respuesta(["a"], { truncated: 0 }),
      sinTruncated,
      sinCifrado,
      null,
      undefined,
      "3",
      3,
      [],
    ]) {
      expect(cuentaDeEnlaces(r), JSON.stringify(r)).toBeUndefined();
    }
  });
  it("las claves que no usa no cuentan", () => {
    expect(cuentaDeEnlaces(respuesta(["a"], { otra: { cualquier: "cosa" } }))).toBe(1);
  });
});

describe("textoDeEnlaces", () => {
  it("es y en: ninguna, una, n; nada si no se sabe", () => {
    const es = CONTROLS_TEXT.es.deletePage.incomingLinks;
    const en = CONTROLS_TEXT.en.deletePage.incomingLinks;
    expect(textoDeEnlaces(0, es)).toBe("Ninguna página enlaza a esta.");
    expect(textoDeEnlaces(1, es)).toBe("1 página enlaza a esta: el enlace quedará sin destino.");
    expect(textoDeEnlaces(4, es)).toBe(
      "4 páginas enlazan a esta: sus enlaces quedarán sin destino.",
    );
    expect(textoDeEnlaces(0, en)).toBe("No page links to this one.");
    expect(textoDeEnlaces(1, en)).toBe("1 page links to this one: its link will have no target.");
    expect(textoDeEnlaces(12, en)).toBe(
      "12 pages link to this one: their links will have no target.",
    );
    expect(textoDeEnlaces(undefined, es)).toBe("");
    expect(textoDeEnlaces(undefined, en)).toBe("");
  });
});

// --- El diálogo, con un DOM mínimo -----------------------------------------------------------------

type Oyente = (ev: { preventDefault(): void }) => void;

/** Lo que montarBorrarPagina y dialogos.ts usan de un elemento. */
class Elemento {
  textContent = "";
  hidden = false;
  disabled = false;
  localName = "div";
  readonly hijos = new Map<string, Elemento>();
  private readonly oyentes = new Map<string, Set<Oyente>>();
  addEventListener(tipo: string, f: Oyente): void {
    const s = this.oyentes.get(tipo) ?? new Set<Oyente>();
    s.add(f);
    this.oyentes.set(tipo, s);
  }
  removeEventListener(tipo: string, f: Oyente): void {
    this.oyentes.get(tipo)?.delete(f);
  }
  emitir(tipo: string): void {
    for (const f of this.oyentes.get(tipo) ?? []) f({ preventDefault: () => undefined });
  }
  querySelector(sel: string): Elemento | null {
    return this.hijos.get(sel) ?? null;
  }
  querySelectorAll(): Elemento[] {
    return [];
  }
  setAttribute(): void {}
  removeAttribute(): void {}
  focus(): void {}
}

// vista-paginas.ts mira `raiz instanceof Document`: sin DOM, un Document de aquí.
const documentoAntes = (globalThis as { Document?: unknown }).Document;
class Documento extends Elemento {}
beforeAll(() => {
  (globalThis as { Document?: unknown }).Document = Documento;
});
afterAll(() => {
  (globalThis as { Document?: unknown }).Document = documentoAntes;
});

/** Una promesa que se cumple o se rechaza desde fuera. */
function aplazada(): {
  promesa: Promise<unknown>;
  cumplir: (v: unknown) => void;
  rechazar: (e: unknown) => void;
} {
  let cumplir: (v: unknown) => void = () => undefined;
  let rechazar: (e: unknown) => void = () => undefined;
  const promesa = new Promise<unknown>((c, r) => {
    cumplir = c;
    rechazar = r;
  });
  return { promesa, cumplir, rechazar };
}

/** Deja correr lo que espera a una promesa ya cumplida. */
async function vaciar(): Promise<void> {
  await new Promise((hecho) => setTimeout(hecho, 0));
}

function montar(contar: () => Promise<unknown>) {
  const doc = new Documento();
  const el = (sel: string) => {
    const e = new Elemento();
    doc.hijos.set(sel, e);
    return e;
  };
  const boton = el("#borrar-pagina");
  el("#borrar-pagina-aviso");
  const dialogo = el("#dialogo-borrar-pagina");
  const form = new Elemento();
  dialogo.hijos.set("form", form);
  el("#titulo-borrar-pagina");
  const cancelar = el("#cancelar-borrar-pagina");
  const confirmar = el("#confirmar-borrar-pagina");
  const enlaces = el("#enlaces-borrar-pagina");
  let borradas = 0;
  const desmontar = montarBorrarPagina(
    doc as unknown as ParentNode,
    () => {
      borradas += 1;
      return new Promise<void>(() => undefined);
    },
    "/indice",
    () => "La página",
    contar,
  );
  return {
    boton,
    dialogo,
    form,
    cancelar,
    confirmar,
    enlaces,
    desmontar,
    borradas: () => borradas,
  };
}

const EN = CONTROLS_TEXT.en.deletePage.incomingLinks;

describe("montarBorrarPagina: la cuenta en el diálogo", () => {
  it("la cuenta que llega con el diálogo abierto se dice", async () => {
    const d = montar(() => Promise.resolve(respuesta(["a", "b", "c"])));
    d.boton.emitir("click");
    expect(d.enlaces.hidden).toBe(true);
    await vaciar();
    expect(d.enlaces.textContent).toBe(EN.many(3));
    expect(d.enlaces.hidden).toBe(false);
  });

  it("ninguna página: se dice «ninguna», porque se sabe", async () => {
    const d = montar(() => Promise.resolve(respuesta([])));
    d.boton.emitir("click");
    await vaciar();
    expect(d.enlaces.textContent).toBe(EN.none);
    expect(d.enlaces.hidden).toBe(false);
  });

  it("una cuenta tardía, tras cancelar, no se pinta", async () => {
    const a = aplazada();
    const d = montar(() => a.promesa);
    d.boton.emitir("click");
    d.cancelar.emitir("click");
    a.cumplir(respuesta(["a", "b"]));
    await vaciar();
    expect(d.enlaces.textContent).toBe("");
    expect(d.enlaces.hidden).toBe(true);
  });

  it("una cuenta tardía, tras cerrar con Esc (wa-hide) o el nativo (close), no se pinta", async () => {
    for (const evento of ["wa-hide", "close"]) {
      const a = aplazada();
      const d = montar(() => a.promesa);
      d.boton.emitir("click");
      d.dialogo.emitir(evento);
      a.cumplir(respuesta(["a"]));
      await vaciar();
      expect(d.enlaces.textContent, evento).toBe("");
    }
  });

  it("al volver a abrir, solo cuenta la respuesta de esta apertura", async () => {
    const [primera, segunda] = [aplazada(), aplazada()];
    const cola = [primera.promesa, segunda.promesa];
    const d = montar(() => cola.shift() ?? Promise.reject(new Error("una pedida de más")));
    d.boton.emitir("click");
    d.cancelar.emitir("click");
    d.boton.emitir("click");
    primera.cumplir(respuesta(["a", "b", "c", "d", "e"]));
    await vaciar();
    expect(d.enlaces.textContent).toBe("");
    segunda.cumplir(respuesta(["a"]));
    await vaciar();
    expect(d.enlaces.textContent).toBe(EN.one);
  });

  it("al volver a abrir, la cuenta de la vez anterior no se queda", async () => {
    const [primera, segunda] = [aplazada(), aplazada()];
    const cola = [primera.promesa, segunda.promesa];
    const d = montar(() => cola.shift() ?? Promise.reject(new Error("una pedida de más")));
    d.boton.emitir("click");
    primera.cumplir(respuesta(["a", "b"]));
    await vaciar();
    expect(d.enlaces.textContent).toBe(EN.many(2));
    d.cancelar.emitir("click");
    d.boton.emitir("click");
    expect(d.enlaces.textContent).toBe("");
    expect(d.enlaces.hidden).toBe(true);
  });

  it("un error, una KB cifrada o un tope: nunca «ninguna», nada", async () => {
    const casos: (() => Promise<unknown>)[] = [
      () => Promise.reject(new Error("caída")),
      () => Promise.resolve(respuesta([], { encryption: "e2e" })),
      () => Promise.resolve(respuesta([], { truncated: true })),
      () => Promise.resolve(respuesta({})),
      () => {
        throw new Error("antes de pedir");
      },
    ];
    for (const contar of casos) {
      const d = montar(contar);
      d.boton.emitir("click");
      await vaciar();
      expect(d.enlaces.textContent).toBe("");
      expect(d.enlaces.hidden).toBe(true);
    }
  });

  it("borrar no espera a la cuenta: se confirma con la cuenta aún pedida", () => {
    const d = montar(() => aplazada().promesa);
    d.boton.emitir("click");
    expect(d.confirmar.disabled).toBe(false);
    d.form.emitir("submit");
    expect(d.borradas()).toBe(1);
  });

  it("desmontado, una cuenta tardía no se pinta", async () => {
    const a = aplazada();
    const d = montar(() => a.promesa);
    d.boton.emitir("click");
    d.desmontar();
    a.cumplir(respuesta(["a"]));
    await vaciar();
    expect(d.enlaces.textContent).toBe("");
  });
});
