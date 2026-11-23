// SPDX-License-Identifier: GPL-3.0-or-later
// Las páginas largas (§3.15) y los id repetidos (P-135) de la lista de paridad, en el navegador. Un
// apartado plegable es un botón con aria-expanded y aria-controls (el cuerpo que pliega); qué se
// espera plegado sale de la fijación (:VISIBILITY: folded del autor).
//
//   PARIDAD_FIJACION=<fijación> PARIDAD_SITIO_DIR=<su sitio construido> [PARIDAD_CANDIDATO=1] …
import { expect, test, type Locator, type Page } from "@playwright/test";
import { leerFijacion, type Fijacion, type Pagina } from "./fijacion.ts";
import { nombres } from "./nombres.ts";
import { exigir } from "./nuevos.ts";
import { sitio } from "./sitio.ts";

const DIR_FIJACION = process.env["PARIDAD_FIJACION"];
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
async function abrir(page: Page, archivo: string, ancla = ""): Promise<void> {
  await page.goto(`${origen}/${pagina(archivo).id}${ancla}`);
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(() => !document.querySelector('meta[http-equiv="refresh" i]'));
}
const contenido = (page: Page): Locator => page.locator("main, [role=main], article").first();
/** Los botones de pliegue de los apartados: con aria-controls (el de todos no lo lleva). */
const pliegues = (page: Page) =>
  contenido(page).locator(
    "button[aria-expanded][aria-controls], [role=button][aria-expanded][aria-controls]",
  );
const estados = (page: Page) =>
  pliegues(page).evaluateAll((bs) =>
    bs.map((b) => ({
      nombre: (b.getAttribute("aria-label") ?? b.textContent).trim(),
      abierto: b.getAttribute("aria-expanded") === "true",
    })),
  );
/** Los encabezados de primer nivel de un fichero de org, con si el autor los plegó. */
function primerNivel(p: Pagina): { titulo: string; plegado: boolean }[] {
  const out: { titulo: string; plegado: boolean }[] = [];
  const ls = p.texto.split("\n");
  ls.forEach((l, i) => {
    const m = /^\*\s+(.*?)\s*$/.exec(l);
    if (!m?.[1]) return;
    const cajon = ls.slice(i + 1, i + 6).join("\n");
    out.push({
      titulo: m[1],
      plegado: /^:PROPERTIES:[\s\S]*?:VISIBILITY:\s*folded[\s\S]*?:END:/m.test(cajon),
    });
  });
  return out;
}

test("P-127: un botón por apartado, nombrado por su encabezado, con aria-expanded y aria-controls que pliegan de verdad", async ({
  page,
}) => {
  await abrir(page, "index.org");
  const titulos = primerNivel(pagina("index.org")).map((x) => x.titulo);
  const e = await estados(page);
  for (const t of titulos)
    expect(
      e.map((x) => x.nombre),
      `P-127: el botón de «${t}»`,
    ).toContain(t);
  const b = pliegues(page).first();
  const cuerpo = page.locator(`[id="${String(await b.getAttribute("aria-controls"))}"]`);
  // Si su contenido se pinta: con hidden=until-found el cuerpo sigue teniendo caja
  // (content-visibility: hidden), y lo que no se pinta es lo de dentro.
  const visible = () =>
    cuerpo.evaluate((c) =>
      (c.firstElementChild ?? c).checkVisibility({ checkVisibilityCSS: true }),
    );
  const antes = await b.getAttribute("aria-expanded");
  const vAntes = await visible();
  await b.click();
  expect(await b.getAttribute("aria-expanded"), "P-127: aria-expanded cambia").not.toBe(antes);
  await expect.poll(visible, { message: "P-127: y el cuerpo con él" }).toBe(!vAntes);
});

test("P-128, P-131: al cargar, los apartados plegados por el autor siguen plegados (hidden=until-found); una página larga, con el primer nivel plegado", async ({
  page,
}) => {
  for (const archivo of ["index.org", "reference/long-page.org"]) {
    const p = pagina(archivo);
    await abrir(page, archivo);
    const e = await estados(page);
    for (const s of primerNivel(p)) {
      const b = e.find((x) => x.nombre === s.titulo);
      if (!b) continue;
      if (s.plegado) expect(b.abierto, `P-128: «${s.titulo}», plegado por el autor`).toBe(false);
    }
    // P-131: un cuerpo plegado lleva hidden=until-found.
    const ocultos = await pliegues(page).evaluateAll((bs) =>
      bs
        .filter((b) => b.getAttribute("aria-expanded") === "false")
        .map(
          (b) =>
            document
              .getElementById(b.getAttribute("aria-controls") ?? "")
              ?.getAttribute("hidden") ?? "falta",
        ),
    );
    for (const h of ocultos) expect(h, `P-131: ${archivo}, un cuerpo plegado`).toBe("until-found");
  }
  // Esquema primero: la página larga de la fijación (≥ 4 apartados y ≥ 3000 caracteres).
  await abrir(page, "reference/long-page.org");
  const e = await estados(page);
  const primeros = primerNivel(pagina("reference/long-page.org")).filter((s) =>
    e.some((x) => x.nombre === s.titulo),
  );
  const abiertos = primeros.filter((s) => e.find((x) => x.nombre === s.titulo)?.abierto);
  exigir(
    "P-128",
    abiertos.length === 0,
    `esquema primero: abiertos ${abiertos.map((s) => s.titulo).join(", ")}`,
  );
});

