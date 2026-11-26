// SPDX-License-Identifier: GPL-3.0-or-later
// Los colores del editor salen de la paleta de MAE (src/editor/estilos.css, vendor/mae-sitio/
// palette.css; ADR-0019). Lo que el editor deriva de ella cumple su contraste en cada paleta y en los
// dos modos, leído del fichero vendorizado: el borde de un control (P-101), 3:1 sobre la página y el
// panel. Si una versión nueva de la paleta lo rompe, falla aquí.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const leer = (ruta: string) => readFileSync(new URL(`../../${ruta}`, import.meta.url), "utf8");

type Props = Record<string, string>;

/** Las variables de cada paleta, en claro y en oscuro, con lo de :root debajo. */
function paletas(css: string): Map<string, { claro: Props; oscuro: Props }> {
  const sin = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const raiz: Props = {};
  const raizOscura: Props = {};
  const propias = new Map<string, { claro: Props; oscuro: Props }>();
  for (const [, sel = "", cuerpo = ""] of sin.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const s = sel.trim().replace(/\s+/g, " ");
    const p: Props = Object.fromEntries(
      [...cuerpo.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map((m): [string, string] => [
        m[1] ?? "",
        (m[2] ?? "").trim(),
      ]),
    );
    if (s === ":root") Object.assign(raiz, p);
    else if (s === ':root[data-mode="dark"]' || s === ":root:not([data-mode])")
      Object.assign(raizOscura, p);
    const m = /^:root\[data-theme="([a-z0-9-]+)"\](\[data-mode="dark"\])?$/.exec(s);
    if (m?.[1] !== undefined) {
      const e = propias.get(m[1]) ?? { claro: {}, oscuro: {} };
      Object.assign(m[2] === undefined ? e.claro : e.oscuro, p);
      propias.set(m[1], e);
    }
  }
  if (!propias.has("neutral")) propias.set("neutral", { claro: {}, oscuro: {} });
  return new Map(
    [...propias].map(([n, e]) => [
      n,
      {
        claro: { ...raiz, ...e.claro },
        oscuro: { ...raiz, ...raizOscura, ...e.claro, ...e.oscuro },
      },
    ]),
  );
}

/** El valor de `k`, siguiendo var(…). */
function valor(p: Props, k: string): string {
  let v = p[k];
  for (let i = 0; v?.startsWith("var(") === true && i < 10; i++) v = p[v.slice(4, -1).trim()];
  if (v === undefined) throw new Error(`sin ${k}`);
  return v;
}

const rgb = (h: string): number[] => {
  const x = h.replace("#", "").slice(0, 6);
  return [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16) / 255);
};
const luminancia = (c: number[]): number => {
  const [r = 0, g = 0, b = 0] = c.map((x) =>
    x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contraste = (a: string, b: string): number => {
  const [x, y] = [luminancia(rgb(a)), luminancia(rgb(b))].sort((p, q) => q - p);
  return ((x ?? 0) + 0.05) / ((y ?? 0) + 0.05);
};

describe("lo que el editor deriva de la paleta de MAE", () => {
  const todas = paletas(leer("vendor/mae-sitio/palette.css"));
  const css = leer("src/editor/estilos.css");

  it("lee todas las paletas (si no, lo de abajo no prueba nada)", () => {
    expect(todas.size).toBeGreaterThanOrEqual(20);
    expect(todas.has("neutral") && todas.has("solarized")).toBe(true);
  });

  it("el borde de un control es el color del texto de la paleta", () => {
    expect(css).toMatch(/--borde-control: var\(--ui-foreground\);/);
  });

  it("y llega a 3:1 sobre la página y el panel en cada paleta, en claro y en oscuro (P-101)", () => {
    // El papel que usa la hoja, tal cual: lo que se mide es lo que se pinta.
    const papel = /--borde-control: var\((--[a-z-]+)\);/.exec(css)?.[1];
    expect(papel).toBeDefined();
    const flojos: string[] = [];
    for (const [nombre, modos] of todas) {
      for (const [modo, p] of Object.entries(modos)) {
        const borde = valor(p, papel ?? "");
        for (const fondo of ["--ui-background", "--ui-panel"]) {
          const r = contraste(borde, valor(p, fondo));
          if (r < 3) flojos.push(`${nombre} ${modo} ${fondo}: ${r.toFixed(2)}`);
        }
      }
    }
    expect(flojos).toEqual([]);
  });
});
