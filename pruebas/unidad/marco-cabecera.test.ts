// SPDX-License-Identifier: GPL-3.0-or-later
// La cabecera de la carcasa y sus cajones, en lo que decide (src/editor/cabecera.ts,
// src/componentes/marco.ts): el nombre de cada vista y el título de la pestaña; el icono y el nombre de
// cada pestaña; cuándo un clic cierra el cajón.
import { describe, expect, it } from "vitest";
import { rememberTitles, tabTitle, viewName } from "../../src/editor/cabecera.ts";
import { clickClosesDrawer, inertBehind, tabIcon, tabLabel } from "../../src/componentes/marco.ts";
import { HEADER_TEXT } from "../../src/editor/textos-cabecera.ts";

describe("rememberTitles", () => {
  it("guarda el último título de una página que deja el índice: la ruta no pasa a su id", () => {
    const vistos = new Map<string, string>();
    rememberTitles(vistos, [
      { id: "n1", titulo: "Plan de copias" },
      { id: "n2", titulo: "Otra" },
    ]);
    rememberTitles(vistos, [{ id: "n2", titulo: "Otra, renombrada" }]);
    const titulo = (id: string) => vistos.get(id);
    expect(viewName({ vista: "nodo", kb: "k", nodo: "n1" }, titulo, "en")).toBe("Plan de copias");
    expect(viewName({ vista: "nodo", kb: "k", nodo: "n2" }, titulo, "en")).toBe("Otra, renombrada");
    expect(viewName({ vista: "nodo", kb: "k", nodo: "n3" }, titulo, "en")).toBe("n3");
  });
});

describe("viewName y tabTitle", () => {
  const titulos = new Map([["n1", "Plan de copias"]]);
  const titulo = (id: string) => titulos.get(id);
  it("un nodo, por su título; hasta que llega el índice, por su id", () => {
    expect(viewName({ vista: "nodo", kb: "k", nodo: "n1" }, titulo, "en")).toBe("Plan de copias");
    expect(viewName({ vista: "nodo", kb: "k", nodo: "n2" }, titulo, "en")).toBe("n2");
  });
  it("las demás vistas, por su nombre en el idioma de la interfaz", () => {
    expect(viewName({ vista: "indice", kb: "k" }, titulo, "en")).toBe("Index");
    expect(viewName({ vista: "revisiones", kb: "k" }, titulo, "en")).toBe("Document review");
    expect(viewName({ vista: "plantas", kb: "k" }, titulo, "en")).toBe("Floors");
    expect(viewName({ vista: "plantas", kb: "k" }, titulo, "es")).toBe("Plantas");
  });
  it("la pestaña: la vista, la KB por su título (o «This KB», nunca su id) y el sitio", () => {
    expect(tabTitle("Index", "Calidad", "en")).toBe("Index · Calidad · mae-web");
    expect(tabTitle("Index", undefined, "en")).toBe("Index · This KB · mae-web");
    expect(tabTitle("Índice", undefined, "es")).toBe("Índice · la KB · mae-web");
  });
});

describe("las pestañas de los cajones", () => {
  it("en el teléfono, la de las páginas es el menú; en pantalla ancha, el panel que pliega", () => {
    expect(tabIcon("izq", true)).toBe("menu");
    expect(tabIcon("izq", false)).toBe("panel-izq");
    expect(tabIcon("der", true)).toBe("panel-der");
    expect(tabIcon("der", false)).toBe("panel-der");
  });
  it("su nombre dice lo que hará, en el idioma de la interfaz", () => {
    expect(tabLabel("izq", true, HEADER_TEXT.en)).toBe("Hide the pages");
    expect(tabLabel("izq", false, HEADER_TEXT.en)).toBe("Show the pages");
    expect(tabLabel("der", true, HEADER_TEXT.es)).toBe("Ocultar el panel derecho");
    expect(tabLabel("der", false, HEADER_TEXT.es)).toBe("Mostrar el panel derecho");
  });
  it("un clic cierra el cajón: en el velo, o en un enlace o [data-cierra-cajon] de su columna; no en lo demás", () => {
    const c = (onScrim: boolean, inColumn: boolean, onLinkOrCloser: boolean) =>
      clickClosesDrawer({ onScrim, inColumn, onLinkOrCloser });
    expect(c(true, false, false)).toBe(true);
    expect(c(false, true, true)).toBe(true);
    // Escribir en el filtro, plegar un grupo: el cajón sigue abierto.
    expect(c(false, true, false)).toBe(false);
    // Un enlace de la cabecera (fuera de la columna) no es cosa de este cajón.
    expect(c(false, false, true)).toBe(false);
  });
});

describe("lo de detrás de un cajón abierto, inerte", () => {
  it("abierto el de las páginas: el centro y la derecha; abierto el derecho: las páginas y el centro", () => {
    expect([...inertBehind({ izq: true, der: false })].sort()).toEqual(["col-centro", "col-der"]);
    expect([...inertBehind({ izq: false, der: true })].sort()).toEqual(["col-centro", "col-izq"]);
  });
  it("sin cajón abierto, nada; el cajón abierto nunca es inerte", () => {
    expect(inertBehind({ izq: false, der: false }).size).toBe(0);
    expect(inertBehind({ izq: true, der: false }).has("col-izq")).toBe(false);
    expect(inertBehind({ izq: false, der: true }).has("col-der")).toBe(false);
  });
});
