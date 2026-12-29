// SPDX-License-Identifier: GPL-3.0-or-later
// En el servidor, lo que tiene que pasar al acabar una respuesta (su línea del registro, soltar un
// contador, dejar de contarla en curso) va por alAcabar (src/servicio/bff/guardas.ts): con dos
// peticiones en tubería y la conexión cortada, la segunda respuesta no emite «close» y su res.closed
// sigue en false. Esta prueba no deja que vuelva un «close» de
// la respuesta, ni un res.closed, fuera de guardas.ts.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const RAIZ = join(import.meta.dirname, "..", "..", "src", "servicio");

function ficheros(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? ficheros(join(dir, e.name))
      : e.name.endsWith(".ts")
        ? [join(dir, e.name)]
        : [],
  );
}

/**
 * El texto sin comentarios: una llamada comentada no cuenta (ni para bien ni para mal). Un «//» solo
 * empieza comentario al principio o tras un blanco o «;» (no el de «https://» en un texto).
 */
const sinComentarios = (t: string) =>
  t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[\s;])\/\/[^\n]*/gm, "$1");

/**
 * Un oyente de «close» o de «finish» puesto en una respuesta (res o respuesta, con cualquiera de las
 * formas de EventEmitter y cualquier comilla), o res.closed / res.destroyed mirados a mano.
 */
const PROHIBIDO =
  /\b(?:res|respuesta)\.(?:once|on|addListener|prependListener|prependOnceListener)\(\s*["'`](?:close|finish)["'`]|\bres\.(?:closed|destroyed)\b/;

describe("el final de una respuesta, en el servidor", () => {
  it("ningún «close» de la respuesta ni res.closed fuera de guardas.ts", () => {
    const fuera = ficheros(RAIZ)
      .filter((f) => !f.endsWith(join("bff", "guardas.ts")))
      .flatMap((f) =>
        sinComentarios(readFileSync(f, "utf8"))
          .split("\n")
          .flatMap((l, i) => (PROHIBIDO.test(l) ? [`${f}:${String(i + 1)}: ${l.trim()}`] : [])),
      );
    expect(fuera).toEqual([]);
  });

  it("la regla ve lo que prohíbe", () => {
    expect(PROHIBIDO.test('res.once("close", () => {')).toBe(true);
    expect(PROHIBIDO.test('    res.on( "close", f)')).toBe(true);
    expect(PROHIBIDO.test("if (res.closed) return;")).toBe(true);
    expect(PROHIBIDO.test("res.once('close', f)")).toBe(true);
    expect(PROHIBIDO.test('res.addListener("close", f)')).toBe(true);
    expect(PROHIBIDO.test('respuesta.prependListener("finish", f)')).toBe(true);
    expect(PROHIBIDO.test("if (res.destroyed) return;")).toBe(true);
    expect(PROHIBIDO.test('arriba.once("close", escribir);')).toBe(false);
    expect(PROHIBIDO.test(sinComentarios('// res.once("close", f)'))).toBe(false);
    expect(sinComentarios('const u = "https://x"; res.once("close", f);')).toContain("res.once");
  });
});
