// SPDX-License-Identifier: GPL-3.0-or-later
// El contrato de componentes (§3.18, P-153 a P-156, P-158, P-159) de la lista de paridad, con las
// sondas de sondas.ts en cada ranura. (P-157, un componente que no carga o que lanza al pintar y para
// la construcción, son dos casos negativos; P-160 a P-163, los ejemplos, van en metadatos.spec.ts.)
//
//   PARIDAD_FIJACION=<fijación> PARIDAD_SITIO_DIR=<sin sondas> PARIDAD_SITIO_DIR_SONDAS=<con sondas>
//     PARIDAD_SITIO_DIR_SONDAS_VACIAS=<con sondas vacías> [PARIDAD_CANDIDATO=1] …
import { expect, test, type Page } from "@playwright/test";
import { leerFijacion, type Fijacion, type Pagina } from "./fijacion.ts";
import { nombres } from "./nombres.ts";
import { exigir } from "./nuevos.ts";
import { servir } from "./sitio.ts";
import { RANURAS } from "./sondas.ts";

const DIR_FIJACION = process.env["PARIDAD_FIJACION"];
const DIR_SIN = process.env["PARIDAD_SITIO_DIR"];
const DIR_SONDAS = process.env["PARIDAD_SITIO_DIR_SONDAS"];
const DIR_VACIAS = process.env["PARIDAD_SITIO_DIR_SONDAS_VACIAS"];
const N = nombres();
let fij: Fijacion;
const origen: Record<"sin" | "sondas" | "vacias", string> = { sin: "", sondas: "", vacias: "" };
const paradas: (() => Promise<void>)[] = [];

test.beforeAll(async () => {
  if (!DIR_FIJACION || !DIR_SONDAS) return;
  fij = leerFijacion(DIR_FIJACION);
  for (const [k, d] of [
    ["sin", DIR_SIN],
    ["sondas", DIR_SONDAS],
    ["vacias", DIR_VACIAS],
  ] as const) {
    if (!d) continue;
    const s = await servir(d);
    origen[k] = s.origen;
    paradas.push(s.parar);
  }
});
test.afterAll(async () => {
  for (const p of paradas) await p();
});
test.beforeEach(() => {
  test.skip(!DIR_FIJACION || !DIR_SONDAS, "solo con PARIDAD_FIJACION y PARIDAD_SITIO_DIR_SONDAS");
});

const pagina = (archivo: string): Pagina => {
  const p = fij.paginas.find((x) => x.archivo === archivo);
  if (!p) throw new Error(`la fijación no tiene ${archivo}`);
  return p;
};
async function abrir(page: Page, sitio: keyof typeof origen, p: Pagina): Promise<void> {
  await page.goto(`${origen[sitio]}/${p.id}`);
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(() => !document.querySelector('meta[http-equiv="refresh" i]'));
}
type Caja = { x: number; y: number; w: number; h: number };
const caja = (page: Page, sel: string): Promise<Caja | null> =>
  page.evaluate((s) => {
    const e = document.querySelector(s);
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { x: r.left, y: r.top + scrollY, w: r.width, h: r.height };
  }, sel);
const sonda = (r: string) => `[data-paridad-sonda="${r}"]`;

