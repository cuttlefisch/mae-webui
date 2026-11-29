// SPDX-License-Identifier: GPL-3.0-or-later
// Web Awesome en el editor (src/componentes/web-awesome.ts) y Trusted Types (las condiciones para
// admitir la política «lit-html» en la CSP del editor):
// - nuestro código no usa Lit: ni lo importa (ni su política ni sus directivas) ni usa unsafeHTML o
//   unsafeSVG, que harían pasar texto por la política de Lit, que no comprueba nada;
// - los componentes que importamos tampoco las usan (de lo contrario, un texto de la página acabaría
//   como HTML por esa política);
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const RAIZ = fileURLToPath(new URL("../../", import.meta.url));
const WA = join(RAIZ, "node_modules/@awesome.me/webawesome");

/** El código sin sus comentarios (lo que se mira es lo que corre, no lo que se explica). */
const sinComentarios = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

const ficheros = (d: string): string[] =>
  readdirSync(d).flatMap((n) => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? ficheros(p) : /\.(ts|js|mjs)$/.test(n) ? [p] : [];
  });

/**
 * Lo que escribe HTML o SVG de un texto por la política de Lit: sus directivas unsafeHTML y unsafeSVG y
 * unsafeStatic (el HTML «estático» con `literal`, como el nombre de etiqueta de wa-button, solo admite
 * literales: no), y los sumideros de HTML que no son una asignación (insertAdjacentHTML,
 * createContextualFragment).
 */
const HTML_DE_TEXTO =
  /\bunsafe(HTML|SVG|Static)\b|unsafe-(html|svg)(\.js)?["']|\binsertAdjacentHTML\b|\bcreateContextualFragment\b/;
/** Importar Lit (o su política) directamente. */
const IMPORTA_LIT =
  /(?:from|import)\s*\(?\s*["'](?:lit|lit-html|lit-element|@lit\/[^"']*)(?:\/[^"']*)?["']/;

/** Todo lo que cargan unos ficheros, siguiendo sus import relativos. */
function cierreDe(desde: readonly string[]): string[] {
  const vistos = new Set<string>();
  const andar = (f: string) => {
    if (vistos.has(f) || !existsSync(f)) return;
    vistos.add(f);
    for (const m of readFileSync(f, "utf8").matchAll(/(?:import|export)[^"';]*["'](\.[^"']+)["']/g))
      andar(resolve(dirname(f), m[1] ?? ""));
  };
  for (const f of desde) andar(f);
  return [...vistos];
}

describe("nuestro código no escribe HTML por la política de Lit", () => {
  const nuestros = ficheros(join(RAIZ, "src"));
  it("ningún fichero de src/ importa Lit ni usa unsafeHTML o unsafeSVG", () => {
    expect(nuestros.length).toBeGreaterThan(50);
    const malos = nuestros
      .filter((f) => {
        const s = sinComentarios(readFileSync(f, "utf8"));
        return HTML_DE_TEXTO.test(s) || IMPORTA_LIT.test(s);
      })
      .map((f) => relative(RAIZ, f));
    expect(malos).toEqual([]);
  });
  it("la comprobación ve lo que busca (si no, pasaría siempre)", () => {
    for (const s of [
      'import { unsafeHTML } from "lit/directives/unsafe-html.js";',
      "x = unsafeSVG(t);",
      'import { html } from "lit";',
      'export { html } from "lit-html";',
      'await import("lit-html/directives/unsafe-html.js");',
      'import { unsafeStatic } from "lit/static-html.js";',
      "el.insertAdjacentHTML('beforeend', t);",
      "range.createContextualFragment(t);",
    ])
      expect(HTML_DE_TEXTO.test(s) || IMPORTA_LIT.test(s), s).toBe(true);
    expect(HTML_DE_TEXTO.test(sinComentarios("// unsafeHTML, no\nconst a = 1;"))).toBe(false);
  });
});

describe("los componentes de Web Awesome que importamos", () => {
  const entrada = readFileSync(join(RAIZ, "src/componentes/web-awesome.ts"), "utf8");
  const importados = [...entrada.matchAll(/["']@awesome\.me\/webawesome\/(dist\/[^"']+)["']/g)].map(
    (m) => join(WA, m[1] ?? ""),
  );
  const cierre = cierreDe(importados);
  it("se importan uno a uno, nunca el paquete entero ni su cargador automático", () => {
    expect(importados.length).toBeGreaterThan(0);
    for (const f of importados) expect(existsSync(f), f).toBe(true);
    expect(entrada).not.toMatch(
      /["']@awesome\.me\/webawesome["']|webawesome\.(loader|js)|autoloader/,
    );
  });
  it("ninguno usa unsafeHTML ni unsafeSVG (wa-select, con `multiple`, sí: no se usa)", () => {
    // Cuántos ficheros carga: si dejara de seguir los import, no miraría nada.
    expect(cierre.length).toBeGreaterThan(importados.length);
    const malos = cierre
      .filter((f) => HTML_DE_TEXTO.test(readFileSync(f, "utf8")))
      .map((f) => relative(WA, f));
    expect(malos).toEqual([]);
  });
  it("la comprobación del cierre ve unsafeHTML donde lo hay (wa-select)", () => {
    const select = cierreDe([join(WA, "dist/components/select/select.js")]);
    expect(select.some((f) => HTML_DE_TEXTO.test(readFileSync(f, "utf8")))).toBe(true);
  });
});
