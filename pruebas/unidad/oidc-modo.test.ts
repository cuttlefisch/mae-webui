// SPDX-License-Identifier: GPL-3.0-or-later
// Las pruebas OIDC del navegador no van en modo serie (una prueba que falla deja sin correr a
// las siguientes del fichero, y el recuento de las que pasan no dice que
// faltan). Cada una se prepara sola; de una en una lo hace playwright.config.ts (workers: 1 con
// OIDC). Si una necesita de verdad el estado de otra, que sean una sola prueba.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const DIR = join(import.meta.dirname, "..", "navegador", "entorno");
const ficheros = readdirSync(DIR).filter((f) => /^oidc-.*\.spec\.ts$/.test(f));

describe("pruebas OIDC del navegador", () => {
  it("las hay (si cambian de sitio, esta prueba no puede pasar sin mirar ninguna)", () => {
    expect(ficheros.length).toBeGreaterThanOrEqual(7);
  });
  it.each(ficheros)("%s no usa el modo serie", (f) => {
    const texto = readFileSync(join(DIR, f), "utf-8");
    expect(texto).not.toMatch(/mode:\s*["']serial["']/);
    expect(texto).not.toMatch(/describe\.serial\b/);
  });
});
