// SPDX-License-Identifier: GPL-3.0-or-later
// La vista de una KB de solo lectura (vista-solo-lectura.ts) en el navegador, con el ejemplo de MAE
// (query_get_attachments.json, la copia de trabajo):
// - el índice: sus páginas por título, cada una con su enlace, leídas sin «view» (la copia de
//   trabajo, lo que la pasarela deja pasar solo en una KB de solo lectura);
// - una página: el cuerpo que llega al marco es el del demonio, byte a byte, con su título y su
//   «Actualizado» (modified_at; en la réplica, la fecha del commit);
// - una página que no está se dice; un cuerpo cortado no se enseña.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { READ_ONLY_TEXT } from "../../src/editor/textos-solo-lectura";
import { lecturaDeTrabajo } from "../../src/servicio/bff/pasarela";
import type { PruebasSoloLectura } from "./pagina-solo-lectura";

type Obj = Record<string, unknown>;
const T = READ_ONLY_TEXT.es;
const KB = "kb-publicacion";
const GET = JSON.parse(
  readFileSync(
    join(import.meta.dirname, "..", "datos", "trabajo", "query_get_attachments.json"),
    "utf8",
  ),
) as Obj;
const NODO = GET["node_id"] as string;
const sobre = (result: Obj): Obj => ({ jsonrpc: "2.0", result });
const negativa = (kind: string): Obj => ({
  jsonrpc: "2.0",
  error: { code: -32603, message: kind, data: { kind } },
});
const fila = (id: string, title: string): Obj => ({
  id,
  version: "v",
  title,
  tags: [],
  properties: {},
});

type Pedido = { method: string; params: Obj };
/** El demonio de mentira por /_/kb/query: a cada pedido, lo que diga `contestar`. */
async function demonio(page: Page, contestar: (p: Pedido) => Obj): Promise<Obj[]> {
  const pedidos: Obj[] = [];
  await page.route("**/_/kb/query", async (r) => {
    const c = r.request().postDataJSON() as Pedido & { id: number };
    pedidos.push(c);
    await r.fulfill({ status: 200, json: { ...contestar(c), id: c.id } });
  });
  return pedidos;
}
const LISTA = sobre({
  nodes: [fila("n2", "Zeta"), fila(NODO, "One"), fila("n3", "alfa")],
  next_after: null,
});

async function abrir(page: Page, nodo?: string): Promise<void> {
  await page.goto("/pruebas/navegador/pagina-solo-lectura.html");
  await expect(page.locator("body[data-preparada='1']")).toHaveCount(1);
  await page.evaluate(
    ([kb, n]) => {
      const p = (globalThis as unknown as { pruebasSoloLectura: PruebasSoloLectura })
        .pruebasSoloLectura;
      if (n === null) p.indice(kb);
      else p.pagina(kb, n);
    },
    [KB, nodo ?? null] as const,
  );
  await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
}
const compuestos = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    (
      globalThis as unknown as { pruebasSoloLectura: PruebasSoloLectura }
    ).pruebasSoloLectura.compuestos.map((c) => c.texto),
  );

test("el índice: las páginas por título, con su enlace, de la copia de trabajo", async ({
  page,
}) => {
  const pedidos = await demonio(page, () => LISTA);
  await abrir(page);
  await expect(page.locator("#solo-lectura-indice h1")).toHaveText(T.index.heading);
  const enlaces = page.locator(".publicada-lista li a");
  await expect(enlaces).toHaveText(["alfa", "One", "Zeta"]);
  await expect(enlaces.nth(1)).toHaveAttribute("href", `/editor/k/${NODO}`);
  await expect(page.locator("#solo-lectura-aviso")).toHaveText("");
  expect(pedidos.map((p) => lecturaDeTrabajo(p))).toEqual([KB]);
});

test("una página: el cuerpo del demonio, byte a byte, con su título y su «Actualizado»", async ({
  page,
}) => {
  const cuerpo = `* Política «de acceso» <b>no</b> & "comillas"\t\r\n${"línea ñ €\n".repeat(30_000)}`;
  const pedidos = await demonio(page, (p) =>
    p.method === "kb/query.list" ? LISTA : sobre({ ...GET, body: cuerpo }),
  );
  await abrir(page, NODO);
  expect(await compuestos(page)).toEqual([cuerpo]);
  await expect(page.frameLocator("#vista-previa iframe").locator("#cuerpo")).toContainText(
    "Política «de acceso» <b>no</b>",
  );
  const banda = page.locator(".banda-solo-lectura");
  await expect(banda.locator("h1")).toHaveText("One");
  await expect(banda.locator(".actualizado")).toContainText(T.page.updated);
  await expect(banda.locator("time")).toHaveAttribute("datetime", "2020-09-13T12:26:40Z");
  const gets = pedidos.filter((p) => p["method"] === "kb/query.get");
  expect(gets.map((p) => p["params"])).toEqual([{ kb_id: KB, node_id: NODO }]);
  expect(pedidos.map((p) => lecturaDeTrabajo(p))).not.toContain(null);
});

test("una página que no está se dice; una cortada no se enseña", async ({ page }) => {
  let respuesta: Obj = negativa("node_not_in_kb");
  await demonio(page, (p) => (p.method === "kb/query.list" ? LISTA : respuesta));
  await abrir(page, "no-esta");
  await expect(page.locator("#solo-lectura-no-esta h1")).toHaveText(T.page.notFoundHeading);
  await expect(page.locator("#solo-lectura-no-esta p")).toHaveText(T.page.notFoundText);

  respuesta = sobre({ ...GET, body_truncated: true });
  await abrir(page, NODO);
  await expect(page.locator("#solo-lectura-grande")).toHaveText(T.page.tooLarge);
  expect(await compuestos(page)).toEqual([]);
  await expect(page.locator("#vista-previa")).toHaveCount(0);
});

