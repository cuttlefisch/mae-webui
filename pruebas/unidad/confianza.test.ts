// SPDX-License-Identifier: GPL-3.0-or-later
// Trusted Types en el editor (src/editor/confianza.ts; ADR-0017, enmienda del 2026-11-21): la política
// «default» solo deja cargar un guion (un SharedWorker o un Worker) del mismo origen, y la CSP solo
// admite las dos políticas del editor.
import { describe, expect, it } from "vitest";
import { guionDelMismoOrigen, POLITICAS } from "../../src/editor/confianza.ts";
import { CSP_CARCASA, CSP_EDITOR } from "../../src/servicio/bff/estaticos.ts";

const PAGINA = "https://editor.example/_/editor/kb/nodo/n";

describe("guionDelMismoOrigen", () => {
  it("los del editor (relativos o absolutos, del mismo origen), sí", () => {
    for (const u of [
      "/assets/trabajador-compartido-AbC123.js",
      "assets/worker-Xy.js",
      "https://editor.example/assets/worker-Xy.js",
      "/src/editor/trabajador-compartido.ts?worker_file&type=module",
    ])
      expect(guionDelMismoOrigen(u, PAGINA), u).toBe(true);
  });
  it("de otro origen, otro esquema o que no es una URL, no", () => {
    for (const u of [
      "https://otro.example/assets/worker.js",
      "//otro.example/worker.js",
      "http://editor.example/assets/worker.js",
      "https://editor.example:8443/assets/worker.js",
      "data:text/javascript,postMessage(1)",
      "blob:https://editor.example/0f6c",
      "javascript:alert(1)",
      "http://[::1",
    ])
      expect(guionDelMismoOrigen(u, PAGINA), u).toBe(false);
  });
});

describe("la CSP del editor y las políticas", () => {
  it("la CSP exige Trusted Types y admite exactamente las políticas del editor", () => {
    const d = new Map(CSP_EDITOR.split("; ").map((x) => [x.split(" ")[0], x.split(" ").slice(1)]));
    expect(d.get("require-trusted-types-for")).toEqual(["'script'"]);
    expect(d.get("trusted-types")).toEqual([...POLITICAS]);
    // La carcasa: las del editor y la de Lit (Web Awesome), nada más: sin 'allow-duplicates' (una
    // política no se vuelve a crear con el nombre de otra) ni '*'.
    const c = new Map(CSP_CARCASA.split("; ").map((x) => [x.split(" ")[0], x.split(" ").slice(1)]));
    expect(c.get("require-trusted-types-for")).toEqual(["'script'"]);
    expect(c.get("trusted-types")).toEqual([...POLITICAS, "lit-html"]);
  });
});
