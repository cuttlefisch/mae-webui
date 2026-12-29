// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que los flujos cuentan de la consola (pruebas/flujos/flujo.ts, deLaApp): lo de la app, nunca lo
// dicho mientras la página está en el proveedor de identidad (authentik, al entrar).
import { describe, expect, it } from "vitest";
import { deLaApp } from "../flujos/flujo.ts";

const PROVEEDOR = "http://localhost:9476";
const APP = "https://127.0.0.1:9477";

describe("deLaApp", () => {
  it("una página de la app: cuenta", () => {
    expect(deLaApp(`${APP}/kb/k/`, PROVEEDOR)).toBe(true);
    expect(deLaApp(`${APP}/_/editor/k/nodo/n`, PROVEEDOR)).toBe(true);
  });
  it("una página del proveedor: no cuenta", () => {
    expect(deLaApp(`${PROVEEDOR}/if/flow/mae-web-entrar/`, PROVEEDOR)).toBe(false);
    expect(deLaApp(`${PROVEEDOR}/application/o/authorize/?x=1`, PROVEEDOR)).toBe(false);
  });
  it("otro puerto u otro nombre del mismo equipo no es el proveedor", () => {
    expect(deLaApp("http://localhost:9999/", PROVEEDOR)).toBe(true);
    expect(deLaApp("http://127.0.0.1:9476/", PROVEEDOR)).toBe(true);
  });
  it("sin URL que se lea (about:blank, vacía): cuenta", () => {
    expect(deLaApp("about:blank", PROVEEDOR)).toBe(true);
    expect(deLaApp("", PROVEEDOR)).toBe(true);
  });
});
