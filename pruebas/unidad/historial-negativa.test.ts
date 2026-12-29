// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que se dice cuando no se restaura una versión (vista-historial.ts, restoreRefusal): cada negativa,
// por su kind, en el idioma de la interfaz; el texto del SharedWorker no es para la persona.
import { describe, expect, it } from "vitest";
import { ErrorDeLectura } from "../../src/editor/pestana.ts";
import { HISTORY_TEXT } from "../../src/editor/textos-historial.ts";
import { releerTras } from "../../src/editor/historial.ts";
import { restoreRefusal } from "../../src/editor/vista-historial.ts";
import { KIND_CLAVE_CERRADA } from "../../src/editor/mensajes.ts";

describe("restaurar sin conexión", () => {
  it("la negativa sin conexión, en el idioma de la interfaz: nunca el texto del SharedWorker", () => {
    const e = new ErrorDeLectura("sin conexión con MAE", "no_connection");
    for (const idioma of ["es", "en"] as const) {
      const texto = restoreRefusal(e, idioma);
      expect(texto).toBe(HISTORY_TEXT[idioma].restoreRefusals.no_connection);
      expect(texto).not.toContain("sin conexión con MAE");
    }
  });
});

describe("restaurar sin respuesta", () => {
  it("«no_answer»: dice que puede que se haya restaurado, nunca que no; y se vuelve a leer el historial", () => {
    const e = new ErrorDeLectura("kb/history.rollback no contestó a tiempo", "no_answer");
    for (const idioma of ["es", "en"] as const) {
      const texto = restoreRefusal(e, idioma);
      expect(texto).toBe(HISTORY_TEXT[idioma].restoreRefusals.no_answer);
      expect(texto).not.toMatch(/no se restauró|nothing was restored|not restored/i);
    }
    expect(releerTras("no_answer")).toBe(true);
    expect(releerTras("no_connection")).toBe(false);
  });
});

describe("restaurar sin la clave abierta", () => {
  it("se decide por su kind, no por el texto", () => {
    for (const idioma of ["es", "en"] as const) {
      const t = HISTORY_TEXT[idioma];
      expect(
        restoreRefusal(new ErrorDeLectura("cualquier texto", KIND_CLAVE_CERRADA), idioma),
      ).toBe(t.restoreRefusals.signature_required);
      // El texto de antes, sin el kind, ya no decide nada.
      expect(
        restoreRefusal(new ErrorDeLectura("abre tu clave: restaurar va firmado"), idioma),
      ).toBe(t.notRestored("abre tu clave: restaurar va firmado"));
    }
  });
});