test("P-129: un control para todos, nombrado por lo que hará, con aria-expanded, que se recuerda en la página siguiente", async ({
  page,
}) => {
  await abrir(page, "index.org");
  const c = contenido(page);
  const todos = c
    .getByRole("button", { name: N.contraerTodo, exact: true })
    .or(c.getByRole("button", { name: N.expandirTodo, exact: true }));
  await expect(todos, "P-129: un solo control").toHaveCount(1);
  // Todo abierto en la portada: el control pliega.
  await expect(c.getByRole("button", { name: N.contraerTodo, exact: true })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await c.getByRole("button", { name: N.contraerTodo, exact: true }).click();
  expect(
    (await estados(page)).every((x) => !x.abierto),
    "P-129: todo plegado",
  ).toBe(true);
  await expect(
    c.getByRole("button", { name: N.expandirTodo, exact: true }),
    "P-129: ahora, desplegar",
  ).toHaveAttribute("aria-expanded", "false");
  // La página siguiente se abre como se dejó.
  await abrir(page, "reference/long-page.org");
  expect(
    (await estados(page)).every((x) => !x.abierto),
    "P-129: la página siguiente, plegada",
  ).toBe(true);
  await contenido(page).getByRole("button", { name: N.expandirTodo, exact: true }).click();
  expect(
    (await estados(page)).every((x) => x.abierto),
    "P-129: todo abierto",
  ).toBe(true);
  await abrir(page, "index.org");
  expect(
    (await estados(page)).every((x) => x.abierto),
    "P-129: la siguiente, abierta",
  ).toBe(true);
});

test("P-130: un fragmento dentro de un apartado plegado lo abre y lo deja a la vista, al cargar y con hashchange", async ({
  page,
}) => {
  const largo = pagina("reference/long-page.org");
  const sec = fij.nodos.find((n) => n.archivo === largo.archivo && n.seccion);
  if (!sec) throw new Error("la página larga no tiene una sección con ID");
  const aLaVista = () =>
    page.evaluate(() => {
      const e = document.getElementById(decodeURIComponent(location.hash.slice(1)));
      if (!e) return false;
      const h = e.matches("h1,h2,h3,h4,h5,h6") ? e : (e.querySelector("h1,h2,h3,h4,h5,h6") ?? e);
      const r = h.getBoundingClientRect();
      return (
        h.checkVisibility({ checkVisibilityCSS: true }) &&
        r.height > 0 &&
        r.bottom > 0 &&
        r.top < innerHeight
      );
    });
  // Al cargar, por su /<id> (que lleva al ancla).
  await page.goto(`${origen}/${sec.id}`);
  await page.waitForLoadState("networkidle");
  await expect.poll(aLaVista, { message: "P-130: al cargar" }).toBe(true);
  // Con hashchange, en la misma página: todo plegado y luego el ancla.
  const ancla = new URL(page.url()).hash;
  await contenido(page)
    .getByRole("button", { name: N.expandirTodo, exact: true })
    .or(contenido(page).getByRole("button", { name: N.contraerTodo, exact: true }))
    .click();
  if ((await estados(page)).some((x) => x.abierto))
    await contenido(page).getByRole("button", { name: N.contraerTodo, exact: true }).click();
  await page.evaluate(() => {
    location.hash = "";
    window.scrollTo({ top: 0, behavior: "instant" });
  });
  await page.evaluate((a) => {
    location.hash = a;
  }, ancla);
  await expect.poll(aLaVista, { message: "P-130: con hashchange" }).toBe(true);
});

test("P-132: al imprimir y sin JavaScript, todo a la vista y sin botones de pliegue", async ({
  page,
  browser,
}) => {
  /** Lo que no se pinta: un párrafo del artículo, o el cuerpo de un pliegue (o lo de dentro). */
  const medir = (p: Page) =>
    p.evaluate(() => {
      const se = (e: Element) =>
        (e.firstElementChild ?? e).checkVisibility({ checkVisibilityCSS: true });
      const cuerpos = [
        ...document.querySelectorAll("article [aria-controls], main [aria-controls]"),
      ]
        .map((b) => document.getElementById(b.getAttribute("aria-controls") ?? ""))
        .filter((c): c is HTMLElement => c !== null);
      const plegables = [
        ...document.querySelectorAll("article .org-pliegue, article [hidden], main [hidden]"),
      ];
      return {
        ocultos: [
          ...new Set([...cuerpos, ...plegables, ...document.querySelectorAll("article p, main p")]),
        ]
          .filter((e) => !e.closest("dialog, template"))
          .filter((e) => !se(e)).length,
        botones: [
          ...document.querySelectorAll("article button[aria-controls], main button[aria-controls]"),
        ].filter((b) => b.checkVisibility({ checkVisibilityCSS: true })).length,
      };
    });
  await abrir(page, "reference/long-page.org");
  await page.emulateMedia({ media: "print" });
  expect(await medir(page), "P-132: al imprimir").toEqual({ ocultos: 0, botones: 0 });
  const ctx = await browser.newContext({ javaScriptEnabled: false });
  const p2 = await ctx.newPage();
  await p2.goto(`${origen}/reference/long-page`);
  expect(await medir(p2), "P-132: sin JavaScript").toEqual({ ocultos: 0, botones: 0 });
  await ctx.close();
});

test("P-133: una tabla ancha se desplaza en su caja, nunca la página; celdas de texto de 14ch o más", async ({
  page,
}) => {
  for (const ancho of [390, 1200]) {
    await page.setViewportSize({ width: ancho, height: 900 });
    await abrir(page, "reference/wide-table.org");
    const r = await page.evaluate(() => {
      const t = document.querySelector("article table, main table");
      if (!t) return null;
      let caja: Element | null = t.parentElement;
      while (caja && !/auto|scroll/.test(getComputedStyle(caja).overflowX))
        caja = caja.parentElement;
      const ch = (() => {
        const s = document.createElement("span");
        s.textContent = "0";
        s.style.setProperty("position", "absolute");
        t.appendChild(s);
        const w = s.getBoundingClientRect().width;
        s.remove();
        return w;
      })();
      const estrechas = [...t.querySelectorAll("td")]
        .filter((td) => {
          const txt = td.textContent.trim();
          return txt.length > 24 || /\s/.test(txt);
        })
        .filter((td) => td.getBoundingClientRect().width < 14 * ch - 1)
        .map((td) => td.textContent.trim().slice(0, 20));
      return {
        cabe: t.getBoundingClientRect().width <= (caja?.clientWidth ?? 0) + 1,
        cajaDesplaza: caja ? caja.scrollWidth > caja.clientWidth : false,
        pagina: document.documentElement.scrollWidth <= innerWidth,
        estrechas,
      };
    });
    expect(r, "una tabla en la página").not.toBeNull();
    expect(r?.pagina, `P-133: a ${String(ancho)} px, la página no se desplaza`).toBe(true);
    if (r && !r.cabe)
      expect(r.cajaDesplaza, `P-133: a ${String(ancho)} px, la caja se desplaza`).toBe(true);
    expect(r?.estrechas, `P-133: a ${String(ancho)} px, celdas de texto de 14ch o más`).toEqual([]);
  }
});

test("P-134, P-135: la tabla a pantalla completa en un diálogo; Escape la devuelve con el foco en su control; sin id repetidos", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await abrir(page, "reference/wide-table.org");
  const repetidos = () =>
    page.evaluate(() => {
      const ids = [...document.querySelectorAll("[id]")].map((e) => e.id);
      return ids.filter((x, i) => ids.indexOf(x) !== i);
    });
  expect(await repetidos(), "P-135: al cargar").toEqual([]);
  const control = contenido(page)
    .getByRole("button", { name: N.tablaCompleta, exact: true })
    .first();
  await control.click();
  const dialogo = page.getByRole("dialog").filter({ visible: true });
  await expect(dialogo, "P-134: un diálogo").toHaveCount(1);
  await expect(dialogo.locator("table"), "P-134: con la tabla").toHaveCount(1);
  expect(await repetidos(), "P-135: con el diálogo abierto").toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialogo, "P-134: Escape lo cierra").toHaveCount(0);
  await expect(
    contenido(page).locator("table"),
    "P-134: la tabla, de vuelta en el artículo",
  ).toHaveCount(1);
  expect(
    await control.evaluate((b) => b === document.activeElement),
    "P-134: el foco, en su control",
  ).toBe(true);
});

test("P-135: ninguna página tiene un id repetido", async ({ page }) => {
  const malas: string[] = [];
  for (const p of fij.paginas) {
    await page.goto(`${origen}/${p.id}`);
    await page.waitForLoadState("networkidle");
    const r = await page.evaluate(() => {
      const ids = [...document.querySelectorAll("[id]")].map((e) => e.id);
      return [...new Set(ids.filter((x, i) => ids.indexOf(x) !== i))];
    });
    if (r.length) malas.push(`${p.archivo}: ${r.join(", ")}`);
  }
  expect(malas, "P-135").toEqual([]);
});
