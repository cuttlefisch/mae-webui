// SPDX-License-Identifier: GPL-3.0-or-later
// Los colores del grafo (P-55, P-68) de la lista de paridad: cada nota, con el color de su papel (la
// actual, aria-current; sus vecinas, las páginas que la enlazan o que ella enlaza en la fijación; las
// demás), tantas aristas con el color de la actual como enlaces tiene en la fijación, cada papel a 3:1
// contra la página, y todo siguiendo a los papeles cambiados a colores de prueba y a otra paleta.
// papeles.ts da la propiedad propia de cada papel (PARIDAD_PAPELES_GRAFO).
//
//   PARIDAD_FIJACION=<fijación> PARIDAD_SITIO_DIR=<su sitio construido> [PARIDAD_PAPELES_GRAFO=<json>] …
import { expect, test, type Page } from "@playwright/test";
import { aSrgb, luminanciaDe } from "./color.ts";
import { leerFijacion, type Fijacion, type Pagina } from "./fijacion.ts";
import { nombres } from "./nombres.ts";
import { papelesDelGrafo, type PapelGrafo } from "./papeles.ts";
import { sitio } from "./sitio.ts";

const DIR_FIJACION = process.env["PARIDAD_FIJACION"];
const N = nombres();
const G = papelesDelGrafo();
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

const ACTUAL = "guides/getting-started.org";
const pagina = (archivo: string): Pagina => {
  const p = fij.paginas.find((x) => x.archivo === archivo);
  if (!p) throw new Error(`la fijación no tiene ${archivo}`);
  return p;
};
/** Las vecinas de una página: las que la enlazan y las que ella enlaza (a ella o a una sección suya). */
function vecinas(p: Pagina): Set<string> {
  const suyos = (x: Pagina) =>
    new Set(fij.nodos.filter((n) => n.archivo === x.archivo).map((n) => n.id));
  const deP = suyos(p);
  return new Set(
    fij.paginas
      .filter(
        (q) =>
          q.id !== p.id &&
          (q.destinos.some((d) => deP.has(d)) || p.destinos.some((d) => suyos(q).has(d))),
      )
      .map((q) => q.titulo),
  );
}

interface Lectura {
  notas: { nombre: string; actual: boolean; color: [number, number, number] | null }[];
  aristas: ([number, number, number] | null)[];
  papeles: Record<PapelGrafo, [number, number, number] | null>;
  fondo: [number, number, number] | null;
}

async function leer(page: Page): Promise<Lectura> {
  const crudo = await page.evaluate(
    ([nombre, props]) => {
      const g = [...document.querySelectorAll('[role="group"]')].find(
        (e) => e.getAttribute("aria-label") === nombre && (e as HTMLElement).checkVisibility(),
      );
      if (!g) throw new Error("no hay un grafo a la vista");
      const cs = getComputedStyle(g);
      // El color de una nota: el relleno de su forma (lo primero dentro que pinta), o el suyo.
      const pinta = (e: Element) => {
        const f = [e, ...e.querySelectorAll("*")].find((x) => {
          const c = getComputedStyle(x).fill;
          return c !== "none" && x.tagName.toLowerCase() !== "text" && x !== e;
        });
        return getComputedStyle(f ?? e).fill;
      };
      return {
        notas: [...g.querySelectorAll("[aria-label]")].map((a) => ({
          nombre: a.getAttribute("aria-label") ?? "",
          actual: a.getAttribute("aria-current") === "page",
          color: pinta(a),
        })),
        aristas: [...g.querySelectorAll("path, line")]
          .filter((e) => !e.closest("[aria-label]:not([role=group])"))
          .map((e) => getComputedStyle(e).stroke),
        papeles: props.map((x) => cs.getPropertyValue(x)),
        fondo: getComputedStyle(document.body).backgroundColor,
      };
    },
    [N.grafo, Object.values(G)] as const,
  );
  const todos = await aSrgb(page, [
    ...crudo.notas.map((n) => n.color),
    ...crudo.aristas,
    ...crudo.papeles,
    crudo.fondo,
  ]);
  const nN = crudo.notas.length;
  const nA = crudo.aristas.length;
  return {
    notas: crudo.notas.map((n, i) => ({ ...n, color: todos[i] ?? null })),
    aristas: todos.slice(nN, nN + nA),
    papeles: Object.fromEntries(
      Object.keys(G).map((k, i) => [k, todos[nN + nA + i] ?? null]),
    ) as Record<PapelGrafo, [number, number, number] | null>,
    fondo: todos[nN + nA + Object.keys(G).length] ?? null,
  };
}

