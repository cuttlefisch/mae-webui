// SPDX-License-Identifier: GPL-3.0-or-later
// Los diagramas (§3.14) de la lista de paridad, menos los colores de los papeles (P-113, P-114, que
// piden los tokens de la paleta) y lo que solo se ve construyendo (P-115, P-117, P-118: casos
// negativos). Lo que se espera sale de la fijación: cada #+begin_src dot con su #+CAPTION, y el que
// tiene enlaces (URL="id:…").
//
//   PARIDAD_FIJACION=<fijación> PARIDAD_SITIO_DIR=<su sitio construido>
//     [PARIDAD_SITIO_DIR_GEMELO=<otra construcción con los mismos diagramas>] [PARIDAD_CANDIDATO=1] …
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { leerFijacion, type Fijacion, type Pagina } from "./fijacion.ts";
import { nombres } from "./nombres.ts";
import { exigir } from "./nuevos.ts";
import { sitio } from "./sitio.ts";

const DIR_FIJACION = process.env["PARIDAD_FIJACION"];
const GEMELO = process.env["PARIDAD_SITIO_DIR_GEMELO"];
const N = nombres();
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

const pagina = (archivo: string): Pagina => {
  const p = fij.paginas.find((x) => x.archivo === archivo);
  if (!p) throw new Error(`la fijación no tiene ${archivo}`);
  return p;
};
const diagramasDe = () => {
  const p = pagina("reference/diagrams.org");
  const out: { leyenda: string; dot: string }[] = [];
  const ls = p.texto.split("\n");
  for (let i = 0; i < ls.length; i++) {
    if (!/^\s*#\+begin_src\s+dot\b/i.test(ls[i] ?? "")) continue;
    const leyenda = /^\s*#\+CAPTION:\s*(.*?)\s*$/i.exec(ls[i - 1] ?? "")?.[1] ?? "";
    const cuerpo: string[] = [];
    for (i++; i < ls.length && !/^\s*#\+end_src/i.test(ls[i] ?? ""); i++) cuerpo.push(ls[i] ?? "");
    out.push({ leyenda, dot: cuerpo.join("\n") });
  }
  return out;
};
/** Un DOT con un error de sintaxis: el de la fijación, por su leyenda. */
const roto = (d: { leyenda: string }) => /syntax error|error de sintaxis/i.test(d.leyenda);
const enlazado = (d: { dot: string }) => /\bURL\s*=\s*"id:/.test(d.dot);
async function abrir(page: Page): Promise<void> {
  await page.goto(`${origen}/${pagina("reference/diagrams.org").id}`);
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(() => !document.querySelector('meta[http-equiv="refresh" i]'));
}
/** Los diagramas dibujados de la página: un svg con nombre en el artículo (no el icono de un botón). */
const dibujos = (page: Page): Locator =>
  page.locator("article svg[aria-label], main svg[aria-label]").filter({ has: page.locator("g") });

test("P-111, P-112, P-116: cada DOT, un svg en el HTML con el nombre de su leyenda; el roto, su código con un aviso", async ({
  page,
}) => {
  const ds = diagramasDe();
  expect(ds.length, "la fijación tiene diagramas").toBeGreaterThan(3);
  await abrir(page);
  const r = await dibujos(page).evaluateAll((vs) =>
    vs.map((v) => ({
      nombre: v.getAttribute("aria-label") ?? "",
      papel: v.getAttribute("role") ?? v.closest("[role]")?.getAttribute("role") ?? "",
    })),
  );
  for (const d of ds.filter((x) => !roto(x))) {
    const v = r.find((x) => x.nombre === d.leyenda);
    expect(v, `P-111, P-112: «${d.leyenda}», un svg con ese nombre`).toBeDefined();
    if (enlazado(d))
      exigir(
        "P-112",
        v?.papel === "group",
        `«${d.leyenda}» tiene enlaces: un grupo, no ${String(v?.papel)}`,
      );
    else expect(v?.papel, `P-112: «${d.leyenda}», role=img`).toBe("img");
  }
  // P-116: el roto, su código en un <pre> y un aviso, sin el mensaje de Graphviz.
  const malo = ds.find(roto);
  if (!malo) throw new Error("la fijación no tiene un diagrama roto");
  const pre = page.locator("article pre, main pre").filter({ hasText: malo.dot.trim() });
  await expect(pre, "P-116: el código del diagrama roto").toHaveCount(1);
  const aviso = await pre.evaluate((p) => {
    const cerca = [
      p.previousElementSibling,
      p.nextElementSibling,
      p.parentElement?.previousElementSibling,
    ].filter(Boolean);
    return cerca.map((e) => e?.textContent.trim() ?? "").find((t) => t.length > 10) ?? "";
  });
  expect(aviso, "P-116: un aviso junto al código").not.toBe("");
  expect(aviso, "P-116: sin el mensaje de Graphviz").not.toMatch(/syntax error|Error:|line \d+/i);
});

test("P-119, P-120: el SVG es el mismo en otra construcción, y solo con lo que admite la lista blanca", async ({
  page,
  request,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "el HTML no depende del navegador");
  await abrir(page);
  const html = await (await request.get(page.url())).text();
  const analizar = (h: string) =>
    page.evaluate((x) => {
      const d = new DOMParser().parseFromString(x, "text/html");
      const vs = [...d.querySelectorAll("article svg[aria-label], main svg[aria-label]")];
      const ids = vs.flatMap((v) =>
        [...v.querySelectorAll("[id]")].map((e) => ({
          id: e.id,
          etiqueta: e.tagName.toLowerCase(),
        })),
      );
      return {
        marcado: vs.map((v) => v.outerHTML),
        prohibidos: vs.flatMap((v) =>
          [
            ...v.querySelectorAll(
              "script, foreignObject, animate, animateMotion, animateTransform, set, title, a, image, use, style",
            ),
          ].map((e) => e.tagName),
        ),
        atributos: vs.flatMap((v) =>
          [...v.querySelectorAll("*")].flatMap((e) =>
            [...e.attributes]
              .filter(
                (a) =>
                  /^on/i.test(a.name) ||
                  (/href$/i.test(a.name) && /^(https?:)?\/\//i.test(a.value)) ||
                  /url\((?!#)/i.test(a.value),
              )
              .map((a) => `${e.tagName}[${a.name}]`),
          ),
        ),
        idsNoDegradado: ids.filter((x) => !/gradient|stop/i.test(x.etiqueta)).map((x) => x.id),
        idsTodos: [...d.querySelectorAll("[id]")].map((e) => e.id),
        idsDiagramas: ids.map((x) => x.id),
      };
    }, h);
  const a = await analizar(html);
  expect(a.prohibidos, "P-120: elementos fuera de la lista").toEqual([]);
  expect(a.atributos, "P-120: atributos fuera de la lista").toEqual([]);
  expect(a.idsNoDegradado, "P-120: solo los degradados llevan id").toEqual([]);
  for (const id of a.idsDiagramas)
    expect(
      a.idsTodos.filter((x) => x === id).length,
      `P-120: el id ${id}, único en la página`,
    ).toBe(1);
  if (GEMELO) {
    const otro = readFileSync(
      join(GEMELO, new URL(page.url()).pathname.replace(/^\//, "") + ".html"),
      "utf8",
    );
    const b = await analizar(otro);
    expect(b.marcado, "P-119: el mismo SVG en las dos construcciones").toEqual(a.marcado);
  }
});

test("P-121: cada diagrama cabe en la columna, mide como mucho el 70 % del alto y nunca más que su tamaño natural", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await abrir(page);
  const r = await dibujos(page).evaluateAll((vs) =>
    vs.map((v) => {
      const b = v.getBoundingClientRect();
      const col = (v.closest("article") ?? document.body).getBoundingClientRect().width;
      const vb = (v.getAttribute("viewBox") ?? "").split(/[\s,]+/).map(Number);
      // El tamaño natural: el viewBox de Graphviz va en puntos (1 pt = 4/3 px).
      const natural = { w: ((vb[2] ?? 0) * 4) / 3, h: ((vb[3] ?? 0) * 4) / 3 };
      let desborda = false;
      for (
        let e: Element | null = v.parentElement;
        e && e.tagName !== "ARTICLE";
        e = e.parentElement
      )
        if (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1)
          desborda = desborda || /auto|scroll/.test(getComputedStyle(e).overflow);
      return {
        nombre: v.getAttribute("aria-label"),
        w: b.width,
        h: b.height,
        col,
        natural,
        alto: innerHeight,
        desborda,
      };
    }),
  );
  expect(r.length).toBeGreaterThan(3);
  for (const d of r) {
    const n = String(d.nombre);
    expect(d.w, `P-121: «${n}», en la columna`).toBeLessThanOrEqual(d.col + 1);
    expect(d.h, `P-121: «${n}», ≤ 70 % del alto`).toBeLessThanOrEqual(0.7 * d.alto + 1);
    expect(d.w, `P-121: «${n}», no más ancho que su tamaño natural`).toBeLessThanOrEqual(
      d.natural.w + 1,
    );
    expect(d.h, `P-121: «${n}», no más alto que su tamaño natural`).toBeLessThanOrEqual(
      d.natural.h + 1,
    );
    expect(d.desborda, `P-121: «${n}», sin barra de desplazamiento`).toBe(false);
  }
});

test("P-122 a P-125: el diálogo de un diagrama: se abre por clic y por teclado, Ajustar y 100 %, se cierra de tres maneras, mueve sin copiar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await abrir(page);
  const ds = diagramasDe().filter((d) => !roto(d) && !enlazado(d));
  const pequeno = ds.find((d) => /single|small|pequeñ/i.test(d.leyenda)) ?? ds[0];
  if (!pequeno) throw new Error("sin diagramas");
  const dibujo = () => page.locator(`svg[aria-label="${pequeno.leyenda}"]`);
  const abridor = () =>
    dibujo().locator("xpath=ancestor-or-self::*[@tabindex or self::button or self::figure][1]");
  const dialogo = page.getByRole("dialog").filter({ visible: true });
  const repetidos = () =>
    page.evaluate(() => {
      const ids = [...document.querySelectorAll("[id]")].map((e) => e.id);
      return ids.filter((x, i) => ids.indexOf(x) !== i);
    });
  // P-122: por clic; botones con el nombre que se ve; el modo activo, marcado.
  await abridor().click();
  await expect(dialogo, "P-122: abierto por clic").toHaveCount(1);
  await expect(
    dialogo.locator(`svg[aria-label="${pequeno.leyenda}"]`),
    "P-125: el diagrama, dentro",
  ).toHaveCount(1);
  expect(await repetidos(), "P-125: movido, no copiado").toEqual([]);
  const botones = await dialogo.getByRole("button").evaluateAll((bs) =>
    bs.map((b) => ({
      visible: b.textContent.trim(),
      nombre: (b.getAttribute("aria-label") ?? b.textContent).trim(),
      pulsado: b.getAttribute("aria-pressed"),
    })),
  );
  for (const b of botones)
    expect(b.nombre, `P-122: el nombre de «${b.visible}», el que se ve`).toBe(b.visible);
  expect(botones.filter((b) => b.pulsado === "true").length, "P-122: un modo activo").toBe(1);
  // P-123: Ajustar agranda el pequeño hasta el lado que limita.
  await dialogo.getByRole("button", { name: N.ajustar, exact: true }).click();
  const ajuste = await page.evaluate((leyenda) => {
    const d = document.querySelector("dialog[open], [role=dialog]");
    const v = d?.querySelector(`svg[aria-label="${leyenda}"]`);
    if (!d || !v) return null;
    // La caja de contenido de lo que lo contiene: su ancho y alto sin el relleno.
    const c = v.parentElement;
    const cs = c ? getComputedStyle(c) : null;
    const px = (x: string | undefined) => Number.parseFloat(x ?? "0") || 0;
    const cw = (c?.clientWidth ?? 0) - px(cs?.paddingLeft) - px(cs?.paddingRight);
    const ch = (c?.clientHeight ?? 0) - px(cs?.paddingTop) - px(cs?.paddingBottom);
    const bv = v.getBoundingClientRect();
    return { w: bv.width, h: bv.height, cw, ch };
  }, pequeno.leyenda);
  expect(ajuste, "P-123: el diagrama, en el diálogo").not.toBeNull();
  if (ajuste)
    expect(
      Math.min(Math.abs(ajuste.w - ajuste.cw), Math.abs(ajuste.h - ajuste.ch)),
      "P-123: llena el lado que limita (±2 px)",
    ).toBeLessThanOrEqual(2);
  // P-124: Escape cierra, el diagrama vuelve y el foco, a quien lo abrió.
  await page.keyboard.press("Escape");
  await expect(dialogo, "P-124: Escape").toHaveCount(0);
  await expect(
    page.locator("article, main").first().locator(`svg[aria-label="${pequeno.leyenda}"]`),
    "P-124: de vuelta en su sitio",
  ).toHaveCount(1);
  expect(
    await abridor().evaluate(
      (e) => e === document.activeElement || e.contains(document.activeElement),
    ),
    "P-124: el foco, en quien lo abrió",
  ).toBe(true);
  // P-122: por teclado (Enter); P-124: con Cerrar.
  await abridor().focus();
  await page.keyboard.press("Enter");
  await expect(dialogo, "P-122: abierto con Enter").toHaveCount(1);
  await dialogo.getByRole("button", { name: N.cerrar, exact: true }).click();
  await expect(dialogo, "P-124: Cerrar").toHaveCount(0);
  // P-124: un clic en el fondo (fuera de la caja del diálogo).
  await abridor().focus();
  await page.keyboard.press(" ");
  await expect(dialogo, "P-122: abierto con Espacio").toHaveCount(1);
  await page.mouse.click(5, 5);
  await expect(dialogo, "P-124: un clic en el fondo").toHaveCount(0);
  // P-125: al imprimir con el diálogo abierto, vuelve y no queda diálogo.
  await abridor().click();
  await expect(dialogo).toHaveCount(1);
  await page.emulateMedia({ media: "print" });
  await page.evaluate(() => {
    window.dispatchEvent(new Event("beforeprint"));
  });
  await expect(
    page.locator("dialog[open], [role=dialog]:visible"),
    "P-125: al imprimir, ningún diálogo",
  ).toHaveCount(0);
  await expect(
    page.locator("article, main").first().locator(`svg[aria-label="${pequeno.leyenda}"]`),
    "P-125: el diagrama, en el artículo",
  ).toHaveCount(1);
});

test("P-126: los enlaces de un diagrama, enfocables y sin subrayado", async ({ page }) => {
  await abrir(page);
  const d = diagramasDe().find(enlazado);
  if (!d) throw new Error("la fijación no tiene un diagrama con enlaces");
  const enlaces = page.locator(
    `svg[aria-label="${d.leyenda}"] a, [aria-label="${d.leyenda}"] svg a`,
  );
  const n = await enlaces.count();
  exigir("P-126", n > 0, `«${d.leyenda}»: ${String(n)} enlaces`);
  if (n > 0) {
    const r = await enlaces.first().evaluate((a) => ({
      tab: (a as unknown as HTMLElement).tabIndex,
      deco: getComputedStyle(a).textDecorationLine,
    }));
    exigir("P-126", r.tab >= 0, "enfocable");
    exigir("P-126", !r.deco.includes("underline"), "sin subrayado");
  }
});
