// SPDX-License-Identifier: GPL-3.0-or-later
// Los colores de los diagramas (P-113, P-114) de la lista de paridad: cada parte del dibujo, con el
// color de su papel (papeles.ts: la propiedad propia con la que el motor lo pinta), en claro y en
// oscuro, en los dos navegadores. Qué parte es cuál sale de la estructura que deja Graphviz
// (g.graph, g.cluster, g.node, g.edge), nunca de las clases de un motor. Y para P-113 se cambian los
// papeles a colores de prueba: el dibujo tiene que seguirlos (no basta con que coincidan).
//
//   PARIDAD_FIJACION=<fijación> PARIDAD_SITIO_DIR=<su sitio construido> [PARIDAD_PAPELES=<json>] …
import { expect, test, type Page } from "@playwright/test";
import { aSrgb } from "./color.ts";
import { leerFijacion, type Fijacion } from "./fijacion.ts";
import { papeles, type Papel } from "./papeles.ts";
import { sitio } from "./sitio.ts";

const DIR_FIJACION = process.env["PARIDAD_FIJACION"];
const P = papeles();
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

/** Los diagramas de la fijación que importan aquí: el de colores por omisión y el mapa de papeles. */
function diagramas(): { omision: string; mapa: string } {
  const p = fij.paginas.find((x) => x.archivo === "reference/diagrams.org");
  if (!p) throw new Error("la fijación no tiene reference/diagrams.org");
  const bloques = [
    ...p.texto.matchAll(/^#\+CAPTION:\s*(.*?)\s*\n#\+begin_src dot\n([\s\S]*?)\n#\+end_src/gim),
  ].map((m) => ({
    leyenda: m[1] ?? "",
    dot: m[2] ?? "",
  }));
  const omision = bloques.find(
    (b) => !/color|fill/i.test(b.dot) && /->/.test(b.dot) && !/URL=/.test(b.dot),
  );
  const mapa = bloques.find((b) => /subgraph\s+cluster/.test(b.dot));
  if (!omision || !mapa)
    throw new Error("la fijación no tiene el diagrama por omisión o el mapa de papeles");
  return { omision: omision.leyenda, mapa: mapa.leyenda };
}

interface Parte {
  grupo: "graph" | "cluster" | "node" | "edge";
  indice: number;
  que: string;
  prop: "fill" | "stroke";
  valor: string;
}

/** Las partes de un diagrama con sus colores calculados, por la estructura de Graphviz. */
function partes(page: Page, leyenda: string): Promise<Parte[]> {
  return page.evaluate((l) => {
    const v = document.querySelector(`svg[aria-label="${l}"]`);
    if (!v) throw new Error(`no está el diagrama «${l}»`);
    const out: Parte[] = [];
    const de = (
      e: Element,
      grupo: Parte["grupo"],
      indice: number,
      que: string,
      props: Parte["prop"][],
    ) => {
      const cs = getComputedStyle(e);
      for (const prop of props)
        out.push({ grupo, indice, que, prop, valor: prop === "fill" ? cs.fill : cs.stroke });
    };
    const g = v.querySelector("g.graph");
    const fondo = g?.querySelector(":scope > polygon");
    if (fondo) de(fondo, "graph", 0, "fondo", ["fill"]);
    v.querySelectorAll("g.cluster").forEach((c, i) => {
      for (const f of c.querySelectorAll(":scope > path, :scope > polygon"))
        de(f, "cluster", i, "zona", ["fill", "stroke"]);
    });
    v.querySelectorAll("g.node").forEach((n, i) => {
      for (const f of n.querySelectorAll(":scope > path, :scope > polygon, :scope > ellipse"))
        de(
          f,
          "node",
          i,
          "forma",
          f.getAttribute("fill") === "none" || getComputedStyle(f).fill === "none"
            ? ["stroke"]
            : ["fill", "stroke"],
        );
      for (const t of n.querySelectorAll("text")) de(t, "node", i, "texto", ["fill"]);
    });
    v.querySelectorAll("g.edge").forEach((e, i) => {
      for (const f of e.querySelectorAll(":scope > path, :scope > polyline"))
        de(f, "edge", i, "trazo", ["stroke"]);
      for (const f of e.querySelectorAll(":scope > polygon"))
        de(f, "edge", i, "punta", ["fill", "stroke"]);
      for (const t of e.querySelectorAll("text")) de(t, "edge", i, "texto", ["fill"]);
    });
    return out;
  }, leyenda);
}

/** El papel que la lista espera para cada parte. */
function esperado(diagrama: "omision" | "mapa", p: Parte): Papel {
  if (p.grupo === "graph") return "fondo";
  if (diagrama === "omision") {
    if (p.grupo === "node") return p.que === "texto" ? "tinta" : "borde";
    return "tinta"; // las aristas, y sus puntas
  }
  if (p.grupo === "cluster") return p.prop === "fill" ? "zonaAzul" : "contorno";
  if (p.grupo === "node") return p.que === "texto" ? "tinta" : p.prop === "fill" ? "nodo" : "borde";
  // Las aristas del mapa, en el orden del DOT: a -> b (línea), b -> c (resalte), c -> a (bloqueo).
  return (["linea", "resalte", "bloqueo"] as const)[p.indice] ?? "linea";
}

async function valoresDePapeles(
  page: Page,
  leyenda: string,
): Promise<Record<string, [number, number, number] | null>> {
  const crudos = await page.evaluate(
    ([l, props]) => {
      const v = document.querySelector(`svg[aria-label="${l}"]`) ?? document.documentElement;
      const cs = getComputedStyle(v);
      return props.map((x) => cs.getPropertyValue(x));
    },
    [leyenda, Object.values(P)] as const,
  );
  const srgb = await aSrgb(page, crudos);
  return Object.fromEntries(Object.keys(P).map((k, i) => [k, srgb[i] ?? null]));
}

const igual = (a: number[] | null | undefined, b: number[] | null | undefined) =>
  !!a && !!b && a.every((x, i) => Math.abs(x - (b[i] ?? -999)) <= 1);

async function comprobar(
  page: Page,
  cual: "omision" | "mapa",
  leyenda: string,
  quien: string,
): Promise<void> {
  const ps = await partes(page, leyenda);
  expect(ps.length, `${quien}: partes del diagrama`).toBeGreaterThan(3);
  const valores = await valoresDePapeles(page, leyenda);
  const colores = await aSrgb(
    page,
    ps.map((p) => p.valor),
  );
  const malos: string[] = [];
  ps.forEach((p, i) => {
    const rol = esperado(cual, p);
    if (!igual(colores[i], valores[rol]))
      malos.push(
        `${p.grupo}${String(p.indice)} ${p.que}.${p.prop}: ${String(colores[i])}, no ${rol} ${String(valores[rol])}`,
      );
  });
  expect(malos, quien).toEqual([]);
}

for (const modo of ["light", "dark"] as const) {
  test(`P-113, P-114: cada parte, con el color de su papel [${modo}]`, async ({ page }) => {
    const { omision, mapa } = diagramas();
    await page.emulateMedia({ colorScheme: modo });
    const id = fij.paginas.find((x) => x.archivo === "reference/diagrams.org")?.id ?? "";
    await page.goto(`${origen}/${id}`);
    await page.waitForLoadState("networkidle");
    await page.waitForFunction(() => !document.querySelector('meta[http-equiv="refresh" i]'));
    await comprobar(page, "omision", omision, `P-113: «${omision}»`);
    await comprobar(page, "mapa", mapa, `P-114: «${mapa}»`);
    // P-113: con los papeles en colores de prueba, distintos entre sí, el dibujo los sigue.
    const prueba = Object.values(P)
      .map(
        (prop, i) =>
          `${prop}: rgb(${String(20 + i * 23)}, ${String(230 - i * 19)}, ${String(90 + i * 13)}) !important;`,
      )
      .join(" ");
    await page.addStyleTag({ content: `:root:not(#a), :root:not(#a) *:not(#b) { ${prueba} }` });
    await page.waitForTimeout(100);
    const valores = await valoresDePapeles(page, omision);
    expect(
      Object.values(valores).every((v, i, a) => v && a.findIndex((w) => igual(w, v)) === i),
      "los colores de prueba, distintos",
    ).toBe(true);
    await comprobar(page, "omision", omision, `P-113, con colores de prueba: «${omision}»`);
    await comprobar(page, "mapa", mapa, `P-114, con colores de prueba: «${mapa}»`);
  });
}
