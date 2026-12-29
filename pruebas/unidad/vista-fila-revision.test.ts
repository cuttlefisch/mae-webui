// SPDX-License-Identifier: GPL-3.0-or-later
// La versión que se pide revisar (src/editor/vista-fila-revision.ts): la de ahora, no la de cuando se
// pintó la fila. Sin navegador: un DOM de mentira con lo justo que usa la fila.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REVISION_TEXT } from "../../src/editor/textos-revision.ts";
import { ESPERA_REPINTADO_MS, montarFilaRevision } from "../../src/editor/vista-fila-revision.ts";

const T = REVISION_TEXT.en;
const leer = (f: string) =>
  JSON.parse(readFileSync(new URL(`../datos/revisiones/${f}`, import.meta.url), "utf8")) as {
    examples: { name: string; response: { result: Record<string, unknown> } }[];
    refusals?: { case?: string; name?: string; response: object }[];
  };
const conRevision = leer("status.json").examples.find(
  (x) => x.name === "in force, with a newer draft in review",
);
const REQUEST = leer("request.json");
const cambio = REQUEST.refusals?.find((x) => (x.case ?? x.name) === "the working copy moved on");

class Elemento {
  id = "";
  type = "";
  className = "";
  href = "";
  value = "";
  textContent = "";
  hidden = false;
  disabled = false;
  open = false;
  hijos: unknown[] = [];
  private oyentes = new Map<string, (e: Event) => void>();
  readonly ownerDocument: Documento;
  constructor(doc: Documento) {
    this.ownerDocument = doc;
  }
  querySelectorAll(): Elemento[] {
    return [];
  }
  setAttribute() {}
  focus() {}
  append(...n: unknown[]) {
    this.hijos.push(...n);
  }
  prepend() {}
  replaceChildren(...n: unknown[]) {
    this.hijos = n;
  }
  querySelector(sel: string): unknown {
    if (sel === "#fila-revision") return this.ownerDocument.getElementById("fila-revision");
    if (sel === "form") return this.ownerDocument.getElementById("form");
    // El botón de cerrar, ya puesto; el enlace de la fila, sin foco que comprobar.
    return sel === ".dialogo-cerrar" ? {} : null;
  }
  addEventListener(tipo: string, f: (e: Event) => void) {
    this.oyentes.set(tipo, f);
  }
  removeEventListener(tipo: string) {
    this.oyentes.delete(tipo);
  }
  emitir(tipo: string) {
    this.oyentes.get(tipo)?.(new Event(tipo, { cancelable: true }));
  }
}
class AreaDeTexto extends Elemento {}
class Campo extends Elemento {}
class Boton extends Elemento {}

class Documento {
  private porId = new Map<string, Elemento>();
  createElement(tag: string): Elemento {
    return tag === "button" ? new Boton(this) : new Elemento(this);
  }
  getElementById(id: string): Elemento {
    let e = this.porId.get(id);
    if (!e) {
      const Clase =
        id === "motivo-pedir-revision"
          ? AreaDeTexto
          : id === "nombre-pedir-revision"
            ? Campo
            : id === "enviar-pedir-revision" || id === "cancelar-pedir-revision"
              ? Boton
              : Elemento;
      e = new Clase(this);
      // Un <dialog>: abierto al pintarlo openDialog (aquí, ya).
      if (id === "dialogo-pedir-revision") e.open = true;
      this.porId.set(id, e);
    }
    return e;
  }
}

