// SPDX-License-Identifier: GPL-3.0-or-later
// La vista de un nodo (src/editor/vista-nodo.ts) cuando la página no se abre porque la sesión terminó:
// lo dice con el texto del catálogo en el idioma de la interfaz (por su `motivoSesion`), no con el
// detalle que llega en español. Las piezas de la vista que no intervienen van sustituidas.
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/editor/vista-lectura.ts", () => ({
  CLAVE_VISTA_PREVIA: "",
  montarLectura: () => ({ pintor: {}, soltar: () => undefined, leyendo: () => false }),
}));
vi.mock("../../src/editor/vista-fila-revision.ts", () => ({
  montarFilaRevision: () => () => undefined,
}));
vi.mock("../../src/editor/vista-historial.ts", () => ({
  montarHistorial: () => () => undefined,
}));
vi.mock("../../src/editor/vista-paginas.ts", () => ({
  montarBorrarPagina: () => () => undefined,
}));
vi.mock("../../src/editor/vista.ts", () => ({
  crearVista: () => undefined,
  extensionesDeVista: () => [],
}));
vi.mock("../../src/editor/vista-previa.ts", () => ({
  ControlVistaPrevia: class {
    parar() {}
  },
}));

import { PaginaNoAbierta } from "../../src/editor/pestana.ts";
import { KB_WITHDRAWN_TEXT, WITHDRAWN_TEXT } from "../../src/editor/retirada.ts";
import { PAGE_TEXT } from "../../src/editor/textos-pagina.ts";
import { type ContextoNodo, montarNodo } from "../../src/editor/vista-nodo.ts";

/** Lo justo de un elemento para montar la vista hasta abrir el nodo. */
const element = () => ({ textContent: "", dataset: {}, setAttribute: () => undefined });

describe("a page not opened because the session ended", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("says it with the catalogue's text in the interface language", async () => {
    vi.stubGlobal("location", { origin: "http://kb.test" });
    const elements = new Map<string, ReturnType<typeof element>>();
    const root = {
      querySelector: (sel: string) => {
        const e = elements.get(sel) ?? element();
        elements.set(sel, e);
        return e;
      },
    } as unknown as HTMLElement;
    let ready: (state: string) => void = () => undefined;
    const done = new Promise<string>((r) => (ready = r));
    const ctx = {
      cliente: {
        abrir: () => Promise.reject(new PaginaNoAbierta(KB_WITHDRAWN_TEXT, "retirada")),
      },
      maeOrg: () => ({}),
      alIndice: () => () => undefined,
      turno: () => Promise.resolve(() => undefined),
      lista: (state: string) => {
        ready(state);
      },
      kb: "kb1",
    } as unknown as ContextoNodo;
    montarNodo({ centro: root, derecha: root }, ctx, "n1");
    expect(await done).toBe("error");
    expect(elements.get("#modo")?.textContent).toBe(
      PAGE_TEXT.en.couldNotOpen("n1", WITHDRAWN_TEXT.en.status),
    );
  });
});
