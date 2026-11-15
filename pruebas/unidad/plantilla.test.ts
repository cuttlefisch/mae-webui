// SPDX-License-Identifier: GPL-3.0-or-later
// La comparación con las plantillas del guion de C (pruebas/comun/plantilla.ts): que cada regla
// rechaza lo que no cumple. Sin esto, la prueba contra el demonio podría pasar sin mirar nada.
import { describe, expect, it } from "vitest";
import { diferencias, type Sustituciones } from "../comun/plantilla.ts";

const TICKET = Buffer.alloc(32, 0xab).toString("base64url");

describe("las plantillas del guion de C", () => {
  it("lo que es como la plantilla no tiene diferencias", () => {
    const quiere = { a: "x", n: 64, b: [true, null], p: "<texto>", t: "EJ" };
    const subs: Sustituciones = new Map([["EJ", "ticket"]]);
    expect(
      diferencias(quiere, { a: "x", n: 64, b: [true, null], p: "algo", t: TICKET }, subs),
    ).toEqual([]);
  });

  it("una clave de más, solo si se nombra; una que falta, nunca", () => {
    expect(diferencias({ a: 1 }, { a: 1, doc: "d" })).toEqual([
      expect.stringContaining("«doc» no está en la plantilla"),
    ]);
    expect(diferencias({ a: 1 }, { a: 1, doc: "d" }, new Map(), ["doc"])).toEqual([]);
    expect(diferencias({ a: 1, b: 2 }, { a: 1 })).toEqual([
      expect.stringContaining("falta la clave «b»"),
    ]);
    expect(diferencias({ a: { b: 1 } }, { a: { b: 1, c: 2 } })).toHaveLength(1);
  });

  it("lo literal, literal: textos, números, booleanos y null", () => {
    expect(diferencias({ a: "x" }, { a: "y" })).toHaveLength(1);
    expect(diferencias({ n: 64 }, { n: 65 })).toHaveLength(1);
    expect(diferencias({ n: 64 }, { n: "64" })).toHaveLength(1);
    expect(diferencias(true, false)).toHaveLength(1);
    expect(diferencias(null, 0)).toHaveLength(1);
  });

  it("un objeto no es una lista ni null; una lista, del mismo largo", () => {
    expect(diferencias({ a: 1 }, [1])).toHaveLength(1);
    expect(diferencias({ a: 1 }, null)).toHaveLength(1);
    expect(diferencias(["mae.v1"], ["mae.v1", "mae.v2"])).toHaveLength(1);
    expect(diferencias(["mae.v1"], [])).toHaveLength(1);
    expect(diferencias(["mae.v1"], "mae.v1")).toHaveLength(1);
    expect(diferencias(["mae.v1"], ["mae.v2"])).toHaveLength(1);
  });

  it("«<…>» es cualquier texto no vacío", () => {
    expect(diferencias("<texto>", "")).toHaveLength(1);
    expect(diferencias("<texto>", 3)).toHaveLength(1);
    expect(diferencias("<texto>", null)).toHaveLength(1);
    expect(diferencias("<texto>", "a")).toEqual([]);
  });

  it("un valor de ejemplo cambiado por el de verdad, también como clave", () => {
    const subs: Sustituciones = new Map([
      ["<clientID>", { igual: "1001" }],
      ["<principal sellado>", { igual: "SHA256:alicia" }],
    ]);
    const quiere = { principals: { "<clientID>": "<principal sellado>" } };
    expect(diferencias(quiere, { principals: { "1001": "SHA256:alicia" } }, subs)).toEqual([]);
    expect(diferencias(quiere, { principals: { "1001": "SHA256:bob" } }, subs)).toHaveLength(1);
    expect(diferencias(quiere, { principals: { "2002": "SHA256:alicia" } }, subs)).toHaveLength(2);
  });

  it("las fechas: RFC 3339 en UTC, en segundos enteros, y que existan", () => {
    const subs: Sustituciones = new Map([["F", "rfc3339"]]);
    expect(diferencias("F", "2026-11-11T12:00:00Z", subs)).toEqual([]);
    for (const mala of [
      "2026-11-11T12:00:00.000Z",
      "2026-11-11T12:00:00+00:00",
      "2026-11-11 12:00:00Z",
      "2026-02-30T12:00:00Z",
      "2026-11-11T25:00:00Z",
      1_700_000_000,
    ]) {
      expect(diferencias("F", mala, subs), String(mala)).toHaveLength(1);
    }
  });

  it("los tickets: 256 bits en 43 caracteres base64url, sin bits de relleno", () => {
    const subs: Sustituciones = new Map([["T", "ticket"]]);
    expect(diferencias("T", TICKET, subs)).toEqual([]);
    // El mismo ticket con un bit de relleno a uno: los 2 bits bajos del último carácter.
    const ALFABETO = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const otroRelleno =
      TICKET.slice(0, -1) + ALFABETO.charAt(ALFABETO.indexOf(TICKET.at(-1) ?? "") + 1);
    expect(Buffer.from(otroRelleno, "base64url").equals(Buffer.from(TICKET, "base64url"))).toBe(
      true,
    );
    for (const malo of [
      TICKET.slice(1),
      `${TICKET}A`,
      TICKET.replace(/./, "+"),
      otroRelleno,
      Buffer.alloc(32).toString("base64"),
    ]) {
      expect(diferencias("T", malo, subs), malo).toHaveLength(1);
    }
  });
});