test("P-153: cada sonda en su ranura: la cabeza, la cabecera, antes y después del cuerpo, el pie del panel izquierdo, el panel derecho y el pie", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const p = pagina("guides/getting-started.org");
  await abrir(page, "sondas", p);
  // La cabeza del documento.
  const cabeza = await page.evaluate(() => {
    const m = document.head.querySelector('meta[name="paridad-sonda"]');
    return m ? m.getAttribute("data-id") : null;
  });
  expect(cabeza, "P-153: la sonda de la cabeza, en <head>, con el ID de la página").toBe(p.id);
  for (const r of RANURAS)
    await expect(page.locator(sonda(r)), `P-153: la sonda ${r}`).toHaveCount(1);
  // Las posiciones, contra lo que hay en la página.
  await page
    .locator("article p")
    .first()
    .evaluate((e) => {
      e.setAttribute("data-paridad-primero", "");
    });
  await page
    .locator("article > *, article .markdown-preview-view > *")
    .last()
    .evaluate((e) => {
      e.setAttribute("data-paridad-ultimo", "");
    });
  const h1 = await caja(page, "h1");
  const art = await caja(page, "article");
  const primero = await caja(page, "[data-paridad-primero]");
  const ultimo = await caja(page, "[data-paridad-ultimo]");
  const ex = await page
    .getByRole("heading", { name: N.explorador, exact: true, includeHidden: true })
    .locator("xpath=ancestor::*[not(self::button)][.//a[@href]][1]")
    .first()
    .boundingBox();
  const c: Record<string, Caja | null> = {};
  for (const r of RANURAS) c[r] = await caja(page, sonda(r));
  if (!h1 || !art || !primero || !ultimo || !ex) throw new Error("faltan cajas de la página");
  const sc = await page.evaluate(() => scrollY);
  const dentro = (k: string) => {
    const v = c[k];
    if (!v) throw new Error(`sin caja para ${k}`);
    return v;
  };
  expect(
    dentro("cabecera").y + dentro("cabecera").h,
    "P-153: la cabecera, encima del título",
  ).toBeLessThanOrEqual(h1.y + 1);
  expect(
    dentro("antesDelCuerpo").y,
    "P-153: antes del cuerpo, tras el título",
  ).toBeGreaterThanOrEqual(h1.y + h1.h - 1);
  expect(
    dentro("antesDelCuerpo").y + dentro("antesDelCuerpo").h,
    "P-153: antes del cuerpo, encima del primer párrafo",
  ).toBeLessThanOrEqual(primero.y + 1);
  expect(
    dentro("despuesDelCuerpo").y,
    "P-153: después del cuerpo, tras lo último del artículo",
  ).toBeGreaterThanOrEqual(ultimo.y + ultimo.h - 1);
  expect(
    dentro("pieIzquierdo").x + dentro("pieIzquierdo").w,
    "P-153: el pie del panel izquierdo, a la izquierda del artículo",
  ).toBeLessThanOrEqual(art.x + 1);
  expect(
    dentro("pieIzquierdo").y,
    "P-153: el pie del panel izquierdo, debajo del explorador",
  ).toBeGreaterThanOrEqual(ex.y + sc + ex.height - 1);
  expect(
    dentro("panelDerecho").x,
    "P-153: el panel derecho, a la derecha del artículo",
  ).toBeGreaterThanOrEqual(art.x + art.w - 1);
  expect(
    dentro("pie").y,
    "P-153: el pie, tras el artículo y lo de después del cuerpo",
  ).toBeGreaterThanOrEqual(
    Math.max(art.y + art.h, dentro("despuesDelCuerpo").y + dentro("despuesDelCuerpo").h) - 1,
  );
});

