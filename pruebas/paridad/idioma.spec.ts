// SPDX-License-Identifier: GPL-3.0-or-later
// P-164 y P-165 de la lista de paridad, nuevas las dos (la referencia no las cumple: se exigen solo con
// PARIDAD_CANDIDATO=1).
// - P-164: cada cadena que escribe el motor (nombres de controles, encabezados de las páginas que
//   genera, avisos, fechas) está en la locale configurada. Se construye la misma fijación con otra
//   locale (PARIDAD_SITIO_DIR_2) y una cadena del motor que sale igual en las dos no está traducida.
//   Del motor es lo que no viene del bundle: un texto o una etiqueta (aria-label, placeholder, title,
//   alt) que no está en ningún fichero de org de la fijación, ni es una carpeta, una etiqueta o el
//   título del sitio. Los nombres propios que no se traducen (los de las paletas, por ejemplo) se dan
//   en PARIDAD_NOMBRES_PROPIOS, un JSON con una lista.
// - P-165: un solo <main>, con el artículo dentro, y la cabecera, los paneles y el pie fuera.
//
//   PARIDAD_FIJACION=<fijación> PARIDAD_SITIO_DIR=<sitio en su locale> PARIDAD_SITIO_DIR_2=<el mismo,
//     en otra locale> [PARIDAD_NOMBRES_PROPIOS=<json>] [PARIDAD_CANDIDATO=1] npx playwright test …
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test, type Page } from "@playwright/test";
import { direcciones } from "./direcciones.ts";
import { leerFijacion, type Fijacion } from "./fijacion.ts";
import { exigir } from "./nuevos.ts";
import { servir, sitio } from "./sitio.ts";

const DIR_FIJACION = process.env["PARIDAD_FIJACION"];
const DIR_2 = process.env["PARIDAD_SITIO_DIR_2"];
const PROPIOS: string[] = process.env["PARIDAD_NOMBRES_PROPIOS"]
  ? (JSON.parse(readFileSync(process.env["PARIDAD_NOMBRES_PROPIOS"], "utf8")) as string[])
  : [];
let fij: Fijacion;
let contenido = "";
let origen = "";
let origen2 = "";
const paradas: (() => Promise<void>)[] = [];

test.beforeAll(async () => {
  if (!DIR_FIJACION) return;
  fij = leerFijacion(DIR_FIJACION);
  // Todo lo que viene del bundle, en minúsculas: el texto de cada fichero de org, las carpetas, las
  // etiquetas y el título del sitio.
  const textos: string[] = [];
  const recorrer = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const f = join(d, e.name);
      if (e.isDirectory()) {
        textos.push(e.name);
        recorrer(f);
      } else if (e.name.endsWith(".org")) textos.push(readFileSync(f, "utf8"));
    }
  };
  recorrer(join(DIR_FIJACION, "bundle"));
  textos.push(fij.sitio.title ?? "", ...fij.paginas.flatMap((p) => p.etiquetas), ...PROPIOS);
  // Con el espacio plegado: un párrafo de org va en varias líneas, y en la página, en una.
  contenido = textos.join("\n").replace(/\s+/g, " ").toLowerCase();
  const s = await sitio();
  if (s === null) throw new Error("falta PARIDAD_SITIO_DIR o PARIDAD_SITIO_URL");
  origen = s.origen;
  paradas.push(s.parar);
  if (DIR_2) {
    const s2 = await servir(DIR_2);
    origen2 = s2.origen;
    paradas.push(s2.parar);
  }
});
test.afterAll(async () => {
  for (const p of paradas) await p();
});
test.beforeEach(({ browserName }) => {
  test.skip(!DIR_FIJACION, "solo con PARIDAD_FIJACION");
  test.skip(browserName !== "chromium", "las cadenas no dependen del navegador");
});

/**
 * Las cadenas de la página que no vienen del bundle: textos y etiquetas, partidos por «·», «|», «—» y
 * «: » (para «Atrás: <título>», la etiqueta del motor y el título por separado). Un título recortado
 * por el motor («…» al final) cuenta como contenido si su principio lo es.
 */
async function cadenasDelMotor(page: Page, url: string): Promise<Set<string>> {
  await page.goto(url);
  await page.waitForLoadState("networkidle");
  const todas = await page.evaluate(() => {
    const out: string[] = [];
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const p = n.parentElement;
      if (!p || p.closest("script, style, template, noscript")) continue;
      out.push(n.textContent ?? "");
    }
    for (const e of document.querySelectorAll("[aria-label], [placeholder], [title], img[alt]"))
      for (const a of ["aria-label", "placeholder", "title", "alt"]) {
        const v = e.getAttribute(a);
        if (v) out.push(v);
      }
    out.push(document.title);
    return out;
  });
  const res = new Set<string>();
  for (const t of todas)
    for (const trozo of t.split(/[·|—]|: /)) {
      const c = trozo.replace(/\s+/g, " ").trim();
      const sinRecorte = c.replace(/…$/, "").trim().toLowerCase();
      if (!/\p{L}{2,}/u.test(c) || contenido.includes(sinRecorte)) continue;
      res.add(c);
    }
  return res;
}

test("P-164 (nuevo): las cadenas del motor cambian con la locale", async ({ page }) => {
  test.skip(!DIR_2, "solo con PARIDAD_SITIO_DIR_2, la fijación construida en otra locale");
  const iguales = new Map<string, string[]>();
  const rutas = [...fij.paginas.map((p) => `/${p.id}`), direcciones().etiquetas];
  for (const r of rutas) {
    const a = await cadenasDelMotor(page, origen + r);
    const b = await cadenasDelMotor(page, origen2 + r);
    for (const c of a) if (b.has(c)) iguales.set(c, [...(iguales.get(c) ?? []), r]);
  }
  const lista = [...iguales].map(([c, rs]) => `«${c}» (${String(rs.length)} páginas)`);
  exigir("P-164", lista.length === 0, `sin traducir: ${lista.join(", ")}`);
});

test("P-165 (nuevo): un solo <main>, con el artículo, y la cabecera, los paneles y el pie fuera", async ({
  page,
}) => {
  for (const p of fij.paginas) {
    await page.goto(`${origen}/${p.id}`);
    await page.waitForLoadState("networkidle");
    const r = await page.evaluate(() => {
      const mains = document.querySelectorAll("main");
      const m = mains[0];
      const fuera = (sel: string) =>
        [...document.querySelectorAll(sel)].every((e) => !m?.contains(e));
      return {
        mains: mains.length,
        h1Dentro: !!m && !!document.querySelector("h1") && m.contains(document.querySelector("h1")),
        fuera: fuera("body > header, header[role=banner], footer, nav, aside"),
      };
    });
    exigir(
      "P-165",
      r.mains === 1 && r.h1Dentro && r.fuera,
      `${p.archivo}: ${String(r.mains)} <main>, h1 dentro: ${String(r.h1Dentro)}, cabecera, paneles y pie fuera: ${String(r.fuera)}`,
    );
  }
});
