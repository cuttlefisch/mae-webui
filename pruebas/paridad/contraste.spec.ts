// SPDX-License-Identifier: GPL-3.0-or-later
// La auditoría de contraste (§4.4; P-35, P-74, P-100, P-101) sobre la fijación: cada escenario prepara
// la página por papeles y nombres (nombres.ts), se asienta y se audita (contraste.ts) en claro y en
// oscuro. Los controles cuyo borde se mide y el elemento cuyo foco se mide se marcan en la página
// (data-paridad-control, data-paridad-anillo) para dárselos a la auditoría como selectores.
//
//   PARIDAD_AXE=<axe.min.js> PARIDAD_FIJACION=<fijación> PARIDAD_SITIO_DIR=<su sitio construido> …
import { landmark } from "./regiones.ts";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { asentar, auditar, hayAxe, type Opciones } from "./contraste.ts";
import { direcciones } from "./direcciones.ts";
import { leerFijacion, type Fijacion } from "./fijacion.ts";
import { nombres } from "./nombres.ts";
import { sitio } from "./sitio.ts";

const DIR_FIJACION = process.env["PARIDAD_FIJACION"];
const N = nombres();
// La fijación se lee al cargar: los escenarios de los bloques especiales salen de ella.
let fij: Fijacion = DIR_FIJACION
  ? leerFijacion(DIR_FIJACION)
  : { paginas: [], nodos: [], carpetas: new Map(), historial: {}, sitio: {} };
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
test.beforeEach(({ browserName }) => {
  test.skip(!DIR_FIJACION, "solo con PARIDAD_FIJACION");
  test.skip(!hayAxe(), "solo con PARIDAD_AXE");
  test.skip(browserName !== "chromium", "la auditoría corre en Chromium, como la del sitio de hoy");
});

const id = (archivo: string) => {
  const p = fij.paginas.find((x) => x.archivo === archivo);
  if (!p) throw new Error(`la fijación no tiene ${archivo}`);
  return p.id;
};
// El contenido de la página: su <article> si lo hay (un <main> puede llevar también los enlaces
// entrantes, como en el motor de MAE), y si no, <main>.
const contenido = (page: Page) =>
  page.locator('article, main:not(:has(article)), [role="main"]:not(:has(article))').first();
/** Marca un elemento para la auditoría: un control (su borde) o el anillo (su foco). */
async function marcar(l: Locator, como: "control" | "anillo"): Promise<void> {
  await l.evaluate((e, c) => {
    e.setAttribute(`data-paridad-${c}`, "");
  }, como);
}
const region = (page: Page, nombre: string) =>
  landmark(page, nombre, ["navigation"])
    .or(
      page
        .getByRole("heading", { name: nombre, exact: true })
        .locator("xpath=ancestor::*[not(self::button)][.//a[@href]][1]"),
    )
    .first();
async function buscar(page: Page, termino: string): Promise<Locator> {
  await page.keyboard.press("Control+k");
  await page.keyboard.type(termino);
  const lista = page.getByRole("listbox", { name: N.resultados, exact: true });
  const primero = lista.getByRole("option").or(lista.getByRole("link")).first();
  await expect(primero, `resultados de «${termino}»`).toBeVisible({ timeout: 10000 });
  return primero;
}

/**
 * Pasa el puntero por `enlace` y espera su vista previa: lo que aparece, a la vista y fuera del
 * contenido de la página, con el texto de la página enlazada (`destino`, su ID).
 */
async function vistaPrevia(page: Page, enlace: Locator, destino: string): Promise<void> {
  const p = fij.paginas.find((x) => x.id === destino);
  const texto = (p?.texto ?? "")
    .split("\n")
    .find((l) => l.trim() !== "" && !/^\s*(:|#\+|\*)/.test(l))
    ?.replace(/\[\[[^\]]*\]\[([^\]]*)\]\]/g, "$1")
    .trim()
    .slice(0, 30);
  if (!texto) throw new Error(`la página ${destino} no tiene texto`);
  await enlace.hover();
  await page.waitForFunction(
    (t) => {
      const c = document.querySelector("main, [role=main], article");
      return [...document.querySelectorAll("p, div")].some(
        (e) =>
          !c?.contains(e) &&
          e.textContent.includes(t) &&
          e.checkVisibility({ checkVisibilityCSS: true }),
      );
    },
    texto,
    { timeout: 10000 },
  );
}

