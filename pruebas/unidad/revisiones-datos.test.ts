// SPDX-License-Identifier: GPL-3.0-or-later
// Los ejemplos de MAE de pruebas/datos/revisiones/ son los de su commit, byte a byte: cada fichero
// tiene la huella que dice PROCEDENCIA, y no hay ninguno más ni ninguno menos. Si alguien edita uno
// aquí (o Prettier lo reformatea), esto falla.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DIR_REVISIONES } from "../comun/datos-revisiones.ts";

/**
 * El commit de los ejemplos: el mismo del que se construye el demonio de las pruebas
 * (desarrollo/fijado.env, MAE_COMMIT). Al mover el demonio, se vuelven a copiar con él.
 */
const COMMIT = /^MAE_COMMIT=([0-9a-f]{40})$/m.exec(
  readFileSync(new URL("../../desarrollo/fijado.env", import.meta.url), "utf8"),
)?.[1];
/** El commit de query_get_revision.json, el único que viene de otro (cuttlefisch/mae#1023). */

/** Las líneas «<sha256>  <fichero>» de PROCEDENCIA. */
function huellasDeclaradas(): Map<string, string> {
  const texto = readFileSync(join(DIR_REVISIONES, "PROCEDENCIA"), "utf8");
  const m = new Map<string, string>();
  for (const l of texto.split("\n")) {
    const r = /^([0-9a-f]{64}) {2}([a-z_]+\.json)$/.exec(l);
    if (r?.[1] !== undefined && r[2] !== undefined) {
      expect(m.has(r[2]), `${r[2]} está dos veces`).toBe(false);
      m.set(r[2], r[1]);
    }
  }
  return m;
}

describe("los ejemplos de MAE, sin tocar", () => {
  it("PROCEDENCIA dice el repositorio, el commit y la ruta", () => {
    const texto = readFileSync(join(DIR_REVISIONES, "PROCEDENCIA"), "utf8");
    expect(texto).toContain("https://github.com/cuttlefisch/mae.git");
    expect(COMMIT, "MAE_COMMIT en desarrollo/fijado.env").toMatch(/^[0-9a-f]{40}$/);
    expect(texto).toContain(`Commit: ${COMMIT ?? "(sin MAE_COMMIT)"}`);
    expect(texto).toContain("docs/verification/fixtures/review-api/");
  });

  it("los 28 ficheros, cada uno con su huella, y nada más en la carpeta", () => {
    const declaradas = huellasDeclaradas();
    expect(declaradas.size).toBe(28);
    const presentes = readdirSync(DIR_REVISIONES).sort();
    expect(presentes).toEqual([...declaradas.keys(), "PROCEDENCIA"].sort());
    for (const [f, h] of declaradas) {
      const real = createHash("sha256")
        .update(readFileSync(join(DIR_REVISIONES, f)))
        .digest("hex");
      expect(real, f).toBe(h);
    }
  });
});
