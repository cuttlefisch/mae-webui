// SPDX-License-Identifier: GPL-3.0-or-later
// Los parámetros de las vistas del editor (src/editor/parametros.ts): de la ruta y la consulta, la ruta
// de C, el SharedWorker compartido y los enlaces entre las vistas.
import { describe, expect, it } from "vitest";
import {
  enlaceClave,
  enlaceEditor,
  enlaceIndice,
  enlaceRevision,
  enlaceLector,
  esKbValida,
  exigirKbValida,
  KbNoValida,
  leerParametros,
  nombreTrabajador,
} from "../../src/editor/parametros.ts";
import { esKbId } from "../../src/servicio/bff/rutas.ts";

describe("parámetros de las vistas", () => {
  it("la KB, de la ruta; el editor, de la consulta (editor-a si no lo dice); C, por el mismo origen", () => {
    expect(leerParametros("demo", "")).toEqual({
      editor: "editor-a",
      kb: "demo",
      url: "/mae/ws?editor=editor-a&kb=demo",
      consulta: "",
    });
    expect(leerParametros("k1", "?editor=editor-b")).toEqual({
      editor: "editor-b",
      kb: "k1",
      url: "/mae/ws?editor=editor-b&kb=k1",
      consulta: "?editor=editor-b",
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
      const p = leerParametros("k1", `?editor=editor-b${extra}`);
      expect(p, extra).toEqual({
        editor: "editor-b",
        kb: "k1",
        url: "/mae/ws?editor=editor-b&kb=k1",
        consulta: "?editor=editor-b",
      });
      expect(nombreTrabajador(p), extra).toBe("mae-web/editor-b/k1/c");
      // Los enlaces solo llevan el editor: nada más de la consulta pasa de una vista a otra.
      expect(enlaceIndice(p), extra).toBe("/_/editor/k1/?editor=editor-b");
    }
  });

  it("con C, el editor va codificado en la consulta de la ruta: nunca cambia la ruta ni el origen", () => {
    const p = leerParametros("k1", "?editor=a%2F..%2F%3Fx%23");
    const u = new URL(p.url, "http://127.0.0.1:5179/_/editor/k1/");
    expect(u.origin).toBe("http://127.0.0.1:5179");
    expect(u.pathname).toBe("/mae/ws");
    expect(Object.fromEntries(u.searchParams)).toEqual({ editor: "a/../?x#", kb: "k1" });
    const indice = new URL(enlaceIndice(p), "http://h/");
    expect(indice.pathname).toBe("/_/editor/k1/");
    expect(indice.searchParams.get("editor")).toBe("a/../?x#");
  });

  it("los enlaces entre vistas: las rutas del editor (ADR-0020), con el nodo codificado y la misma consulta", () => {
    const p = leerParametros("k1", "?editor=editor-b");
    expect(enlaceIndice(p)).toBe("/_/editor/k1/?editor=editor-b");
    expect(enlaceEditor(p, "n/1?#")).toBe("/_/editor/k1/nodo/n%2F1%3F%23?editor=editor-b");
    expect(enlaceRevision(p)).toBe("/_/editor/k1/revisiones?editor=editor-b");
    expect(enlaceClave(p)).toBe("/_/editor/k1/clave?editor=editor-b");
    // Sin editor en la URL, los enlaces no lo ponen.
    expect(enlaceEditor(leerParametros("k1", ""), "n1")).toBe("/_/editor/k1/nodo/n1");
  });

  it("las partes del nombre del SharedWorker van codificadas", () => {
    const uno = nombreTrabajador(leerParametros("c", "?editor=a/b"));
    const otro = nombreTrabajador(leerParametros("b/c", "?editor=a"));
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
      exigirKbValida(leerParametros("0eecc885-b0f2-49e0-982d-e3918374cded.", ""), estado);
    }).toThrow(KbNoValida);
    expect(estado.dataset["estado"]).toBe("bloqueado");
    expect(estado.textContent).toMatch(/^KB no válida/);
    const otro = {
      dataset: {} as Record<string, string>,
      textContent: "",
    } as unknown as HTMLElement;
    expect(() => {
      exigirKbValida(leerParametros("demo", ""), otro);
    }).not.toThrow();
    expect(otro.textContent).toBe("");
    // Sin elemento de estado, también para.
    expect(() => {
      exigirKbValida(leerParametros("Demo", ""), null);
    }).toThrow(KbNoValida);
  });
});
