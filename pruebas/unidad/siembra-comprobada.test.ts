// SPDX-License-Identifier: GPL-3.0-or-later
// Cada kb/share de las pruebas y de desarrollo/ comprueba lo que dejó (comprobarSembrados,
// src/demonio/kb.ts): un nodo que MAE no guardara sin decirlo haría pasar una prueba sobre una KB que no
// es la que cree. Sin excepciones: una llamada nueva sin
// comprobar falla aquí.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const RAIZ = join(import.meta.dirname, "..", "..");

function ficheros(dir: string): string[] {
  return readdirSync(join(RAIZ, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? e.name === "node_modules"
        ? []
        : ficheros(join(dir, e.name))
      : e.name.endsWith(".ts")
        ? [join(dir, e.name)]
        : [],
  );
}

/** Las llamadas a kb/share de `texto` que no tienen un comprobarSembrados antes de la siguiente. */
export function sinComprobar(texto: string): number[] {
  const lineas = texto.split("\n");
  const llamadas = lineas.flatMap((l, i) =>
    /\.(?:pedir|llamar)\("kb\/share",/.test(l) ? [i] : [],
  );
  return llamadas.filter((i, k) => {
    const hasta = llamadas[k + 1] ?? lineas.length;
    return !lineas.slice(i, hasta).some((l) => l.includes("comprobarSembrados("));
  });
}

describe("kb/share, siempre comprobado", () => {
  it("cada llamada de pruebas/ y desarrollo/ va seguida de comprobarSembrados", () => {
    const malas = [...ficheros("pruebas"), ...ficheros("desarrollo")].flatMap((f) =>
      sinComprobar(readFileSync(join(RAIZ, f), "utf8")).map(
        (i) => `${relative(RAIZ, join(RAIZ, f))}:${String(i + 1)}`,
      ),
    );
    expect(malas).toEqual([]);
  });

  it("la comprobación ve una llamada sin comprobar, y una comprobada no", () => {
    const sin =
      'await a.pedir("kb/share", {\n  kb_id: k,\n});\nawait a.pedir("kb/add_member", {});';
    const con = `${sin}\nawait comprobarSembrados((m, p) => a.pedir(m, p), k, [], r);`;
    expect(sinComprobar(sin)).toEqual([0]);
    expect(sinComprobar(con)).toEqual([]);
  });
});