test("P-154: cada sonda recibe los datos de la página y del sitio", async ({ page }) => {
  const kb = fij.sitio.kb_id ?? "";
  const locale = fij.sitio.locale ?? "";
  const malas: string[] = [];
  for (const p of fij.paginas) {
    await abrir(page, "sondas", p);
    const d = await page
      .locator(sonda("antesDelCuerpo"))
      .evaluate(
        (e) =>
          Object.fromEntries(Object.entries((e as HTMLElement).dataset)) as Record<string, string>,
      );
    const estado = /^\s*:STATE:\s*(\S+)/m.exec(p.texto)?.[1] ?? "";
    const camino = decodeURIComponent(new URL(page.url()).pathname)
      .replace(/^\//, "")
      .replace(/\.html$/, "");
    const esperado: Record<string, string> = {
      id: p.id,
      titulo: p.titulo,
      etiquetas: [...p.etiquetas].sort().join(","),
      url: camino,
      locale,
      base: "/",
      kb,
      estado,
    };
    const dado: Record<string, string> = {
      ...d,
      etiquetas: (d["etiquetas"] ?? "").split(",").filter(Boolean).sort().join(","),
    };
    for (const [k, v] of Object.entries(esperado))
      if (dado[k] !== v) malas.push(`${p.archivo}: ${k} «${String(dado[k])}», no «${v}»`);
    // La fecha y las propiedades de fichero: lo nuevo de la fila (la referencia no da ninguna).
    exigir(
      "P-154",
      (d["actualizada"] ?? "") === (p.actualizada ?? ""),
      `${p.archivo}: actualizada «${d["actualizada"] ?? ""}», no «${p.actualizada ?? ""}»`,
    );
    const ordenadas = (o: unknown) =>
      o !== null && typeof o === "object" && !Array.isArray(o)
        ? JSON.stringify(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)))
        : null;
    let dadas: unknown = null;
    try {
      dadas = JSON.parse(d["propiedades"] ?? "");
    } catch {
      // ni JSON: no se dan
    }
    exigir(
      "P-154",
      ordenadas(dadas) === ordenadas(p.propiedades),
      `${p.archivo}: propiedades ${d["propiedades"] ?? "(ninguna)"}, no ${JSON.stringify(p.propiedades)}`,
    );
  }
  expect(malas, "P-154").toEqual([]);
});

test("P-155: lo que pinta un componente pasa por el mismo saneado: ni su <script> ni su onerror llegan", async ({
  page,
}) => {
  await abrir(page, "sondas", pagina("guides/getting-started.org"));
  const r = await page.evaluate(() => {
    const s = document.querySelector('[data-paridad-sonda="antesDelCuerpo"]');
    return {
      guiones: s ? s.querySelectorAll("script").length : -1,
      on: s
        ? [...s.querySelectorAll("*")].filter((e) =>
            [...e.attributes].some((a) => /^on/i.test(a.name)),
          ).length
        : -1,
      hostil: (window as unknown as { __paridadSondaHostil?: number }).__paridadSondaHostil ?? null,
    };
  });
  exigir(
    "P-155",
    r.guiones === 0 && r.on === 0 && r.hostil === null,
    `${String(r.guiones)} <script>, ${String(r.on)} on*, window.__paridadSondaHostil = ${String(r.hostil)}`,
  );
});

test("P-156: el guion de cada componente corre una vez por navegación y limpia antes de la siguiente", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await abrir(page, "sondas", pagina("index.org"));
  const cuenta = () =>
    page.evaluate(() => ({
      nav: {
        ...((window as unknown as { __paridadSondaNav?: Record<string, number> })
          .__paridadSondaNav ?? {}),
      },
      js: [...document.querySelectorAll("[data-paridad-sonda-js]")].map(
        (e) => e.getAttribute("data-paridad-sonda-js") ?? "",
      ),
    }));
  const antes = await cuenta();
  const destinos = [
    pagina("guides/getting-started.org").titulo,
    "home page",
    pagina("guides/getting-started.org").titulo,
  ];
  for (const [i, t] of destinos.entries()) {
    const h1 = await page.getByRole("heading", { level: 1 }).textContent();
    await page.locator("article").getByRole("link", { name: t, exact: true }).first().click();
    await page.waitForFunction((a) => document.querySelector("h1")?.textContent !== a, h1);
    await page.waitForTimeout(200);
    const c = await cuenta();
    for (const r of RANURAS) {
      expect(
        (c.nav[r] ?? 0) - (antes.nav[r] ?? 0),
        `P-156: ${r}, una vez por navegación (tras ${String(i + 1)})`,
      ).toBe(i + 1);
      expect(
        c.js.filter((x) => x === r).length,
        `P-156: ${r}, sin duplicados (tras ${String(i + 1)})`,
      ).toBe(1);
    }
  }
});

