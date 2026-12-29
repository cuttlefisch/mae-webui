// SPDX-License-Identifier: GPL-3.0-or-later
// Repintar la lista de pendientes (src/editor/revision-vista.ts) no pierde lo escrito ni el PDF
// elegido: el artículo de una solicitud que no cambia es el mismo. Sin navegador: un DOM de mentira.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { montarRevision } from "../../src/editor/revision-vista.ts";

const example = (f: string) =>
  (
    JSON.parse(readFileSync(new URL(`../datos/revisiones/${f}`, import.meta.url), "utf8")) as {
      examples: { response: { result: Record<string, unknown> } }[];
    }
  ).examples[0]?.response;

class Fake {
  children: (Fake | string)[] = [];
  dataset: Record<string, string> = {};
  value = "";
  type = "";
  textContent = "";
  files: unknown[] = [];
  disabled = false;
  hidden = false;
  isConnected = true;
  private listeners = new Map<string, () => void>();
  readonly tag: string;
  constructor(tag = "div") {
    this.tag = tag;
  }
  get tHead() {
    return this.all().find((e) => e.tag === "thead");
  }
  get tBodies() {
    return this.all().filter((e) => e.tag === "tbody");
  }
  all(): Fake[] {
    return this.children.flatMap((c) => (c instanceof Fake ? [c, ...c.all()] : []));
  }
  append(...n: (Fake | string)[]) {
    this.children.push(...n);
  }
  prepend(...n: (Fake | string)[]) {
    this.children.unshift(...n);
  }
  replaceChildren(...n: (Fake | string)[]) {
    this.children = n;
  }
  querySelectorAll(): Fake[] {
    return [];
  }
  setAttribute() {}
  focus() {}
  addEventListener(type: string, f: () => void) {
    this.listeners.set(type, f);
  }
  emit(type: string) {
    this.listeners.get(type)?.();
  }
}

beforeEach(() => {
  vi.stubGlobal("document", { createElement: (tag: string) => new Fake(tag) });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const settle = () => new Promise((r) => setTimeout(r, 0));

async function mount(
  o: {
    hrefRevision?: (node: string, revision: string) => string;
    /** La respuesta a kb/query.get (el título de una revisión); sin ella, la de siempre. */
    get?: (params: { revision?: string }) => Response;
  } = {},
) {
  const first = example("pending.json")?.result as { requests: object[] };
  const elements = new Map<string, Fake>();
  const byId = (sel: string) => {
    const e = elements.get(sel) ?? new Fake();
    elements.set(sel, e);
    return e;
  };
  const view = montarRevision({ querySelector: byId, dataset: {} } as unknown as HTMLElement, {
    kb: "kb1",
    language: "en",
    ...(o.hrefRevision ? { hrefRevision: o.hrefRevision } : {}),
    pedir: (_u, init) => {
      const c = JSON.parse(init.body as string) as {
        id: number;
        method: string;
        params: { cursor?: string; revision?: string };
      };
      if (c.method === "kb/query.get" && o.get) return Promise.resolve(o.get(c.params));
      const body =
        c.method === "kb/review.reject"
          ? example("reject.json")
          : {
              jsonrpc: "2.0",
              result:
                c.params.cursor === undefined
                  ? { ...first, next_cursor: "next" }
                  : {
                      ...first,
                      requests: [{ ...first.requests[0], request_id: "rq-2" }],
                      next_cursor: null,
                    },
            };
      return Promise.resolve(
        new Response(JSON.stringify({ ...body, id: c.id }), {
          headers: { "Content-Type": "application/json" },
        }),
      );
    },
  });
  await view.cargada;
  const rows = () => byId("#pendientes").children as Fake[];
  const find = (match: (e: Fake) => boolean) => {
    const e = rows()[0]?.all().find(match);
    if (!e) throw new Error("not found");
    return e;
  };
  const more = async () => {
    byId("#pendientes-mas").emit("click");
    await settle();
  };
  return { rows, find, more };
}

describe("repintar la lista de pendientes", () => {
  it("un título que no se pudo leer se vuelve a leer al repintar, sin rehacer el artículo", async () => {
    const base = example("query_get_revision.json")?.result as {
      revision: Record<string, unknown>;
    };
    const lecturas: string[] = [];
    const get = (params: { revision?: string }) => {
      const rv = params.revision ?? "";
      lecturas.push(rv);
      if (rv === "rv-01a7c2-1" && lecturas.filter((x) => x === rv).length === 1)
        return new Response("", { status: 503 });
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { ...base, title: `T:${rv}`, revision: { ...base.revision, revision_id: rv } },
        }),
        { headers: { "Content-Type": "application/json" } },
      );
    };
    const m = await mount({ hrefRevision: (n, r) => `/r/${n}/${r}`, get });
    for (let i = 0; i < 20; i++) await settle();
    const antes = m.rows()[0];
    const titulo = () =>
      m
        .rows()[0]
        ?.all()
        .find((e) => e.tag === "bdi" && e.textContent.includes("rv-01a7c2-1"));
    expect(titulo()).toBeUndefined();
    await m.more();
    for (let i = 0; i < 20; i++) await settle();
    expect(m.rows()[0]).toBe(antes);
    expect(lecturas.filter((x) => x === "rv-01a7c2-1")).toHaveLength(2);
    expect(titulo()?.textContent).toBe("T:rv-01a7c2-1");
  });

  it("«Más» no pierde el motivo escrito", async () => {
    const m = await mount();
    m.find((e) => e.dataset["accion"] === "rechazar").emit("click");
    m.find((e) => e.tag === "textarea").value = "Falta el anexo.";
    await m.more();
    expect(m.rows()).toHaveLength(2);
    expect(m.find((e) => e.tag === "textarea").value).toBe("Falta el anexo.");
  });

  it("«Más» no pierde el PDF elegido", async () => {
    const m = await mount();
    m.find((e) => e.dataset["adjunto"] !== undefined).emit("click");
    const input = m.find((e) => e.type === "file");
    input.files = [{ size: 10 }];
    await m.more();
    expect(m.find((e) => e.type === "file")).toBe(input);
  });

  it("tras un acto, su fila se rehace aunque la solicitud vuelva igual", async () => {
    const m = await mount();
    const before = m.rows()[0];
    m.find((e) => e.dataset["accion"] === "rechazar").emit("click");
    const reason = m.find((e) => e.tag === "textarea");
    reason.value = "Falta el anexo.";
    reason.emit("input");
    m.find((e) => e.tag === "button" && e.textContent.startsWith("Confirm")).emit("click");
    await settle();
    expect(m.rows()[0]).not.toBe(before);
  });
});