const igual = (a: number[] | null | undefined, b: number[] | null | undefined) =>
  !!a && !!b && a.every((x, i) => Math.abs(x - (b[i] ?? -999)) <= 1);
const contraste = (a: [number, number, number], b: [number, number, number]) => {
  const [x, y] = [luminanciaDe(a), luminanciaDe(b)].sort((p, q) => q - p);
  return ((x ?? 0) + 0.05) / ((y ?? 0) + 0.05);
};

/** Cada nota con su papel, y tantas aristas de la actual como enlaces tiene. */
function comprobarPapeles(l: Lectura, quien: string): void {
  const actual = pagina(ACTUAL);
  const v = vecinas(actual);
  const malas: string[] = [];
  for (const n of l.notas) {
    const papel: PapelGrafo = n.actual ? "actual" : v.has(n.nombre) ? "vecina" : "nota";
    if (!igual(n.color, l.papeles[papel]))
      malas.push(`«${n.nombre}»: ${String(n.color)}, no ${papel} ${String(l.papeles[papel])}`);
  }
  expect(malas, `${quien}: cada nota, con su papel`).toEqual([]);
  expect(
    l.notas.filter((n) => n.actual).map((n) => n.nombre),
    `${quien}: la actual`,
  ).toEqual([actual.titulo]);
  const deLaActual = l.aristas.filter((a) => igual(a, l.papeles.actual)).length;
  expect(
    deLaActual,
    `${quien}: las aristas de la actual, una por enlace (${[...v].join(", ")})`,
  ).toBe(v.size);
  const otras = l.aristas.filter((a) => !igual(a, l.papeles.actual));
  expect(
    otras.every((a) => igual(a, l.papeles.arista)),
    `${quien}: las demás aristas, con su papel`,
  ).toBe(true);
}

async function abrir(page: Page, modo: "light" | "dark"): Promise<void> {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.emulateMedia({ colorScheme: modo });
  await page.goto(`${origen}/${pagina(ACTUAL).id}`);
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(() => !document.querySelector('meta[http-equiv="refresh" i]'));
}

for (const modo of ["light", "dark"] as const) {
  test(`P-55: cada nota y arista con su papel, cada papel a 3:1 contra la página, y siguiendo a los papeles [${modo}]`, async ({
    page,
  }) => {
    await abrir(page, modo);
    const l = await leer(page);
    comprobarPapeles(l, modo);
    // Los papeles que la fila nombra (las notas, la actual y sus enlaces, las vecinas); las demás
    // aristas no están entre ellos.
    for (const papel of ["nota", "actual", "vecina"] as const) {
      const c = l.papeles[papel];
      expect(
        c && l.fondo ? contraste(c, l.fondo) : 0,
        `P-55: ${papel} a 3:1 contra la página [${modo}]`,
      ).toBeGreaterThanOrEqual(3);
    }
    // Con los papeles en colores de prueba, distintos, el grafo los sigue.
    const prueba = Object.values(G)
      .map(
        (prop, i) =>
          `${prop}: rgb(${String(30 + i * 40)}, ${String(200 - i * 35)}, ${String(70 + i * 25)}) !important;`,
      )
      .join(" ");
    await page.addStyleTag({ content: `:root:not(#a), :root:not(#a) *:not(#b) { ${prueba} }` });
    await page.waitForTimeout(150);
    comprobarPapeles(await leer(page), `${modo}, con colores de prueba`);
  });
}

test("P-68: otra paleta cambia los colores del grafo, y el grafo la sigue", async ({ page }) => {
  await abrir(page, "light");
  const antes = await leer(page);
  // Otra paleta, por el menú (P-93): la primera con submenú que no es la del sitio.
  const boton = page
    .getByRole("button", { name: N.paletas, exact: true })
    .filter({ visible: true })
    .first();
  await boton.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Home");
  for (let k = 0; k < 40; k++) {
    await page.keyboard.press("ArrowDown");
    const sub = await page.evaluate(
      () => document.activeElement?.getAttribute("aria-haspopup") === "menu",
    );
    if (sub) break;
  }
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  const despues = await leer(page);
  expect(
    igual(despues.papeles.nota, antes.papeles.nota) &&
      igual(despues.papeles.actual, antes.papeles.actual),
    "P-68: la paleta cambia los papeles",
  ).toBe(false);
  comprobarPapeles(despues, "P-68, con otra paleta");
});

