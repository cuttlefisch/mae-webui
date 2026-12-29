// SPDX-License-Identifier: GPL-3.0-or-later
// Las carpetas de registros de los entornos de pruebas (desarrollo/registros-entorno.ts): se guardan
// las más nuevas, solo se borran las suyas, y caben las de dos vueltas enteras.
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  carpetaDeRegistros,
  podarRegistros,
  REGISTROS_GUARDADOS,
} from "../../desarrollo/registros-entorno.ts";
import { RAIZ } from "../../desarrollo/entorno.ts";

const creadas: string[] = [];
const base = () => {
  const d = mkdtempSync(join(tmpdir(), "registros-entorno-"));
  creadas.push(d);
  return d;
};
afterEach(() => {
  for (const d of creadas.splice(0)) rmSync(d, { recursive: true, force: true });
});

const sello = (i: number) =>
  `${new Date(Date.UTC(2026, 11, 8, 10, 0, i)).toISOString().replace(/[:.]/g, "-")}-100-${String(i)}`;

describe("podarRegistros", () => {
  test("guarda las más nuevas por su sello, y borra las demás con lo de dentro", () => {
    const b = base();
    // Creadas en desorden: el orden es el del sello, no el de creación.
    for (const i of [3, 0, 4, 1, 2]) {
      mkdirSync(join(b, sello(i)));
      writeFileSync(join(b, sello(i), "demonio.log"), "x");
    }
    podarRegistros(b, 2);
    expect(readdirSync(b).sort()).toEqual([sello(3), sello(4)]);
  });

  test("lo que no tiene el nombre de una de aquí no se toca", () => {
    const b = base();
    for (let i = 0; i < 3; i++) mkdirSync(join(b, sello(i)));
    mkdirSync(join(b, "otra-cosa"));
    writeFileSync(join(b, "notas.txt"), "mío");
    podarRegistros(b, 1);
    expect(readdirSync(b).sort()).toEqual([sello(2), "notas.txt", "otra-cosa"].sort());
    expect(readFileSync(join(b, "notas.txt"), "utf8")).toBe("mío");
  });

  test("sin la carpeta, nada (no lanza)", () => {
    expect(() => {
      podarRegistros(join(base(), "no-existe"));
    }).not.toThrow();
  });
});

describe("carpetaDeRegistros", () => {
  test("crea una carpeta 0700 con el nombre que la poda reconoce, y poda", () => {
    const b = base();
    for (let i = 0; i < REGISTROS_GUARDADOS + 5; i++) mkdirSync(join(b, sello(i)));
    const d = carpetaDeRegistros(new Date(Date.UTC(2027, 0, 1)), b);
    expect(statSync(d).mode & 0o777).toBe(0o700);
    const quedan = readdirSync(b);
    expect(quedan).toHaveLength(REGISTROS_GUARDADOS);
    // La nueva es la más nueva: nunca se poda a sí misma.
    expect(quedan).toContain(d.slice(b.length + 1));
  });
});

test("caben las carpetas de dos vueltas enteras (una por fichero de pruebas que monta un entorno)", () => {
  const ficheros = (dir: string): string[] =>
    readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".ts"))
      .map((f) => join(dir, f));
  const montan = ficheros(join(RAIZ, "pruebas")).filter((f) =>
    /montarEntornoServidor\(/.test(readFileSync(f, "utf8")),
  ).length;
  expect(montan).toBeGreaterThan(0);
  expect(REGISTROS_GUARDADOS).toBeGreaterThanOrEqual(2 * montan);
});
