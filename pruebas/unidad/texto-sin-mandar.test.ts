// SPDX-License-Identifier: GPL-3.0-or-later
// El texto de un formulario sin mandar (src/editor/texto-sin-mandar.ts): qué campo cuenta al entrar
// otra vez, y que los formularios que guardan su texto hasta mandarlo llevan la marca.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  hasUnsentText,
  holdsUnsentText,
  pageHasUnsentText,
  type TextField,
  UNSENT_FIELDS,
  UNSENT_TEXT_ATTR,
} from "../../src/editor/texto-sin-mandar.ts";

/**
 * Un campo de mentira. `dentro`: los selectores de antepasado que casarían (closest casa si una de las
 * partes, separadas por comas, está en la lista), p. ej. "wa-dialog:not([open])".
 */
function campo(p: Partial<Omit<TextField, "closest">> & { dentro?: string[] } = {}): TextField {
  const dentro = p.dentro ?? [];
  return {
    value: p.value ?? "",
    defaultValue: p.defaultValue ?? "",
    disabled: p.disabled ?? false,
    readOnly: p.readOnly ?? false,
    isConnected: p.isConnected ?? true,
    closest: (selector: string) =>
      selector
        .split(",")
        .map((s) => s.trim())
        .some((s) => dentro.includes(s))
        ? {}
        : null,
  };
}

describe("holdsUnsentText", () => {
  it("cuenta lo escrito y no mandado", () => {
    expect(holdsUnsentText(campo({ value: "Acta del comité" }))).toBe(true);
  });

  it("un campo vacío, o vuelto a su valor de partida, no cuenta", () => {
    expect(holdsUnsentText(campo())).toBe(false);
    expect(holdsUnsentText(campo({ value: "ya mandado", defaultValue: "ya mandado" }))).toBe(false);
  });

  it("un valor de partida borrado sí cuenta (es un cambio)", () => {
    expect(holdsUnsentText(campo({ value: "", defaultValue: "antes" }))).toBe(true);
  });

  it("el texto que el código trae de un paso anterior, sin mandar, cuenta", () => {
    // revision-vista.ts: texto.value = motivoAntes, sin defaultValue.
    expect(holdsUnsentText(campo({ value: "motivo de antes" }))).toBe(true);
  });

  it("desactivado, de solo lectura o fuera del documento, no cuenta", () => {
    expect(holdsUnsentText(campo({ value: "x", disabled: true }))).toBe(false);
    expect(holdsUnsentText(campo({ value: "x", readOnly: true }))).toBe(false);
    expect(holdsUnsentText(campo({ value: "x", isConnected: false }))).toBe(false);
  });

  it("en un diálogo cerrado (nativo o de Web Awesome) o bajo [hidden], no cuenta", () => {
    for (const d of ["dialog:not([open])", "wa-dialog:not([open])", "[hidden]"]) {
      expect(holdsUnsentText(campo({ value: "x", dentro: [d] })), d).toBe(false);
    }
  });

  it("en un diálogo abierto, cuenta", () => {
    expect(holdsUnsentText(campo({ value: "x", dentro: ["dialog[open]"] }))).toBe(true);
  });
});

describe("hasUnsentText", () => {
  it("basta uno de los campos", () => {
    expect(hasUnsentText([])).toBe(false);
    expect(hasUnsentText([campo(), campo({ value: "x", disabled: true })])).toBe(false);
    expect(hasUnsentText([campo(), campo({ value: "comentario" })])).toBe(true);
  });

  it("busca solo campos marcados, de texto", () => {
    expect(UNSENT_FIELDS).toBe(`input[${UNSENT_TEXT_ATTR}], textarea[${UNSENT_TEXT_ATTR}]`);
  });

  it("sin documento (el SharedWorker, Node), no hay texto sin mandar", () => {
    expect(typeof document).toBe("undefined");
    expect(pageHasUnsentText()).toBe(false);
  });
});

describe("los formularios que guardan su texto hasta mandarlo llevan la marca", () => {
  const fuente = (f: string) =>
    readFileSync(new URL(`../../src/editor/${f}`, import.meta.url), "utf8");
  const marca = `.setAttribute(UNSENT_TEXT_ATTR, "")`;
  const veces = (s: string, t: string) => s.split(t).length - 1;

  it("el título de una página nueva (app.html)", () => {
    expect(fuente("app.html")).toMatch(
      /<input id="titulo-nueva-pagina"[^>]*\sdata-unsent-text[\s/>]/,
    );
    expect(UNSENT_TEXT_ATTR).toBe("data-unsent-text");
  });

  it("cada campo de texto de app.html la lleva, o está entre los que no guardan texto", () => {
    // No guardan texto que mandar: el título del nodo (solo lectura; el de verdad, en la cabecera)
    // y la búsqueda de una solicitud en el historial.
    const sinMarca = new Set(["titulo", "historia-solicitud"]);
    const html = fuente("app.html");
    const campos = [...html.matchAll(/<(textarea|input)\b([^>]*)>/g)].filter(
      ([, etiqueta, atributos]) =>
        etiqueta === "textarea" || /\stype="(text|search|url|email|tel)"/.test(atributos ?? ""),
    );
    expect(campos.length).toBeGreaterThanOrEqual(5);
    for (const [, , atributos = ""] of campos) {
      const id = /\sid="([^"]+)"/.exec(atributos)?.[1] ?? "(sin id)";
      expect(/\sdata-unsent-text[\s/>]?/.test(atributos) || sinMarca.has(id), id).toBe(true);
    }
  });

  it("los campos de texto de la política, con lo ya guardado como valor de partida", () => {
    const s = fuente("politica-vista.ts");
    for (const c of ["valor", "prefijos"]) {
      expect(s, c).toContain(`${c}${marca}`);
      expect(s, c).toMatch(new RegExp(`${c}\\.defaultValue = `));
    }
  });

  it("cada textarea de la revisión (un comentario, un motivo), el código del documento y el motivo de la política", () => {
    const s = fuente("revision-vista.ts");
    const areas = veces(s, `elemento("textarea")`);
    expect(areas).toBeGreaterThan(0);
    // Más el campo del código («Poner código»): un input que también guarda lo escrito hasta mandarlo.
    expect(s).toContain(`campo${marca}`);
    expect(veces(s, marca)).toBe(areas + 1);
    const p = fuente("politica-vista.ts");
    expect(veces(p, `elemento("textarea")`)).toBe(1);
    expect(p).toContain(`motivo${marca}`);
  });

  it("la ficha y la propiedad nuevas (se mandan con Intro o «Añadir»)", () => {
    expect(fuente("fichas.ts")).toContain(`nuevo${marca}`);
    expect(fuente("propiedades.ts")).toContain(`c${marca}`);
  });
});