beforeEach(() => {
  vi.stubGlobal("HTMLTextAreaElement", AreaDeTexto);
  vi.stubGlobal("HTMLInputElement", Campo);
  vi.stubGlobal("HTMLButtonElement", Boton);
  vi.stubGlobal("addEventListener", () => undefined);
  vi.stubGlobal("removeEventListener", () => undefined);
  vi.stubGlobal("location", { pathname: "/" });
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** `failure`: lo que contesta el servidor a kb/review.request, en vez de MAE. */
function montar(failure?: () => Promise<Response>) {
  if (!conRevision) throw new Error("falta el ejemplo de kb/review.status");
  const estado = { version: "v1", draft: true };
  const pedidos: string[] = [];
  const negativas: object[] = [];
  let guardado: () => void = () => undefined;
  const doc = new Documento();
  const el = (id: string) => doc.getElementById(id);
  const raiz = doc.createElement("div");
  const desmontar = montarFilaRevision(raiz as unknown as ParentNode, {
    kb: "kb1",
    nodo: "n1",
    revisiones: "/r",
    language: "en",
    alGuardado: (f) => {
      guardado = f;
      return () => undefined;
    },
    pedir: (_u, init) => {
      const c = JSON.parse(init.body as string) as {
        id: number;
        method: string;
        params: { nodes: { version: string }[] };
      };
      let cuerpo: object;
      if (c.method === "kb/review.request" && failure) return failure();
      if (c.method === "kb/review.request") {
        pedidos.push(c.params.nodes[0]?.version ?? "");
        cuerpo = negativas.shift() ?? REQUEST.examples[0]?.response ?? {};
      } else {
        const r = structuredClone(conRevision.response);
        Object.assign(r.result, {
          in_review: null,
          draft: estado.draft,
          working_version: estado.version,
        });
        cuerpo = r;
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ...cuerpo, id: c.id }), {
          headers: { "Content-Type": "application/json" },
        }),
      );
    },
  });
  const quieto = () => vi.advanceTimersByTimeAsync(0);
  const boton = () => el("fila-revision").hijos.find((h): h is Boton => h instanceof Boton) ?? null;
  const enviar = async () => {
    el("form").emitir("submit");
    await quieto();
  };
  const abrir = async () => {
    boton()?.emitir("click");
    await quieto();
    el("motivo-pedir-revision").value = "Motivo.";
  };
  return {
    estado,
    pedidos,
    negativas,
    el,
    quieto,
    boton,
    abrir,
    enviar,
    desmontar,
    guardar: () => {
      guardado();
    },
  };
}

describe("la versión que se pide revisar", () => {
  it("es la leída al mandar, no la de cuando se pintó la fila ni la de abrir el diálogo", async () => {
    const m = montar();
    await m.quieto();
    await m.abrir();
    m.estado.version = "v2";
    await m.enviar();
    expect(m.pedidos).toEqual(["v2"]);
  });

  it("tras stale_version: se dice, el diálogo sigue y el siguiente envío lleva la nueva", async () => {
    if (!cambio) throw new Error("falta la negativa");
    const m = montar();
    await m.quieto();
    await m.abrir();
    m.negativas.push(cambio.response);
    await m.enviar();
    expect(m.el("error-pedir-revision").textContent).toBe(T.request.refusals["stale_version"]);
    expect(m.el("enviar-pedir-revision").disabled).toBe(false);
    m.estado.version = "v2";
    await m.enviar();
    expect(m.pedidos).toEqual(["v1", "v2"]);
  });

  it("cerrado mientras se lee la versión: no se manda", async () => {
    const m = montar();
    await m.quieto();
    await m.abrir();
    m.el("form").emitir("submit");
    m.el("dialogo-pedir-revision").open = false;
    await m.quieto();
    expect(m.pedidos).toEqual([]);
  });

  it("al quedar guardado, la fila se repinta una vez pasada la espera: sale el botón", async () => {
    const m = montar();
    m.estado.draft = false;
    // La lectura del montaje ya salió con draft true (el botón está); guardado sin cambios, se quita.
    await m.quieto();
    m.guardar();
    await vi.advanceTimersByTimeAsync(ESPERA_REPINTADO_MS);
    expect(m.boton()).toBeNull();
    m.estado.draft = true;
    m.guardar();
    await vi.advanceTimersByTimeAsync(ESPERA_REPINTADO_MS - 1);
    expect(m.boton()).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(m.boton()).not.toBeNull();
    m.desmontar();
  });
});

describe("el error al pedir la revisión", () => {
  async function fallar(response: () => Promise<Response>) {
    const m = montar(response);
    await m.quieto();
    await m.abrir();
    await m.enviar();
    const e = m.el("error-pedir-revision");
    return [e.hijos[0], (e.hijos[1] as Elemento | undefined)?.textContent];
  }

  it("una negativa del servidor, con su texto del catálogo", async () => {
    expect(await fallar(() => Promise.resolve(new Response("", { status: 429 })))).toEqual([
      `${T.page.errors["http_429"] ?? "?"} `,
      "http_429",
    ]);
  });

  it("sin servidor: se dice, y no como una negativa de MAE", async () => {
    expect(await fallar(() => Promise.reject(new TypeError("Failed to fetch")))).toEqual([
      `${T.page.noServer} `,
      "Failed to fetch",
    ]);
  });
});
