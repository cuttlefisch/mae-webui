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
    expect(nombreTrabajador(p)).toBe("mae-web/editor-b/una%20kb%26x/9600");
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

  it("el puerto del puente solo es un número de puerto: otra cosa no cambia el host ni la ruta", () => {
    for (const malo of ["1@otro.example", "9474/x?", "0", "65536", "-1", "9474 ", "", "9e3"]) {
      const p = leerParametros(`?puente=${encodeURIComponent(malo)}`);
      const url = new URL(p.url);
      expect(url.host, malo).toBe("127.0.0.1:9474");
      expect(url.pathname, malo).toBe("/editor-a");
    }
    expect(new URL(leerParametros("?puente=65535").url).port).toBe("65535");
  });

  it("el editor va codificado en la ruta del puente, y las partes del nombre del SharedWorker también", () => {
    const url = new URL(leerParametros("?editor=a%2F..%2Fb%3Fx").url);
    expect(url.pathname).toBe("/a%2F..%2Fb%3Fx");
    expect(url.search).toBe("");
    const uno = nombreTrabajador(leerParametros("?editor=a/b&kb=c"));
    const otro = nombreTrabajador(leerParametros("?editor=a&kb=b/c"));
    expect(uno).not.toBe(otro);
  });
});
