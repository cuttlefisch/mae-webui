// SPDX-License-Identifier: GPL-3.0-or-later
// Los parámetros de las páginas del editor (src/editor/parametros.ts): de la URL, el transporte, el
// SharedWorker compartido y los enlaces entre el índice y el editor.
import { describe, expect, it } from "vitest";
import {
  enlaceEditor,
  enlaceIndice,
  leerParametros,
  nombreTrabajador,
} from "../../src/editor/parametros.ts";

describe("parámetros de las páginas", () => {
  it("salen de la URL, con valores por omisión: C, por el mismo origen", () => {
    expect(leerParametros("")).toEqual({
      editor: "editor-a",
      kb: "demo",
      transporte: "c",
      puerto: "9474",
      url: "/mae/ws?editor=editor-a&kb=demo",
    });
    // «puente» sin «transporte=puente» no elige el puente.
    expect(leerParametros("?editor=editor-b&kb=k1&puente=9600")).toMatchObject({
      transporte: "c",
      url: "/mae/ws?editor=editor-b&kb=k1",
    });
    expect(leerParametros("?editor=editor-b&kb=k1&transporte=puente&puente=9600")).toMatchObject({
      transporte: "puente",
      url: "ws://127.0.0.1:9600/editor-b",
    });
  });

  it("con C, el editor y la KB van codificados en la consulta de la ruta: nunca cambian la ruta ni el origen", () => {
    const p = leerParametros("?editor=a%2F..%2F%3Fx%23&kb=%2F%2Fotro.example");
    const u = new URL(p.url, "http://127.0.0.1:5179/src/editor/editor.html");
    expect(u.origin).toBe("http://127.0.0.1:5179");
    expect(u.pathname).toBe("/mae/ws");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      editor: "a/../?x#",
      kb: "//otro.example",
    });
  });

  it("el índice y el editor usan el mismo SharedWorker, y los enlaces llevan lo mismo (codificado)", () => {
    for (const extra of ["", "&transporte=puente&puente=9600"]) {
      const p = leerParametros(`?editor=editor-b&kb=una%20kb%26x${extra}`);
      const editor = new URL(enlaceEditor(p, "n/1?#"), "http://h/src/editor/indice.html");
      expect(editor.pathname).toBe("/src/editor/editor.html");
      expect(editor.searchParams.get("nodo")).toBe("n/1?#");
      expect(nombreTrabajador(leerParametros(editor.search))).toBe(nombreTrabajador(p));
      const indice = new URL(enlaceIndice(p), "http://h/src/editor/editor.html");
      expect(nombreTrabajador(leerParametros(indice.search))).toBe(nombreTrabajador(p));
    }
    const c = leerParametros("?editor=editor-b&kb=una%20kb%26x");
    expect(nombreTrabajador(c)).toBe("mae-web/editor-b/una%20kb%26x/c");
    expect(Object.fromEntries(new URL(enlaceIndice(c), "http://h/").searchParams)).toEqual({
      editor: "editor-b",
      kb: "una kb&x",
    });
    const puente = leerParametros("?editor=editor-b&kb=k&transporte=puente&puente=9600");
    expect(nombreTrabajador(puente)).toBe("mae-web/editor-b/k/9600");
    expect(Object.fromEntries(new URL(enlaceIndice(puente), "http://h/").searchParams)).toEqual({
      editor: "editor-b",
      kb: "k",
      transporte: "puente",
      puente: "9600",
    });
    // Un SharedWorker de C no es el del puente.
    expect(nombreTrabajador(c)).not.toBe(nombreTrabajador({ ...c, transporte: "puente" }));
  });

  it("el puerto del puente solo es un número de puerto: otra cosa no cambia el host ni la ruta", () => {
    for (const malo of ["1@otro.example", "9474/x?", "0", "65536", "-1", "9474 ", "", "9e3"]) {
      const p = leerParametros(`?transporte=puente&puente=${encodeURIComponent(malo)}`);
      const url = new URL(p.url);
      expect(url.host, malo).toBe("127.0.0.1:9474");
      expect(url.pathname, malo).toBe("/editor-a");
    }
    expect(new URL(leerParametros("?transporte=puente&puente=65535").url).port).toBe("65535");
  });

  it("el editor va codificado en la ruta del puente, y las partes del nombre del SharedWorker también", () => {
    const url = new URL(leerParametros("?transporte=puente&editor=a%2F..%2Fb%3Fx").url);
    expect(url.pathname).toBe("/a%2F..%2Fb%3Fx");
    expect(url.search).toBe("");
    const uno = nombreTrabajador(leerParametros("?editor=a/b&kb=c"));
    const otro = nombreTrabajador(leerParametros("?editor=a&kb=b/c"));
    expect(uno).not.toBe(otro);
  });
});
