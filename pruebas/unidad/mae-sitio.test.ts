// SPDX-License-Identifier: GPL-3.0-or-later
// Las piezas del sitio de MAE de vendor/mae-sitio/ (PROCEDENCIA.org): son las del commit fijado (sus
// huellas, las de fijado.env; que salen de ese commit lo compara scripts/traer-mae-sitio.sh), del mismo
// commit que el mae-daemon del entorno, y las cargan las páginas que tienen que cargarlas.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const leer = (ruta: string) => readFileSync(new URL(`../../${ruta}`, import.meta.url));
const huella = (ruta: string) => createHash("sha256").update(leer(ruta)).digest("hex");
const fijado = (ruta: string): Record<string, string> =>
  Object.fromEntries(
    leer(ruta)
      .toString("utf8")
      .split("\n")
      .filter((l) => /^[A-Z_0-9]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );

describe("vendor/mae-sitio", () => {
  const f = fijado("vendor/mae-sitio/fijado.env");

  it("cada fichero tiene la huella fijada", () => {
    expect(huella("vendor/mae-sitio/palette.css")).toBe(f["PALETTE_CSS_SHA256"]);
    expect(huella("vendor/mae-sitio/publico/prepaint.js")).toBe(f["PREPAINT_JS_SHA256"]);
    expect(huella("vendor/mae-sitio/router.js")).toBe(f["ROUTER_JS_SHA256"]);
  });

  it("del mismo commit que el mae-daemon del entorno: el editor y el lector, con las mismas paletas", () => {
    expect(f["COMMIT"]).toBe(fijado("desarrollo/fijado.env")["MAE_COMMIT"]);
  });

  it("la carcasa carga el guion de antes de pintar y la paleta; la página de la clave, solo la paleta (ADR-0017: ningún almacén)", () => {
    const carcasa = leer("src/editor/app.html").toString("utf8");
    const clave = leer("src/editor/clave.html").toString("utf8");
    expect(carcasa).toContain('<script src="/prepaint.js"></script>');
    expect(carcasa).toContain('href="/vendor/mae-sitio/palette.css"');
    expect(clave).toContain('href="/vendor/mae-sitio/palette.css"');
    expect(clave).not.toMatch(/<script[^>]*prepaint/);
  });
});