test("P-158: una ranura ocupada por algo vacío no mueve nada de lo que trae el motor", async ({
  page,
}) => {
  test.skip(
    !DIR_SIN || !DIR_VACIAS,
    "solo con PARIDAD_SITIO_DIR y PARIDAD_SITIO_DIR_SONDAS_VACIAS",
  );
  await page.setViewportSize({ width: 1400, height: 900 });
  const p = pagina("guides/getting-started.org");
  const medir = async (sitio: "sin" | "vacias") => {
    await abrir(page, sitio, p);
    return page.evaluate(
      (nombres_) => {
        const box = (e: Element | null | undefined) => {
          if (!e) return null;
          const r = e.getBoundingClientRect();
          return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];
        };
        const porNombre = (n: string) =>
          [...document.querySelectorAll("h1,h2,h3,button,[role=group]")].find(
            (e) => (e.getAttribute("aria-label") ?? e.textContent).trim() === n,
          );
        return {
          h1: box(document.querySelector("h1")),
          primero: box(document.querySelector("article p")),
          articulo: box(document.querySelector("article")),
          explorador: box(porNombre(nombres_.explorador)),
          grafo: box(porNombre(nombres_.grafo)),
          buscar: box(porNombre(nombres_.buscar)),
          pie: box(document.querySelector("footer")),
        };
      },
      { explorador: N.explorador, grafo: N.grafo, buscar: N.buscar },
    );
  };
  const sin = await medir("sin");
  const vacias = await medir("vacias");
  const malas = Object.entries(sin)
    .filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(vacias[k as keyof typeof vacias]))
    .map(
      ([k, v]) =>
        `${k}: ${JSON.stringify(v)} → ${JSON.stringify(vacias[k as keyof typeof vacias])}`,
    );
  exigir("P-158", malas.length === 0, malas.join("; "));
});

for (const ancho of [1000, 390]) {
  test(`P-159: la sonda de la cabecera, alineada y sin pisar los controles del motor, sin desplazamiento horizontal [${String(ancho)} px]`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: ancho, height: 900 });
    await abrir(page, "sondas", pagina("guides/getting-started.org"));
    const r = await page.evaluate(() => {
      const s = document.querySelector('[data-paridad-sonda="cabecera"]');
      if (!s) return null;
      const b = s.getBoundingClientRect();
      const otros = [...document.querySelectorAll("button, a[href], [role=button]")]
        .filter(
          (e) =>
            !s.contains(e) && !e.contains(s) && e.checkVisibility({ checkVisibilityCSS: true }),
        )
        .map((e) => ({ e, r: e.getBoundingClientRect() }))
        .filter(({ r }) => r.width > 0 && r.height > 0);
      const pisan = otros
        .filter(
          ({ r }) =>
            r.left < b.right - 0.5 &&
            r.right > b.left + 0.5 &&
            r.top < b.bottom - 0.5 &&
            r.bottom > b.top + 0.5,
        )
        .map(({ e }) => (e.getAttribute("aria-label") ?? e.textContent).trim().slice(0, 30));
      const enSuLinea = otros
        .filter(({ r }) => r.top < b.bottom - 0.5 && r.bottom > b.top + 0.5)
        .map(({ e }) => (e.getAttribute("aria-label") ?? e.textContent).trim().slice(0, 30));
      return { pisan, enSuLinea, horizontal: document.documentElement.scrollWidth > innerWidth };
    });
    expect(r, "la sonda de la cabecera").not.toBeNull();
    expect(r?.pisan, `P-159: nada pisa la sonda [${String(ancho)} px]`).toEqual([]);
    // Lo nuevo de la fila es solo lo de 390 px; a 1000 px se exige también a la referencia.
    if (ancho === 390) {
      exigir("P-159", r?.horizontal === false, "sin desplazamiento horizontal [390 px]");
      exigir(
        "P-159",
        (r?.enSuLinea ?? []).length === 0,
        `a 390 px, en su propia línea (comparte con ${JSON.stringify(r?.enSuLinea)})`,
      );
    } else
      expect(r?.horizontal, `P-159: sin desplazamiento horizontal [${String(ancho)} px]`).toBe(
        false,
      );
  });
}
