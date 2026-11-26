// SPDX-License-Identifier: GPL-3.0-or-later
// Los parámetros de las páginas del editor (src/editor/parametros.ts): de la URL, la ruta de C, el
// SharedWorker compartido y los enlaces entre el índice y el editor.
import { describe, expect, it } from "vitest";
import {
  enlaceEditor,
  enlaceIndice,
  enlaceLector,
  esKbValida,
  exigirKbValida,
  KbNoValida,
  leerParametros,
  nombreTrabajador,
} from "../../src/editor/parametros.ts";
import { esKbId } from "../../src/servicio/bff/rutas.ts";

describe("parámetros de las páginas", () => {
  it("salen de la URL, con valores por omisión: C, por el mismo origen", () => {
    expect(leerParametros("")).toEqual({
      editor: "editor-a",
      kb: "demo",
      url: "/mae/ws?editor=editor-a&kb=demo",
    });
  });

  it("la URL no elige otro transporte: «transporte=puente» y «puente» (el puente, ya quitado) no cuentan", () => {
    // Una revisión: «transporte=puente» se atendía en cualquier compilación y llevaba el
    // SharedWorker a ws://127.0.0.1:<puente>. Ya no: siempre la ruta de C en el mismo origen.
    for (const extra of [
      "&transporte=puente&puente=9600",
      "&transporte=puente",
      "&puente=9600",
      "&transporte=ws%3A%2F%2Fotro.example",
    ]) {
      const p = leerParametros(`?editor=editor-b&kb=k1${extra}`);
      expect(p, extra).toEqual({
        editor: "editor-b",
        kb: "k1",
        url: "/mae/ws?editor=editor-b&kb=k1",
      });
      expect(nombreTrabajador(p), extra).toBe("mae-web/editor-b/k1/c");
      expect(Object.fromEntries(new URL(enlaceIndice(p), "http://h/").searchParams), extra).toEqual(
        {
          editor: "editor-b",
          kb: "k1",
        },
      );
    }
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
    const p = leerParametros("?editor=editor-b&kb=una%20kb%26x");
    const editor = new URL(enlaceEditor(p, "n/1?#"), "http://h/src/editor/indice.html");
    expect(editor.pathname).toBe("/src/editor/editor.html");
    expect(editor.searchParams.get("nodo")).toBe("n/1?#");
    expect(nombreTrabajador(leerParametros(editor.search))).toBe(nombreTrabajador(p));
    const indice = new URL(enlaceIndice(p), "http://h/src/editor/editor.html");
    expect(nombreTrabajador(leerParametros(indice.search))).toBe(nombreTrabajador(p));
    expect(nombreTrabajador(p)).toBe("mae-web/editor-b/una%20kb%26x/c");
    expect(Object.fromEntries(new URL(enlaceIndice(p), "http://h/").searchParams)).toEqual({
      editor: "editor-b",
      kb: "una kb&x",
    });
  });

  it("las partes del nombre del SharedWorker van codificadas", () => {
    const uno = nombreTrabajador(leerParametros("?editor=a/b&kb=c"));
    const otro = nombreTrabajador(leerParametros("?editor=a&kb=b/c"));
    expect(uno).not.toBe(otro);
  });
});

describe("enlaceLector: «Ver», la misma página en el lector", () => {
  it("con un origen http o https, la página del nodo o el índice de la KB, codificados", () => {
    expect(enlaceLector("http://127.0.0.1:8473", "sandbox", "hub:start-here")).toBe(
      "http://127.0.0.1:8473/sandbox/hub%3Astart-here",
    );
    expect(enlaceLector("https://lector.example/", "a b", undefined)).toBe(
      "https://lector.example/a%20b/",
    );
    expect(enlaceLector("https://lector.example", "kb", "../x")).toBe(
      "https://lector.example/kb/..%2Fx",
    );
  });

  it("sin un origen de verdad no hay enlace", () => {
    for (const base of [
      "",
      "lector.example",
      "javascript:alert(1)",
      "data:text/html,x",
      "https://lector.example/ruta",
      "https://lector.example/?q=1",
      "https://lector.example/#x",
      "https://usuario@lector.example/",
    ])
      expect(enlaceLector(base, "kb", "n01"), base).toBeNull();
  });
});

describe("la KB de la URL: solo un kb-id que el demonio acepta", () => {
  it("esKbValida dice lo mismo que el servidor (esKbId), en casos al borde", () => {
    for (const kb of [
      "demo",
      "lector-pruebas",
      "0eecc885-b0f2-49e0-982d-e3918374cded",
      "a",
      "a".repeat(63),
      "",
      "0eecc885-b0f2-49e0-982d-e3918374cded.",
      "Demo",
      "-demo",
      "a".repeat(64),
      "a b",
      "a/b",
      "ñandú",
      "demo\n",
    ])
      expect(esKbValida(kb), JSON.stringify(kb)).toBe(esKbId(kb));
  });

  it("exigirKbValida: con una que no vale, lo dice en el estado y para la página; con una que vale, nada", () => {
    const estado = {
      dataset: {} as Record<string, string>,
      textContent: "",
    } as unknown as HTMLElement;
    expect(() => {
      exigirKbValida(leerParametros("?kb=0eecc885-b0f2-49e0-982d-e3918374cded."), estado);
    }).toThrow(KbNoValida);
    expect(estado.dataset["estado"]).toBe("bloqueado");
    expect(estado.textContent).toMatch(/^KB no válida/);
    const otro = {
      dataset: {} as Record<string, string>,
      textContent: "",
    } as unknown as HTMLElement;
    expect(() => {
      exigirKbValida(leerParametros("?kb=demo"), otro);
    }).not.toThrow();
    expect(otro.textContent).toBe("");
    // Sin elemento de estado, también para.
    expect(() => {
      exigirKbValida(leerParametros("?kb=Demo"), null);
    }).toThrow(KbNoValida);
  });
});