test("bajo el título, las propiedades que pide la portada; repo: e id:, enlaces", async ({
  page,
}) => {
  const evidencia = "[[repo:proyecto/config:ensayos/run.sh@1456e69:7][La ejecución]]";
  let portada: Obj = {
    META_PROPERTIES: "ENSAYO_EVIDENCIA VIGENCIA RELACIONADA",
    REPO_BASE: "https://forja.example/grupo/",
  };
  await demonio(page, (p) =>
    p.method === "kb/query.list"
      ? sobre({
          nodes: [{ ...fila("index", "Inicio"), properties: portada }, fila(NODO, "One")],
          next_after: null,
        })
      : sobre({
          ...GET,
          properties: {
            ID: NODO,
            VIGENCIA: "en-vigor",
            ENSAYO_EVIDENCIA: evidencia,
            RELACIONADA: "[[id:index][La portada]]",
            OTRA: "no se pide",
          },
        }),
  );
  await abrir(page, NODO);
  const linea = page.locator(".banda-solo-lectura .meta-propiedades");
  await expect(linea.locator(".meta-propiedad")).toHaveCount(3);
  await expect(linea.locator(".meta-propiedad")).toHaveText([
    "Ensayo evidencia: La ejecución",
    "Vigencia: en-vigor",
    "Relacionada: La portada",
  ]);
  const repo = linea.locator('[data-clave="ENSAYO_EVIDENCIA"] a');
  await expect(repo).toHaveText("La ejecución");
  await expect(repo).toHaveAttribute(
    "href",
    "https://forja.example/grupo/proyecto/config/-/blob/1456e69/ensayos/run.sh#L7",
  );
  await expect(repo).toHaveAttribute("target", "_blank");
  await expect(repo).toHaveAttribute("rel", "noopener noreferrer");
  await expect(linea.locator('[data-clave="VIGENCIA"] bdi')).toHaveText("en-vigor");
  const id = linea.locator('[data-clave="RELACIONADA"] a');
  await expect(id).toHaveAttribute("href", "/editor/k/index");
  await expect(id).not.toHaveAttribute("target", /./);

  // Sin la base de la forja en la portada: el repo:, texto.
  portada = { META_PROPERTIES: "ENSAYO_EVIDENCIA" };
  await abrir(page, NODO);
  const sola = page.locator('.meta-propiedades [data-clave="ENSAYO_EVIDENCIA"]');
  await expect(sola.locator("bdi")).toHaveText("La ejecución");
  await expect(sola.locator("a")).toHaveCount(0);
});

// En el marco de la app: la columna de lectura es la que se desplaza, con su margen. Sin ello (16/12) el
// texto iba pegado a la columna de las páginas y una página larga se llevaba la cabecera, el menú y los
// avisos de encima (el de la sesión terminada).
for (const [nombre, ancho] of [
  ["escritorio", 1280],
  ["teléfono", 390],
] as const) {
  test(`una página larga en el marco de la app (${nombre}): con margen a los lados, y al bajar hasta el final siguen a la vista la cabecera y lo que se pone encima de la página`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: ancho, height: 720 });
    const cuerpo = "Una línea del procedimiento.\n".repeat(400);
    await demonio(page, (p) =>
      p.method === "kb/query.list" ? LISTA : sobre({ ...GET, body: cuerpo }),
    );
    await page.goto("/pruebas/navegador/pagina-solo-lectura.html");
    await expect(page.locator("body[data-preparada='1']")).toHaveCount(1);
    await page.evaluate(
      ([kb, n]) => {
        const p = (globalThis as unknown as { pruebasSoloLectura: PruebasSoloLectura })
          .pruebasSoloLectura;
        p.enElMarco();
        p.pagina(kb, n);
      },
      [KB, NODO] as const,
    );
    await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
    // Un aviso encima de la página, como los de app.ts (elVista.prepend).
    await page.evaluate(() => {
      const aviso = document.createElement("section");
      aviso.id = "aviso-de-prueba";
      aviso.className = "preparar-cuenta";
      aviso.textContent = "Un aviso";
      document.getElementById("vista")?.prepend(aviso);
    });
    const vista = await page.locator("#vista").boundingBox();
    const titulo = await page.locator("#solo-lectura h1").boundingBox();
    const marco = await page.locator("#vista-previa iframe").boundingBox();
    if (!vista || !titulo || !marco) throw new Error("no se ve");
    // Es larga de verdad (si no, lo de abajo no diría nada).
    expect(marco.height).toBeGreaterThan(3000);
    const margen = ancho > 760 ? 24 : 10;
    for (const c of [titulo, marco]) {
      expect(c.x - vista.x).toBeGreaterThanOrEqual(margen);
      expect(vista.x + vista.width - (c.x + c.width)).toBeGreaterThanOrEqual(margen);
    }
    // Hasta el final, con la rueda, como quien lee.
    await page.mouse.move(vista.x + vista.width / 2, 500);
    await expect
      .poll(async () => {
        await page.mouse.wheel(0, 3000);
        const m = await page.locator("#vista-previa iframe").boundingBox();
        return m === null ? Infinity : m.y + m.height;
      })
      .toBeLessThanOrEqual(720);
    await expect(page.locator("#aviso-de-prueba")).toBeInViewport({ ratio: 1 });
    await expect(page.locator("#zona-sesion")).toBeInViewport();
    // Impresa, entera y sola: no solo lo que cabe en la pantalla, y sin la cabecera ni las columnas.
    await page.emulateMedia({ media: "print" });
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(3000);
    await expect(page.locator("#zona-sesion")).toBeHidden();
    await expect(page.locator("#paginas")).toBeHidden();
  });
}
