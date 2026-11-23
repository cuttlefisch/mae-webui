// SPDX-License-Identifier: GPL-3.0-or-later
// P-138 de la lista de paridad: sin red, todo funciona. Cada página de la fijación se carga con toda
// petición fuera del sitio abortada, y ninguna da un error en la consola ni un error de la página.
// (Que no se pida nada de fuera lo mira paridad.spec.ts, §1; esto mira que sin red no se rompa nada.)
//
//   PARIDAD_FIJACION=<fijación> PARIDAD_SITIO_DIR=<su sitio construido> …
import { expect, test } from "@playwright/test";
import { leerFijacion, type Fijacion } from "./fijacion.ts";
import { sitio } from "./sitio.ts";

const DIR_FIJACION = process.env["PARIDAD_FIJACION"];
let fij: Fijacion;
let origen = "";
let parar: () => Promise<void> = () => Promise.resolve();

test.beforeAll(async () => {
  if (!DIR_FIJACION) return;
  fij = leerFijacion(DIR_FIJACION);
  const s = await sitio();
  if (s === null) throw new Error("falta PARIDAD_SITIO_DIR o PARIDAD_SITIO_URL");
  origen = s.origen;
  parar = s.parar;
});
test.afterAll(async () => {
  await parar();
});
test.beforeEach(() => {
  test.skip(!DIR_FIJACION, "solo con PARIDAD_FIJACION");
});

test("P-138: sin red, cada página carga sin un error en la consola ni de la página", async ({
  page,
  context,
}) => {
  const abortadas: string[] = [];
  await context.route("**/*", (r) => {
    if (new URL(r.request().url()).origin === new URL(origen).origin) return r.continue();
    abortadas.push(r.request().url());
    return r.abort("internetdisconnected");
  });
  const errores: string[] = [];
  let actual = "";
  page.on("pageerror", (e) => errores.push(`${actual}: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") errores.push(`${actual}: ${m.text()}`);
  });
  for (const p of fij.paginas) {
    actual = p.archivo;
    await page.goto(`${origen}/${p.id}`);
    await page.waitForLoadState("networkidle");
    await page.waitForFunction(() => !document.querySelector('meta[http-equiv="refresh" i]'));
  }
  expect(errores, "P-138: sin errores sin red").toEqual([]);
  // Lo que se intentó pedir fuera, para el informe (§1 ya exige que no haya nada).
  test.info().annotations.push({ type: "abortadas", description: String(abortadas.length) });
});