/** Los bloques especiales de una página de la fijación: su nombre, el texto y el destino de su enlace. */
function bloquesEspeciales(archivo: string): { nombre: string; enlace: string; destino: string }[] {
  const p = fij.paginas.find((x) => x.archivo === archivo);
  if (!p) return [];
  const out: { nombre: string; enlace: string; destino: string }[] = [];
  for (const m of p.texto.matchAll(/^#\+begin_(\w+)[^\n]*\n([\s\S]*?)^#\+end_\1/gim)) {
    const nombre = (m[1] ?? "").toLowerCase();
    if (["src", "example", "quote", "verse", "export", "center", "comment"].includes(nombre))
      continue;
    const l = /\[\[id:([^\]]+)\]\[([^\]]+)\]\]/.exec(m[2] ?? "");
    if (l?.[1] && l[2]) out.push({ nombre, enlace: l[2], destino: l[1] });
  }
  return out;
}

interface Escenario {
  nombre: string;
  /** Una página de la fijación (su archivo) o una ruta del sitio. */
  pagina: string;
  ventana?: [number, number];
  /** Prepara la página: abre, pasa el puntero, enfoca, marca controles. */
  preparar?: (page: Page) => Promise<void>;
  opciones?: Opciones;
}

const ESCENARIOS: Escenario[] = [
  {
    nombre: "portada (con el enlace sin resolver y la búsqueda)",
    pagina: "index.org",
    preparar: async (page) => {
      await marcar(page.getByRole("button", { name: N.buscar, exact: true }).first(), "control");
      await marcar(contenido(page).locator("p a[href]").first(), "anillo");
    },
    opciones: { controles: ["[data-paridad-control]"], anillo: "[data-paridad-anillo]" },
  },
  { nombre: "una nota", pagina: "guides/getting-started.org" },
  { nombre: "una nota honda", pagina: "guides/advanced/deep/deeper/deepest-page.org" },
  { nombre: "índice de etiquetas (P-74)", pagina: direcciones().etiquetas },
  { nombre: "diagramas", pagina: "reference/diagrams.org" },
  { nombre: "código", pagina: "reference/code.org" },
  { nombre: "un borrador (insignia de estado)", pagina: "status/draft.org" },
  { nombre: "página larga (pliegues)", pagina: "reference/long-page.org" },
  { nombre: "tabla ancha", pagina: "reference/wide-table.org" },
  { nombre: "novedades", pagina: "whats-new.org" },
  {
    nombre: "búsqueda abierta (P-35)",
    pagina: "index.org",
    preparar: async (page) => {
      await buscar(page, "deepest");
      await page.evaluate(() => {
        document.activeElement?.setAttribute("data-paridad-control", "");
      });
    },
    opciones: {
      superposicion: "la búsqueda, abierta encima",
      controles: ["[data-paridad-control]"],
    },
  },
  {
    nombre: "un resultado bajo el puntero (P-35)",
    pagina: "index.org",
    preparar: async (page) => {
      await (await buscar(page, "deepest")).hover();
    },
    opciones: { superposicion: "la búsqueda, abierta encima" },
  },
  {
    nombre: "un resultado con el foco (P-35)",
    pagina: "index.org",
    preparar: async (page) => {
      await marcar(await buscar(page, "deepest"), "anillo");
    },
    opciones: { superposicion: "la búsqueda, abierta encima", anillo: "[data-paridad-anillo]" },
  },
  {
    nombre: "búsqueda por etiqueta",
    pagina: "index.org",
    preparar: async (page) => {
      await buscar(page, "#guides");
    },
    opciones: { superposicion: "la búsqueda, abierta encima" },
  },
  {
    nombre: "el grafo ampliado",
    pagina: "guides/getting-started.org",
    preparar: async (page) => {
      await page
        .getByRole("button", { name: N.ampliarGrafo, exact: true })
        .filter({ visible: true })
        .click();
    },
    opciones: { superposicion: "el grafo ampliado, encima" },
  },
  {
    nombre: "el grafo ampliado, cerrar con el puntero",
    pagina: "guides/getting-started.org",
    preparar: async (page) => {
      await page
        .getByRole("button", { name: N.ampliarGrafo, exact: true })
        .filter({ visible: true })
        .click();
      await page
        .getByRole("button", { name: N.cerrarGrafo, exact: true })
        .filter({ visible: true })
        .hover();
    },
    opciones: { superposicion: "el grafo ampliado, encima" },
  },
  {
    nombre: "el grafo ampliado, cerrar con el foco",
    pagina: "guides/getting-started.org",
    preparar: async (page) => {
      await page
        .getByRole("button", { name: N.ampliarGrafo, exact: true })
        .filter({ visible: true })
        .click();
      await marcar(
        page.getByRole("button", { name: N.cerrarGrafo, exact: true }).filter({ visible: true }),
        "anillo",
      );
    },
    opciones: { superposicion: "el grafo ampliado, encima", anillo: "[data-paridad-anillo]" },
  },
  {
    nombre: "el explorador con una carpeta abierta",
    pagina: "index.org",
    preparar: async (page) => {
      const cerrada = region(page, N.explorador).locator('[aria-expanded="false"]').first();
      const boton = cerrada.locator("button").first();
      await ((await boton.count()) ? boton : cerrada).click();
      await expect(
        region(page, N.explorador).locator('[aria-expanded="true"]').first(),
      ).toBeAttached();
    },
  },
  {
    nombre: "el menú de paletas abierto",
    pagina: "index.org",
    preparar: async (page) => {
      await page
        .getByRole("button", { name: N.paletas, exact: true })
        .filter({ visible: true })
        .click();
      await expect(page.getByRole("menu").filter({ visible: true }).first()).toBeVisible();
    },
    opciones: { superposicion: "el menú, encima" },
  },
  {
    nombre: "un diagrama en su diálogo",
    pagina: "reference/diagrams.org",
    preparar: async (page) => {
      await page
        .locator("article svg[aria-label], main svg[aria-label]")
        .first()
        .locator("xpath=ancestor-or-self::*[@tabindex or self::button or self::figure][1]")
        .click();
      await expect(page.getByRole("dialog").filter({ visible: true })).toHaveCount(1);
    },
    opciones: { superposicion: "el diálogo, encima" },
  },
  {
    nombre: "una tabla a pantalla completa",
    pagina: "reference/wide-table.org",
    preparar: async (page) => {
      await contenido(page)
        .getByRole("button", { name: N.tablaCompleta, exact: true })
        .first()
        .click();
      await expect(page.getByRole("dialog").filter({ visible: true })).toHaveCount(1);
    },
    opciones: { superposicion: "el diálogo, encima" },
  },
  {
    nombre: "el control de ampliar el grafo, con el puntero",
    pagina: "guides/getting-started.org",
    preparar: async (page) => {
      await page
        .getByRole("button", { name: N.ampliarGrafo, exact: true })
        .filter({ visible: true })
        .hover();
    },
  },
  {
    nombre: "el control de ampliar el grafo, con el foco",
    pagina: "guides/getting-started.org",
    preparar: async (page) => {
      await marcar(
        page.getByRole("button", { name: N.ampliarGrafo, exact: true }).filter({ visible: true }),
        "anillo",
      );
    },
    opciones: { anillo: "[data-paridad-anillo]" },
  },
  {
    nombre: "la vista previa de un enlace",
    pagina: "index.org",
    preparar: async (page) => {
      const destino = fij.paginas.find((p) => p.archivo === "guides/getting-started.org");
      await vistaPrevia(
        page,
        contenido(page).getByRole("link", { name: destino?.titulo ?? "", exact: true }),
        destino?.id ?? "",
      );
    },
  },
  // P-52: la vista previa abierta desde dentro de cada bloque especial de la fijación.
  ...bloquesEspeciales("reference/special-blocks.org").map((b): Escenario => ({
    nombre: `la vista previa desde un bloque «${b.nombre}» (P-52)`,
    pagina: "reference/special-blocks.org",
    preparar: async (page) => {
      await vistaPrevia(
        page,
        contenido(page).getByRole("link", { name: b.enlace, exact: true }),
        b.destino,
      );
    },
  })),
  { nombre: "en el móvil, una nota", pagina: "guides/getting-started.org", ventana: [390, 844] },
];

for (const e of ESCENARIOS) {
  for (const modo of ["light", "dark"] as const) {
    test(`P-100, P-101: ${e.nombre} [${modo}]`, async ({ page }) => {
      const [w, h] = e.ventana ?? [1400, 900];
      await page.setViewportSize({ width: w, height: h });
      await page.emulateMedia({ colorScheme: modo });
      // Lo que falta (una hoja, un guion) no puede dejar a axe una página vacía.
      const faltan: string[] = [];
      page.on("response", (r) => {
        if (r.status() === 404 && new URL(r.url()).origin === new URL(origen).origin)
          faltan.push(new URL(r.url()).pathname);
      });
      const ruta = e.pagina.startsWith("/") ? e.pagina : `/${id(e.pagina)}`;
      await page.goto(origen + ruta);
      await page.waitForLoadState("networkidle");
      await page.waitForFunction(() => !document.querySelector('meta[http-equiv="refresh" i]'));
      await e.preparar?.(page);
      await page.waitForTimeout(350);
      await asentar(page);
      const r = await auditar(page, e.opciones ?? {});
      expect(faltan, `${e.nombre}: nada que falte`).toEqual([]);
      expect(r.fallos, `${e.nombre} [${modo}]`).toEqual([]);
    });
  }
}