/** Los colores que pinta cada nota (todo lo de dentro con relleno), por su nombre. */
async function pinturas(page: Page): Promise<Map<string, ([number, number, number] | null)[]>> {
  const crudo = await page.evaluate((nombre) => {
    const g = [...document.querySelectorAll('[role="group"]')].find(
      (e) => e.getAttribute("aria-label") === nombre && (e as HTMLElement).checkVisibility(),
    );
    if (!g) throw new Error("no hay un grafo a la vista");
    return [...g.querySelectorAll("[aria-label]")].map((a) => ({
      nombre: a.getAttribute("aria-label") ?? "",
      fills: [...a.querySelectorAll("*")]
        .filter((x) => x.tagName.toLowerCase() !== "text")
        .map((x) => getComputedStyle(x).fill)
        .filter((f) => f !== "none"),
    }));
  }, N.grafo);
  const planos = await aSrgb(
    page,
    crudo.flatMap((n) => n.fills),
  );
  const out = new Map<string, ([number, number, number] | null)[]>();
  let i = 0;
  for (const n of crudo) {
    out.set(n.nombre, planos.slice(i, i + n.fills.length));
    i += n.fills.length;
  }
  return out;
}

for (const modo of ["light", "dark"] as const) {
  test(`P-66, P-55: una nota visitada lleva su banda, se recuerda, y la banda va a 3:1 sobre la nota [${modo}]`, async ({
    page,
    browser,
  }) => {
    await abrir(page, modo);
    const actual = pagina(ACTUAL);
    const v = vecinas(actual);
    // Una nota que no es vecina (B) y una vecina (C): la banda, sobre cada papel.
    const b = fij.paginas.find(
      (p) => p.id !== actual.id && !v.has(p.titulo) && p.archivo === "reference/code.org",
    );
    const c = fij.paginas.find((p) => v.has(p.titulo));
    if (!b || !c) throw new Error("la fijación no da una nota y una vecina");
    const l0 = await leer(page);
    const visitado = l0.papeles.visitada;
    const antes = await pinturas(page);
    expect(
      antes.get(b.titulo)?.some((x) => igual(x, visitado)),
      "P-66: sin visitar, sin banda",
    ).toBe(false);
    for (const p of [b, c]) {
      await page.goto(`${origen}/${p.id}`);
      await page.waitForLoadState("networkidle");
    }
    await abrir(page, modo);
    const despues = await pinturas(page);
    for (const p of [b, c])
      expect(
        despues.get(p.titulo)?.some((x) => igual(x, visitado)),
        `P-66: «${p.titulo}», con su banda`,
      ).toBe(true);
    // P-55: la banda, a 3:1 sobre lo que pisa (el color de la nota, sea cual sea su papel).
    const malas: string[] = [];
    for (const [nombre, fills] of despues) {
      const banda = fills.find((x) => igual(x, visitado));
      const base = fills.find((x) => !igual(x, visitado));
      if (!banda || !base) continue;
      const r = contraste(banda, base);
      if (r < 3) malas.push(`«${nombre}»: ${r.toFixed(2)}:1`);
    }
    expect(malas, `P-55: la banda a 3:1 sobre su nota [${modo}]`).toEqual([]);
    // Se recuerda: al volver a cargar, sigue; en otro navegador (otro contexto), no.
    await page.reload();
    await page.waitForLoadState("networkidle");
    expect(
      (await pinturas(page)).get(b.titulo)?.some((x) => igual(x, visitado)),
      "P-66: tras volver a cargar",
    ).toBe(true);
    const otro = await browser.newContext({
      viewport: { width: 1400, height: 900 },
      colorScheme: modo,
    });
    const p2 = await otro.newPage();
    await p2.goto(`${origen}/${actual.id}`);
    await p2.waitForLoadState("networkidle");
    expect(
      (await pinturas(p2)).get(b.titulo)?.some((x) => igual(x, visitado)),
      "P-66: en otro navegador, sin banda",
    ).toBe(false);
    await otro.close();
  });
}
