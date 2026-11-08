// SPDX-License-Identifier: GPL-3.0-or-later
// Los parámetros de las páginas del editor (src/editor/parametros.ts): de la URL, el SharedWorker
// compartido y los enlaces entre el índice y el editor.
import { describe, expect, it } from "vitest";
import {
  enlaceEditor,
  enlaceIndice,
  leerParametros,
  nombreTrabajador,
} from "../../src/editor/parametros.ts";

describe("parámetros de las páginas", () => {
  it("salen de la URL, con valores por omisión", () => {
    expect(leerParametros("")).toEqual({
      editor: "editor-a",
      kb: "demo",
      puerto: "9474",
      url: "ws://127.0.0.1:9474/editor-a",
    });
    expect(leerParametros("?editor=editor-b&kb=k1&puente=9600")).toMatchObject({
      url: "ws://127.0.0.1:9600/editor-b",
    });
  });

  it("el índice y el editor usan el mismo SharedWorker, y los enlaces llevan lo mismo (codificado)", () => {
    const p = leerParametros("?editor=editor-b&kb=una%20kb%26x&puente=9600");
    expect(nombreTrabajador(p)).toBe("mae-web/editor-b/una kb&x/9600");
    const editor = new URL(enlaceEditor(p, "n/1?#"), "http://h/src/editor/indice.html");
    expect(editor.pathname).toBe("/src/editor/editor.html");
    expect(Object.fromEntries(editor.searchParams)).toEqual({
      editor: "editor-b",
      kb: "una kb&x",
      puente: "9600",
      nodo: "n/1?#",
    });
    const indice = new URL(enlaceIndice(p), "http://h/src/editor/editor.html");
    expect(nombreTrabajador(leerParametros(indice.search))).toBe(nombreTrabajador(p));
  });
});
