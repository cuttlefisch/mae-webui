// SPDX-License-Identifier: GPL-3.0-or-later
// src/editor/sesion-lista.ts: una vista que lee al abrirse no lee sin sesión, lee una vez al haberla
// y nunca después de cerrarse, sea cual sea la sucesión de estados.
import { describe, expect, it } from "vitest";
import { hasSession, SessionGate } from "../../src/editor/sesion-lista.ts";

/** Abre la vista con el primer estado, pasa los demás y la cierra donde diga «cerrar». */
function play(states: readonly string[]): number {
  const [first = "conectando", ...rest] = states;
  const gate = new SessionGate({ estado: first });
  let reads = 0;
  const cancel = gate.once(() => {
    reads++;
  });
  for (const s of rest) {
    if (s === "cerrar") cancel();
    else gate.update({ estado: s });
  }
  return reads;
}

describe("SessionGate", () => {
  it("sin sesión no lee; al sincronizar, lee una vez", () => {
    expect(play(["sin-conexion"])).toBe(0);
    expect(play(["sin-conexion", "sincronizando"])).toBe(1);
    expect(play(["conectando", "en-linea"])).toBe(1);
  });

  it("una vez aunque la sesión se pierda y vuelva", () => {
    expect(play(["conectando", "en-linea", "sin-conexion", "en-linea", "sincronizando"])).toBe(1);
  });

  it("cerrada antes de la sesión, no lee nunca", () => {
    expect(play(["sin-conexion", "cerrar"])).toBe(0);
    expect(play(["sin-conexion", "cerrar", "en-linea"])).toBe(0);
  });

  it("con sesión al abrirse, lee en el acto", () => {
    expect(play(["en-linea"])).toBe(1);
    expect(play(["sincronizando", "cerrar"])).toBe(1);
  });

  it("un estado bloqueado (sin clave, solo lo publicado) no es sesión para leer", () => {
    expect(hasSession({ estado: "bloqueado" })).toBe(false);
    expect(play(["bloqueado", "conectando"])).toBe(0);
  });

  it("cada vista que espera, una vez; cancelar una no cancela las otras", () => {
    const gate = new SessionGate({ estado: "conectando" });
    let a = 0;
    let b = 0;
    const cancelA = gate.once(() => a++);
    gate.once(() => b++);
    cancelA();
    gate.update({ estado: "en-linea" });
    gate.update({ estado: "en-linea" });
    expect([a, b]).toEqual([0, 1]);
  });
});

describe("SessionGate.settled: en cuanto se sabe si hay sesión", () => {
  /** Como play, con settled: lo que se le dijo cada vez que corrió. */
  const told = (states: readonly string[]): boolean[] => {
    const [first = "conectando", ...rest] = states;
    const gate = new SessionGate({ estado: first });
    const said: boolean[] = [];
    const cancel = gate.settled((session) => said.push(session));
    for (const s of rest) {
      if (s === "cerrar") cancel();
      else gate.update({ estado: s });
    }
    return said;
  };

  it("conectando no corre; sin sesión (bloqueado, sin conexión, cerrado) corre una vez y lo dice", () => {
    expect(told(["conectando"])).toEqual([]);
    for (const s of ["bloqueado", "sin-conexion", "cerrado"]) {
      expect(told(["conectando", s, "en-linea"])).toEqual([false]);
      expect(told([s])).toEqual([false]);
    }
  });

  it("con sesión, una vez y lo dice", () => {
    expect(told(["en-linea", "sin-conexion"])).toEqual([true]);
    expect(told(["conectando", "sincronizando", "en-linea"])).toEqual([true]);
  });

  it("cancelada antes de saberse, no corre", () => {
    expect(told(["conectando", "cerrar", "bloqueado"])).toEqual([]);
  });
});
