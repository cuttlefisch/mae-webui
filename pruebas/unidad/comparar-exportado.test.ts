// SPDX-License-Identifier: GPL-3.0-or-later
// La comparación de la vuelta de la siembra (desarrollo/comparar-exportado.ts): sobre lo exportado de
// verdad siempre cuadra, así que aquí se prueba que dice lo que no cuadra.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compararExportado } from "../../desarrollo/comparar-exportado";
import { rutaDeVector } from "../../desarrollo/repo-org-literal";

const vectores = [
  { nombre: "uno", n: ":PROPERTIES:\n:ID: a\n:END:\nTexto ñ\n" },
  { nombre: "dos", n: ":PROPERTIES:\n:ID: b\n:END:\nSin salto" },
];
let dir = "";
const poner = (ruta: string, texto: string | Buffer) => {
  mkdirSync(join(dir, ruta, ".."), { recursive: true });
  writeFileSync(join(dir, ruta), texto);
};
const exportar = () => {
  dir = mkdtempSync(join(tmpdir(), "exportado-"));
  vectores.forEach((v, i) => {
    poner(rutaDeVector(i), v.n);
  });
};
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("compararExportado", () => {
  it("lo exportado igual a N(F), fichero a fichero: nada que decir", () => {
    exportar();
    expect(compararExportado(dir, vectores)).toEqual([]);
  });
  it("un byte distinto (un salto de línea de más) se dice", () => {
    exportar();
    poner(rutaDeVector(1), `${vectores[1]?.n ?? ""}\n`);
    expect(compararExportado(dir, vectores)).toEqual([
      `distinto de N(F): ${rutaDeVector(1)} (dos)`,
    ]);
  });
  it("lo que cambió el editor se compara con lo esperado, no con N(F); y lo de N(F) ahí ya no vale", () => {
    exportar();
    const cambiado = ":PROPERTIES:\n:ID: b\n:END:\n#+title: Nuevo\nSin salto";
    poner(rutaDeVector(1), cambiado);
    expect(compararExportado(dir, vectores, { [rutaDeVector(1)]: cambiado })).toEqual([]);
    expect(compararExportado(dir, vectores)).toEqual([
      `distinto de N(F): ${rutaDeVector(1)} (dos)`,
    ]);
    // Si el editor no llegó a cambiarlo (sigue N(F)), se dice.
    poner(rutaDeVector(1), vectores[1]?.n ?? "");
    expect(compararExportado(dir, vectores, { [rutaDeVector(1)]: cambiado })).toEqual([
      `distinto de lo cambiado: ${rutaDeVector(1)} (dos)`,
    ]);
  });
  it("un fichero que falta y uno de más se dicen", () => {
    exportar();
    rmSync(join(dir, rutaDeVector(0)));
    poner("otro/x.org", "x");
    expect(compararExportado(dir, vectores).sort()).toEqual(
      [`de más: otro/x.org`, `falta: ${rutaDeVector(0)} (uno)`].sort(),
    );
  });
});
