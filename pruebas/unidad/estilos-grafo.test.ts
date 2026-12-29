// SPDX-License-Identifier: GPL-3.0-or-later
// Las aristas del grafo (vendor/quartz-chord-graph) se pintan con var(--chord-edge), y los nodos,
// etiquetas y resaltados con var(--chord-ink|accent|neighbour|visited). El paquete deja esas
// variables resueltas apuntando a una base --chord-*-light/-dark que NO define: las tiene que
// definir el editor (src/editor/estilos-derecha.css), mapeadas a la paleta de MAE. Sin esas bases,
// var(--chord-edge) queda vacío y las aristas heredan el color del fondo: invisibles, aunque la KB
// esté densamente enlazada (#11). Aquí se comprueba que ninguna variable --chord-* que usa el
// paquete se queda sin definir, y que las bases las pone el editor y no el paquete (que es una copia
// byte a byte y no se parchea a mano).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const leer = (ruta: string) => readFileSync(new URL(`../../${ruta}`, import.meta.url), "utf8");
const sinComentarios = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** Los nombres --chord-* que aparecen dentro de un var(...). */
function usadas(css: string): Set<string> {
  return new Set(
    [...sinComentarios(css).matchAll(/var\(\s*(--chord-[a-z0-9-]+)/g)].map((m) => m[1] ?? ""),
  );
}

/** Los nombres --chord-* que se definen (a la izquierda de los dos puntos). */
function definidas(css: string): Set<string> {
  return new Set(
    [...sinComentarios(css).matchAll(/(--chord-[a-z0-9-]+)\s*:/g)].map((m) => m[1] ?? ""),
  );
}

describe("las variables del grafo (#11)", () => {
  const paquete = leer("vendor/quartz-chord-graph/styles.css");
  const editor = leer("src/editor/estilos-derecha.css");
  const HOJAS = [
    "--chord-ink",
    "--chord-accent",
    "--chord-neighbour",
    "--chord-visited",
    "--chord-edge",
  ];

  it("lee las dos hojas (si no, lo de abajo no prueba nada)", () => {
    expect(usadas(paquete).size).toBeGreaterThan(0);
    expect(definidas(paquete).size).toBeGreaterThan(0);
  });

  it("ninguna --chord-* que usa el paquete se queda sin definir", () => {
    const definidasTodas = new Set([...definidas(paquete), ...definidas(editor)]);
    const sinDefinir = [...usadas(paquete)].filter((v) => !definidasTodas.has(v)).sort();
    expect(sinDefinir).toEqual([]);
  });

  it("las bases -light/-dark las define el editor (el paquete es copia byte a byte)", () => {
    const base = new Set([...definidas(editor)].filter((v) => /-(?:light|dark)$/.test(v)));
    for (const hoja of HOJAS) {
      expect(base, hoja).toContain(`${hoja}-light`);
      expect(base, hoja).toContain(`${hoja}-dark`);
    }
  });
});
