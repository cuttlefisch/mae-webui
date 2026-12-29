// SPDX-License-Identifier: GPL-3.0-or-later
// Cada hoja de estilo que carga la app (src/editor/app.html) existe y tiene alguna regla: una que solo
// es un comentario se pide en cada carga para nada.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const RAIZ = new URL("../../", import.meta.url);
const sinComentarios = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

describe("las hojas de estilo de la app", () => {
  const html = readFileSync(new URL("src/editor/app.html", RAIZ), "utf8");
  const hojas = [...html.matchAll(/<link rel="stylesheet" href="\/([^"]+)"/g)].map(
    (m) => m[1] ?? "",
  );

  it("la app carga alguna", () => {
    expect(hojas.length).toBeGreaterThan(0);
  });

  it.each(hojas)("%s existe y tiene alguna regla", (hoja) => {
    const ruta = new URL(hoja, RAIZ);
    expect(existsSync(ruta), hoja).toBe(true);
    expect(sinComentarios(readFileSync(ruta, "utf8"))).toMatch(/\{[^}]*\}/);
  });
});
