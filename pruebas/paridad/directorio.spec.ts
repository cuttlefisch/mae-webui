// SPDX-License-Identifier: GPL-3.0-or-later
// P-140 de la lista de paridad: el sitio es un directorio que se basta solo, que se sirve de solo
// lectura desde cualquier ruta, y cambiar de directorio cambia el sitio. Se copia a otra ruta, se deja
// de solo lectura y se sirve por un enlace simbólico; cada página carga con todo lo suyo, y al
// apuntar el enlace a otra construcción (PARIDAD_SITIO_DIR_2, la misma fijación en otra locale), la
// siguiente petición ya es de ella. (La batería entera contra una copia de solo lectura es la otra
// mitad: PARIDAD_SITIO_DIR=<la copia>.)
//
//   PARIDAD_FIJACION=<fijación> PARIDAD_SITIO_DIR=<su sitio construido> [PARIDAD_SITIO_DIR_2=<otro>] …
import { randomBytes } from "node:crypto";
import { chmodSync, cpSync, readdirSync, renameSync, rmSync, statSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { leerFijacion, type Fijacion } from "./fijacion.ts";
import { servir } from "./sitio.ts";

const DIR_FIJACION = process.env["PARIDAD_FIJACION"];
const DIR = process.env["PARIDAD_SITIO_DIR"];
const DIR_2 = process.env["PARIDAD_SITIO_DIR_2"];
let fij: Fijacion;
let raiz = "";
let enlace = "";
let origen = "";
let parar: () => Promise<void> = () => Promise.resolve();

/** Pone un árbol de solo lectura (o de nuevo escribible, para borrarlo). */
function permisos(dir: string, escribible: boolean): void {
  for (const f of readdirSync(dir, { recursive: true }).map(String)) {
    const r = join(dir, f);
    chmodSync(
      r,
      statSync(r).isDirectory() ? (escribible ? 0o755 : 0o555) : escribible ? 0o644 : 0o444,
    );
  }
  chmodSync(dir, escribible ? 0o755 : 0o555);
}

test.beforeAll(async () => {
  if (!DIR_FIJACION || !DIR) return;
  fij = leerFijacion(DIR_FIJACION);
  // Junto al sitio (no en /tmp): otra ruta, en el mismo disco.
  raiz = join(dirname(DIR), `p140-${randomBytes(4).toString("hex")}`);
  for (const [nombre, de] of [
    ["a", DIR],
    ["b", DIR_2],
  ] as const) {
    if (!de) continue;
    cpSync(de, join(raiz, nombre), { recursive: true });
    permisos(join(raiz, nombre), false);
  }
  enlace = join(raiz, "actual");
  symlinkSync(join(raiz, "a"), enlace);
  const s = await servir(enlace);
  origen = s.origen;
  parar = s.parar;
});
test.afterAll(async () => {
  await parar();
  if (!raiz) return;
  for (const n of ["a", "b"]) {
    try {
      permisos(join(raiz, n), true);
    } catch {
      // no se copió
    }
  }
  rmSync(raiz, { recursive: true, force: true });
});
test.beforeEach(() => {
  test.skip(!DIR_FIJACION || !DIR, "solo con PARIDAD_FIJACION y PARIDAD_SITIO_DIR");
});

test("P-140: de solo lectura, en otra ruta y por un enlace, cada página carga con todo lo suyo; cambiar el enlace cambia el sitio", async ({
  page,
}) => {
  const faltan: string[] = [];
  // También lo que el navegador no llega a pedir (una ruta de la máquina, file://): sale en la consola.
  page.on("console", (m) => {
    if (m.type() === "error") faltan.push(`consola: ${m.text()}`);
  });
  page.on("response", (r) => {
    if (r.status() >= 400 && new URL(r.url()).origin === new URL(origen).origin)
      faltan.push(`${String(r.status())} ${new URL(r.url()).pathname}`);
  });
  for (const p of fij.paginas) {
    await page.goto(`${origen}/${p.id}`);
    await page.waitForLoadState("networkidle");
    await page.waitForFunction(() => !document.querySelector('meta[http-equiv="refresh" i]'));
    await expect(page.getByRole("heading", { level: 1 }), `P-140: ${p.archivo}`).toHaveText(
      p.titulo,
    );
  }
  expect(faltan, "P-140: nada que falte servido desde la copia").toEqual([]);
  // Cambiar de directorio cambia el sitio: el enlace, a la otra construcción, de una vez.
  test.skip(!DIR_2, "el cambio de directorio, solo con PARIDAD_SITIO_DIR_2");
  const lang = async () => {
    await page.goto(`${origen}/${fij.paginas[0]?.id ?? ""}`);
    await page.waitForLoadState("networkidle");
    return page.evaluate(() => document.documentElement.lang);
  };
  const antes = await lang();
  const nuevo = join(raiz, "siguiente");
  symlinkSync(join(raiz, "b"), nuevo);
  renameSync(nuevo, enlace);
  const despues = await lang();
  expect(
    despues,
    `P-140: tras cambiar el enlace, la otra construcción (${antes} → ${despues})`,
  ).not.toBe(antes);
});
