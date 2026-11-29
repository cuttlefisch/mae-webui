// SPDX-License-Identifier: GPL-3.0-or-later
// vendor/quartz-chord-graph (el grafo de las notas, nuestro paquete) es una copia byte a byte de su dist/ en su commit: cada fichero
// tiene su huella en PROCEDENCIA.org y no hay ninguno sin ella. Un arreglo hecho aquí, a mano, cae
// aquí: se hace en el paquete y se vuelve a copiar.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const DIR = fileURLToPath(new URL("../../vendor/quartz-chord-graph/", import.meta.url));
/** Lo que es nuestro (la procedencia, el fijado), sin huella. Las licencias, con la suya (se comparan
 * por nombre: una copia exacta puede llevar un nombre propio). */
const PROPIOS = new Set(["PROCEDENCIA.org", "fijado.env"]);

function ficheros(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? ficheros(join(dir, e.name)) : [relative(DIR, join(dir, e.name))],
  );
}

const huellas = new Map(
  [
    ...readFileSync(join(DIR, "PROCEDENCIA.org"), "utf8").matchAll(
      /^- =(\S+)= =([0-9a-f]{64})=$/gm,
    ),
  ].map((m) => [m[1] ?? "", m[2] ?? ""]),
);

describe("vendor/quartz-chord-graph", () => {
  it("cada fichero copiado tiene su huella, y es la suya", () => {
    const copiados = ficheros(DIR).filter((f) => !PROPIOS.has(f));
    expect(copiados.length).toBeGreaterThan(0);
    expect([...huellas.keys()].sort()).toEqual(copiados.sort());
    for (const f of copiados) {
      const h = createHash("sha256")
        .update(readFileSync(join(DIR, f)))
        .digest("hex");
      expect(h, f).toBe(huellas.get(f));
    }
  });

  it("fija un commit entero del paquete", () => {
    const fijado = readFileSync(join(DIR, "fijado.env"), "utf8");
    expect(fijado).toMatch(/^COMMIT=[0-9a-f]{40}$/m);
  });
});
