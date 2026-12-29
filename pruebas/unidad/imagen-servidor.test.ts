// SPDX-License-Identifier: GPL-3.0-or-later
// La imagen del servidor (Dockerfile) no lleva el cliente de desarrollo del demonio (src/demonio/conexion.ts:
// sin comprobación TLS, con la huella fijada), y el servidor no lo necesita: lo que carga al correr, desde
// src/servicio, no llega a él. Que la imagen arranca lo prueba el paso imagen-servidor de las suites.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import { describe, expect, it } from "vitest";

const RAIZ = join(import.meta.dirname, "..", "..");
const FUERA = ["src/demonio/conexion.ts", "src/demonio/identidad.ts", "src/demonio/marcos.ts"];

/** Los .ts de un directorio, recorrido entero. */
function ficheros(dir: string): string[] {
  return readdirSync(join(RAIZ, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? ficheros(join(dir, e.name))
      : e.name.endsWith(".ts")
        ? [join(dir, e.name)]
        : [],
  );
}

/** Un fichero del árbol, o undefined si no está. */
const delArbol = (p: string): string | undefined =>
  existsSync(join(RAIZ, p)) ? readFileSync(join(RAIZ, p), "utf-8") : undefined;

/**
 * Lo que Node carga al correr desde `inicio`: los import y export con valor (los «import type» se
 * borran), los import solo por su efecto (`import "./x.ts";`) y
 * los import() dinámicos.
 */
function cierre(inicio: string[], leer: (p: string) => string | undefined = delArbol): Set<string> {
  const vistos = new Set<string>();
  const pendientes = [...inicio];
  for (let f = pendientes.pop(); f !== undefined; f = pendientes.pop()) {
    const p = normalize(f);
    if (vistos.has(p)) continue;
    const texto = leer(p);
    if (texto === undefined) continue;
    vistos.add(p);
    const a = (r: string) => pendientes.push(relative(RAIZ, join(RAIZ, dirname(p), r)));
    for (const m of texto.matchAll(/^\s*(?:import|export)(?!\s+type\b)[^;]*?from\s+"(\.[^"]+)"/gms))
      a(m[1] ?? "");
    for (const m of texto.matchAll(/^\s*import\s+"(\.[^"]+)"/gm)) a(m[1] ?? "");
    for (const m of texto.matchAll(/import\(\s*"(\.[^"]+)"\s*\)/g)) a(m[1] ?? "");
  }
  return vistos;
}

describe("el cierre de lo que se carga", () => {
  it("sigue los import con valor, los de solo efecto y los dinámicos; no los «import type»", () => {
    const arbol: Record<string, string> = {
      "s/a.ts": [
        'import { x } from "./b.ts";',
        'import "./efecto.ts";',
        'import type { T } from "./tipo.ts";',
        'const d = await import("./dinamico.ts");',
      ].join("\n"),
      "s/b.ts": "export const x = 1;",
      "s/efecto.ts": "globalThis.y = 1;",
      "s/tipo.ts": "export type T = 1;",
      "s/dinamico.ts": "export {};",
    };
    expect([...cierre(["s/a.ts"], (p) => arbol[p])].sort()).toEqual(
      ["s/a.ts", "s/b.ts", "s/dinamico.ts", "s/efecto.ts"].sort(),
    );
  });
});

describe("la imagen del servidor", () => {
  it("quita el cliente de desarrollo del demonio en la construcción, y esos ficheros existen (si no, rm falla al construir)", () => {
    const dockerfile = readFileSync(join(RAIZ, "Dockerfile"), "utf-8");
    const enLaCopia = FUERA.map((f) => f.replace(/^src\//, "/servidor-src/"));
    expect(dockerfile).toContain(`&& rm ${enLaCopia.join(" ")}\n`);
    for (const f of FUERA) expect(existsSync(join(RAIZ, f)), f).toBe(true);
  });

  it("la imagen no copia src/ del contexto: solo lo que quedó en la construcción", () => {
    const dockerfile = readFileSync(join(RAIZ, "Dockerfile"), "utf-8");
    const final = dockerfile.slice(dockerfile.lastIndexOf("\nFROM "));
    expect(final).toContain("COPY --from=construccion /servidor-src/ src/\n");
    expect(final).not.toMatch(/^COPY (?!--from=)[^\n]*\bsrc\//m);
    expect(final).not.toMatch(/^RUN rm [^\n]*src\/demonio/m);
  });

  it("el servidor, al correr, no carga ninguno de ellos", () => {
    const carga = cierre(ficheros("src/servicio"));
    expect(carga.size).toBeGreaterThan(10);
    expect(FUERA.filter((f) => carga.has(f))).toEqual([]);
  });
});
