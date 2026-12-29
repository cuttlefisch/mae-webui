// SPDX-License-Identifier: GPL-3.0-or-later
// Al enlazar, los títulos que se ofrecen y el texto que se escribe son solo los del índice de la KB
// de la página: un título de otra KB que la persona puede leer (una personal) no llega a una página
// de esta. El camino de verdad: dos KB, cada una con su SharedWorker (nombreTrabajador), su
// proveedor y su índice; la fuente del buscador, el buscador (abrirBuscador) y la orden
// (abrirEnlace). El DOM es lo justo que usa el buscador. No cubre cómo vista-nodo.ts une el índice
// de la pestaña con la fuente.
import { EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import { abrirBuscador, type FuenteNodos, fuenteDeNodos } from "../../src/editor/buscador-nodos.ts";
import { Despachador } from "../../src/editor/despacho.ts";
import { formatoALaVista } from "../../src/editor/formato-cm.ts";
import { abrirEnlace, atajoEnlace } from "../../src/editor/ordenes-cm.ts";
import { nombreTrabajador } from "../../src/editor/parametros.ts";
import { ClientePestana } from "../../src/editor/pestana.ts";
import { ProveedorMae } from "../../src/editor/proveedor.ts";
import { DemonioFalso } from "../comun/demonio-falso.ts";

const FINGERPRINT = "SHA256:huella-de-a";
const CANARY = "Canario privado de B";
const SHARED_ID = "comun";

const providers: ProveedorMae[] = [];
const channels: MessageChannel[] = [];
afterEach(() => {
  for (const p of providers.splice(0)) p.cerrar();
  for (const c of channels.splice(0)) {
    c.port1.close();
    c.port2.close();
  }
});

function daemon(kb: string, titles: Record<string, string>): DemonioFalso {
  const d = new DemonioFalso(
    kb,
    Object.fromEntries(Object.keys(titles).map((id) => [id, ""])),
    FINGERPRINT,
  );
  for (const [id, title] of Object.entries(titles)) d.renombrar(id, title);
  return d;
}

/** Un navegador: un SharedWorker por nombre, como los distingue el de verdad. */
function browser(daemons: readonly DemonioFalso[]) {
  const workers = new Map<string, Despachador>();
  /** Abre una pestaña de `kb` y da la fuente del buscador cuando ha llegado su índice. */
  return async (kb: string): Promise<FuenteNodos> => {
    const config = { editor: "editor-a", kb, url: "ws://falso" };
    const name = nombreTrabajador(config as Parameters<typeof nombreTrabajador>[0]);
    let worker = workers.get(name);
    if (!worker) {
      worker = new Despachador((c) => {
        const d = daemons.find((x) => x.kb === c.kb);
        if (!d) throw new Error(`sin KB ${c.kb}`);
        const p = new ProveedorMae({
          kb: c.kb,
          conectar: () => d.conectar(FINGERPRINT),
          espera: () => 5,
        });
        providers.push(p);
        return p;
      });
      workers.set(name, worker);
    }
    const channel = new MessageChannel();
    channels.push(channel);
    worker.conectar(channel.port1);
    const client = new ClientePestana(channel.port2, config);
    const source = fuenteDeNodos();
    await new Promise<void>((resolve) => {
      client.alIndice = (nodes) => {
        source.poner(nodes);
        resolve();
      };
      client.pedirIndice();
    });
    return source;
  };
}

class FakeElement {
  children: (FakeElement | string)[] = [];
  value = "";
  id = "";
  private readonly attributes = new Map<string, string>();
  private readonly listeners = new Map<string, (e: unknown) => void>();
  readonly ownerDocument: FakeDocument;
  constructor(ownerDocument: FakeDocument) {
    this.ownerDocument = ownerDocument;
  }
  get textContent(): string {
    return this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("");
  }
  set textContent(t: string) {
    this.children = [t];
  }
  append(...c: (FakeElement | string)[]) {
    this.children.push(...c);
  }
  replaceChildren(...c: FakeElement[]) {
    this.children = c;
  }
  setAttribute(k: string, v: string) {
    this.attributes.set(k, v);
  }
  getAttribute(k: string) {
    return this.attributes.get(k);
  }
  removeAttribute(k: string) {
    this.attributes.delete(k);
  }
  addEventListener(type: string, f: (e: unknown) => void) {
    this.listeners.set(type, f);
  }
  fire(type: string, event: Record<string, unknown> = {}) {
    this.listeners.get(type)?.({ preventDefault: () => undefined, ...event });
  }
  /** Este y todo lo de dentro. */
  all(): FakeElement[] {
    return [this, ...this.children.flatMap((c) => (typeof c === "string" ? [] : c.all()))];
  }
  querySelectorAll() {
    return this.all().filter((e) => e.getAttribute("role") === "option");
  }
  showModal() {}
  close() {}
  focus() {}
  scrollIntoView() {}
  remove() {
    this.ownerDocument.body.children = this.ownerDocument.body.children.filter((c) => c !== this);
  }
}

class FakeDocument {
  readonly body: FakeElement = new FakeElement(this);
  createElement() {
    return new FakeElement(this);
  }
  createTextNode(t: string) {
    const n = new FakeElement(this);
    n.textContent = t;
    return n;
  }
  getElementById(id: string) {
    return this.body.all().find((e) => e.id === id) ?? null;
  }
}

/**
 * Enlaza en una página vacía con el buscador sobre `source`: escribe `query`, lee las opciones y
 * elige la primera con Intro. Lo ofrecido (el texto de cada opción) y lo que queda en la página.
 */
async function link(source: FuenteNodos, query: string) {
  const fake = new FakeDocument();
  const choose = () => abrirBuscador(fake.body as unknown as HTMLElement, source);
  const view = {
    state: EditorState.create({
      extensions: [
        formatoALaVista({ formatear: () => Promise.resolve([]), inicial: () => true }),
        atajoEnlace(choose),
      ],
    }),
    dispatch(spec: TransactionSpec) {
      view.state = view.state.update(spec).state;
    },
    focus() {},
  };
  let chosen: ReturnType<typeof choose> | undefined;
  abrirEnlace(view as unknown as EditorView, () => (chosen = choose()));
  const input = fake.body.all().find((e) => e.getAttribute("role") === "combobox");
  if (!input || !chosen) throw new Error("el buscador no se abrió");
  input.value = query;
  input.fire("input");
  const offered = fake.body.querySelectorAll().map((o) => o.textContent);
  input.fire("keydown", { key: "Enter" });
  // Sin opciones, Intro no hace nada: Escape lo cierra.
  if (offered.length === 0) input.fire("keydown", { key: "Escape" });
  await chosen;
  await Promise.resolve();
  return { offered, text: view.state.doc.toString() };
}

describe("el enlace solo ofrece y escribe los títulos de la KB de la página", () => {
  async function twoKbs() {
    const open = browser([
      daemon("kb-a", { [SHARED_ID]: "Acta pública de A", "solo-a": "Guía de A" }),
      daemon("kb-b", { [SHARED_ID]: "Acta privada de B", "solo-b": CANARY }),
    ]);
    // La privada primero: su índice ya está en el navegador cuando se enlaza en A.
    const sourceB = await open("kb-b");
    const sourceA = await open("kb-a");
    return { sourceA, sourceB };
  }

  it("ofrece solo las páginas de A, y el canario de B ni se ofrece ni se escribe", async () => {
    const { sourceA, sourceB } = await twoKbs();
    // El canario existe y el buscador lo daría con la fuente de B.
    expect((await link(sourceB, "canario")).text).toBe(`[[id:solo-b][${CANARY}]]`);

    const all = await link(sourceA, "");
    expect([...all.offered].sort()).toEqual(["Acta pública de A", "Guía de A"]);
    expect(all.text).not.toContain(CANARY);
    expect(await link(sourceA, "canario")).toEqual({ offered: [], text: "" });
  });

  it("con el mismo ID en las dos KB, se ofrece y se escribe el título de A", async () => {
    const { sourceA } = await twoKbs();
    expect(await link(sourceA, "acta")).toEqual({
      offered: ["Acta pública de A"],
      text: `[[id:${SHARED_ID}][Acta pública de A]]`,
    });
  });
});
