// SPDX-License-Identifier: GPL-3.0-or-later
// La vista publicada (vista-publicada.ts) en el navegador, con los ejemplos de MAE (query_published):
// - el cuerpo que llega al marco es el de la revisión en vigor, byte a byte (no el de trabajo,
//   que la página nunca pide);
// - código, título, revisión, estado y «en vigor desde», a la vista sin desplazar en
//   un teléfono;
// - sin revisión en vigor se dice, sin «en vigor» de nada; una revisión anterior,
//   solo por su id, con su estado y el camino a la en vigor;
// - un cuerpo cortado no se enseña; una revisión que no se puede leer, se dice.
import { expect, test, type Page } from "@playwright/test";
import { ficherosRevision } from "../comun/datos-revisiones";
import { PUBLISHED_TEXT } from "../../src/editor/textos-publicada";
import type { PruebasPublicada } from "./pagina-publicada";
import { rutaDe } from "../../src/editor/rutas";
import type { Destino } from "../../src/mae-org/componer";

type Obj = Record<string, unknown>;
const T = PUBLISHED_TEXT.es;
const KB = "0b8c5d0e-3f4a-4c61-9d2e-5a7b8c9d0e1f";
const NODO = "1d0c4a2e-6b7f-4e18-9a3c-2f5d6e7a8b91";
const F = ficherosRevision().get("query_published.json") as Obj;
const ejemplo = (nombre: string): Obj => {
  for (const k of ["examples", "refusals"])
    for (const e of (F[k] ?? []) as Obj[])
      if (e["name"] === nombre || e["case"] === nombre) return e["response"] as Obj;
  throw new Error(`falta ${nombre}`);
};
const GET = ejemplo("get, published");
const LISTA = ejemplo("list, published, first page");
const SIN = ejemplo("a node with no published revision");
const con = (r: Obj, cambios: Obj): Obj => ({
  ...r,
  result: { ...(r["result"] as Obj), ...cambios },
});
const revisionDe = (cambios: Obj): Obj => ({
  ...((GET["result"] as Obj)["revision"] as Obj),
  ...cambios,
});
const negativa = (kind: string): Obj => ({
  jsonrpc: "2.0",
  id: 1,
  error: { code: -32603, message: kind, data: { kind } },
});

type Pedido = { method: string; params: Obj };
/** El demonio de mentira por /_/kb/query: a cada pedido, lo que diga `contestar`. */
async function demonio(page: Page, contestar: (p: Pedido) => Obj): Promise<Pedido[]> {
  const pedidos: Pedido[] = [];
  await page.route("**/_/kb/query", async (r) => {
    const c = r.request().postDataJSON() as Pedido & { id: number };
    pedidos.push({ method: c.method, params: c.params });
    await r.fulfill({ status: 200, json: { ...contestar(c), id: c.id } });
  });
  return pedidos;
}
/** Contesta la lista del ejemplo (una página) y, a kb/query.get, `get`. */
const conLista =
  (get: (p: Pedido) => Obj) =>
  (p: Pedido): Obj =>
    p.method === "kb/query.list" ? con(LISTA, { next_after: null }) : get(p);

/**
 * Monta el índice (sin nodo) o la página de `nodo` (y su `revision`; con `legibles`, las KB de quien
 * lee) y espera a que esté lista.
 */
async function abrir(
  page: Page,
  nodo?: string,
  revision?: string,
  legibles?: string[],
): Promise<void> {
  await page.goto("/pruebas/navegador/pagina-publicada.html");
  await expect(page.locator("body[data-preparada='1']")).toHaveCount(1);
  await page.evaluate(
    ([kb, n, r, l]) => {
      const p = (globalThis as unknown as { pruebasPublicada: PruebasPublicada }).pruebasPublicada;
      if (n === null) p.indice(kb);
      else p.pagina(kb, n, r ?? undefined, l ?? undefined);
    },
    [KB, nodo ?? null, revision ?? null, legibles ?? null] as const,
  );
  await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
}
const compuestos = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    (
      globalThis as unknown as { pruebasPublicada: PruebasPublicada }
    ).pruebasPublicada.compuestos.map((c) => c.texto),
  );

test("el índice: los documentos en vigor, con su código y su revisión; solo la vista publicada", async ({
  page,
}) => {
  const pedidos = await demonio(
    page,
    conLista(() => GET),
  );
  await abrir(page);
  await expect(page.locator("#publicada-indice h1")).toHaveText(T.index.heading);
  const filas = page.locator(".publicada-lista li");
  await expect(filas).toHaveCount(1);
  await expect(filas.first().locator("a")).toHaveText("PRO-001 Purchasing procedure");
  await expect(filas.first().locator("a")).toHaveAttribute("href", `/editor/k/${NODO}`);
  await expect(filas.first().locator(".datos")).toContainText("Rev. 1");
  expect(pedidos.map((p) => [p.method, p.params["view"]])).toEqual([
    ["kb/query.list", "published"],
  ]);
});

test("la revisión en vigor, byte a byte, con su banda a la vista en un teléfono", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // Un cuerpo con lo que suele romper una copia: acentos, comillas, <etiquetas>, tabuladores, CRLF,
  // y más largo que el tope de antes de la pasarela (256 KiB).
  const cuerpo = `* Política «de acceso» <b>no</b> & "comillas"\t\r\n${"línea ñ €\n".repeat(30_000)}`;
  const pedidos = await demonio(
    page,
    conLista((p) =>
      p.params["view"] === "published"
        ? con(GET, { body: cuerpo, title: "Receta de masa de pan" })
        : negativa("published_view_only"),
    ),
  );
  await abrir(page, "1d0c4a2e-6b7f-4e18-9a3c-2f5d6e7a8b91");
  expect(await compuestos(page)).toEqual([cuerpo]);
  const marco = page.frameLocator("#vista-previa iframe");
  // El marco normaliza los fines de línea al analizar el HTML: se compara el texto que recibió mae-org.
  await expect(marco.locator("#cuerpo")).toContainText("Política «de acceso» <b>no</b>");
  const banda = page.locator(".banda-publicada");
  await expect(banda.locator("h1")).toHaveText("Receta de masa de pan");
  await expect(banda.locator("dd")).toHaveText(["PRO-001", "1", T.page.states.in_force, /\d/]);
  await expect(banda.locator("dt")).toHaveText([
    T.page.code,
    T.page.revision,
    T.page.state,
    T.page.inForceSince,
  ]);
  const caja = await banda.boundingBox();
  expect(caja !== null && caja.y >= 0 && caja.y + caja.height <= 844).toBe(true);
  expect(pedidos.filter((p) => p.method === "kb/query.get").map((p) => p.params)).toEqual([
    { kb_id: KB, node_id: NODO, view: "published" },
  ]);
});

/** Los mapas de enlaces que recibió el compositor, en orden. */
const mapasCompuestos = (page: Page): Promise<Record<string, Destino>[]> =>
  page.evaluate(() =>
    (
      globalThis as unknown as { pruebasPublicada: PruebasPublicada }
    ).pruebasPublicada.compuestos.map((c) => c.enlaces),
  );

test("un enlace a otra KB que quien lee tiene lleva a ella; uno a una página sin publicar de esta KB, no, aunque MAE la diga legible", async ({
  page,
}) => {
  const OTRA = "docs-otra";
  const cuerpo = "* T\n[[id:b1]] [[id:a2]] [[id:x9]]\n";
  const targets = [
    { id: "a2", kb_id: KB, readable: true, title: "Sin publicar" },
    { id: "b1", kb_id: OTRA, readable: true, title: "De otra KB" },
    { id: "x9", kb_id: "docs-ajena", readable: true, title: "No está en su lista" },
  ];
  await demonio(
    page,
    conLista(() => con(GET, { body: cuerpo, targets, targets_truncated: false })),
  );
  await abrir(page, NODO, undefined, [KB, OTRA]);
  const mapas = await mapasCompuestos(page);
  // Primero con el mapa de esta KB (lo en vigor); después, con b1, que está en otra que lee.
  expect(mapas).toHaveLength(2);
  const ultimo = mapas[1] ?? {};
  expect(ultimo["b1"]).toEqual({
    href: rutaDe({ vista: "nodo", kb: OTRA, nodo: "b1" }),
    title: "De otra KB",
  });
  expect(Object.hasOwn(ultimo, "a2")).toBe(false);
  expect(Object.hasOwn(ultimo, "x9")).toBe(false);
});

test("sin las KB de quien lee, un enlace a otra KB sale sin resolver, como antes", async ({
  page,
}) => {
  const cuerpo = "* T\n[[id:b1]]\n";
  const targets = [{ id: "b1", kb_id: "docs-otra", readable: true, title: "De otra KB" }];
  await demonio(
    page,
    conLista(() => con(GET, { body: cuerpo, targets, targets_truncated: false })),
  );
  await abrir(page, NODO);
  const mapas = await mapasCompuestos(page);
  expect(mapas).toHaveLength(1);
  expect(Object.hasOwn(mapas[0] ?? {}, "b1")).toBe(false);
});

test("sin revisión en vigor (derogado o nunca aprobado) se dice, y nada dice que esté en vigor", async ({
  page,
}) => {
  await demonio(
    page,
    conLista(() => SIN),
  );
  await abrir(page, "2e1d5b3f-7c80-4f29-8b4d-3a6e7f8b9ca2");
  await expect(page.locator("#publicada-sin-vigor h1")).toHaveText(T.page.noneHeading);
  await expect(page.locator("#vista-previa")).toHaveCount(0);
  await expect(page.locator("#vista")).not.toContainText(T.page.inForceSince);
  await expect(page.locator(".banda-publicada")).toHaveCount(0);
  expect(await compuestos(page)).toEqual([]);
});

test("una revisión derogada, solo por su id, con su estado en la banda y el camino a la en vigor", async ({
  page,
}) => {
  const pedidos = await demonio(
    page,
    conLista((p) =>
      p.params["revision"] === "rv-derogada"
        ? con(GET, {
            body: "El texto derogado.",
            revision: revisionDe({ revision_id: "rv-derogada", state: "derogated" }),
          })
        : GET,
    ),
  );
  await abrir(page, "1d0c4a2e-6b7f-4e18-9a3c-2f5d6e7a8b91", "rv-derogada");
  const banda = page.locator(".banda-publicada");
  await expect(banda).toHaveAttribute("data-estado", "derogated");
  await expect(banda.locator("dd").nth(2)).toHaveText(T.page.states.derogated);
  await expect(banda.locator("dt")).not.toContainText([T.page.inForceSince]);
  await expect(banda.locator(".aviso-no-vigente")).toContainText(T.page.notInForce);
  await expect(banda.getByRole("link", { name: T.page.toInForce })).toHaveAttribute(
    "href",
    `/editor/k/${NODO}`,
  );
  expect(await compuestos(page)).toEqual(["El texto derogado."]);
  expect(pedidos.filter((p) => p.method === "kb/query.get").map((p) => p.params)).toEqual([
    { kb_id: KB, node_id: NODO, revision: "rv-derogada" },
  ]);
});

test("una revisión que no se puede leer (una en revisión, para quien lee) se dice; y un cuerpo cortado no se enseña", async ({
  page,
}) => {
  let truncado = false;
  await demonio(
    page,
    conLista(() => (truncado ? con(GET, { body_truncated: true }) : negativa("unknown_revision"))),
  );
  await abrir(page, "1d0c4a2e-6b7f-4e18-9a3c-2f5d6e7a8b91", "rv-x");
  await expect(page.locator("#publicada-revision-no")).toContainText(T.page.revisionUnavailable);
  truncado = true;
  await abrir(page, "1d0c4a2e-6b7f-4e18-9a3c-2f5d6e7a8b91");
  await expect(page.locator("#publicada-grande")).toHaveText(T.page.tooLarge);
  await expect(page.locator("#vista-previa")).toHaveCount(0);
  expect(await compuestos(page)).toEqual([]);
});

test("el índice vuelve a leer la lista al montarse: lo derogado con la pestaña abierta ya no sale como en vigor", async ({
  page,
}) => {
  let listas = 0;
  await demonio(page, (p) => {
    if (p.method !== "kb/query.list") return GET;
    listas++;
    return con(LISTA, { next_after: null, ...(listas > 1 ? { nodes: [] } : {}) });
  });
  await abrir(page);
  await expect(page.locator(".publicada-lista li")).toHaveCount(1);
  // Otra vez, sin recargar la pestaña (como al volver al índice desde una página).
  await page.evaluate((kb) => {
    delete document.body.dataset["listo"];
    (globalThis as unknown as { pruebasPublicada: PruebasPublicada }).pruebasPublicada.indice(kb);
  }, KB);
  await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
  await expect(page.locator(".publicada-lista li")).toHaveCount(0);
  await expect(page.locator("#publicada-aviso")).toHaveText(T.index.none);
  expect(listas).toBe(2);
});

test("bajo el título de una página publicada, las propiedades que pide la portada", async ({
  page,
}) => {
  const fila = ((LISTA["result"] as Obj)["nodes"] as Obj[])[0] as Obj;
  const portada = {
    ...fila,
    id: "index",
    title: "Inicio",
    properties: {
      META_PROPERTIES: "ENSAYO_EVIDENCIA VIGENCIA RELACIONADA",
      REPO_BASE: "https://forja.example/grupo/",
    },
  };
  await demonio(page, (p) =>
    p.method === "kb/query.list"
      ? con(LISTA, { nodes: [portada, fila], next_after: null })
      : con(GET, {
          properties: {
            VIGENCIA: "en-vigor",
            ENSAYO_EVIDENCIA: "[[repo:proyecto/config:ensayos/run.sh@1456e69:7][La ejecución]]",
            RELACIONADA: "[[id:index][La portada]]",
            OTRA: "no se pide",
          },
        }),
  );
  await abrir(page, NODO);
  const linea = page.locator(".banda-publicada .meta-propiedades");
  await expect(linea.locator(".meta-propiedad")).toHaveText([
    "Ensayo evidencia: La ejecución",
    "Vigencia: en-vigor",
    "Relacionada: La portada",
  ]);
  const repo = linea.locator('[data-clave="ENSAYO_EVIDENCIA"] a');
  await expect(repo).toHaveAttribute(
    "href",
    "https://forja.example/grupo/proyecto/config/-/blob/1456e69/ensayos/run.sh#L7",
  );
  await expect(repo).toHaveAttribute("target", "_blank");
  await expect(linea.locator('[data-clave="RELACIONADA"] a')).toHaveAttribute(
    "href",
    "/editor/k/index",
  );
});

test("quien edita abre la revisión en revisión: su texto congelado, qué revisión es y la vuelta a la copia de trabajo", async ({
  page,
}) => {
  await demonio(
    page,
    conLista(() =>
      con(GET, {
        body: "El texto congelado.",
        revision: revisionDe({
          revision_id: "rv-en-revision",
          state: "in_review",
          rev: null,
          approved_at: null,
          in_force_at: null,
        }),
      }),
    ),
  );
  await page.goto("/pruebas/navegador/pagina-publicada.html");
  await expect(page.locator("body[data-preparada='1']")).toHaveCount(1);
  await page.evaluate(
    ([kb, n]) => {
      const p = (globalThis as unknown as { pruebasPublicada: PruebasPublicada }).pruebasPublicada;
      p.pagina(kb, n, "rv-en-revision", undefined, true);
    },
    [KB, NODO] as const,
  );
  await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
  const aviso = page.locator(".aviso-no-vigente");
  await expect(aviso).toContainText(T.page.frozen("rv-en-revision"));
  await expect(aviso.getByRole("link", { name: T.page.toWorkingCopy })).toHaveAttribute(
    "href",
    `/editor/k/${NODO}`,
  );
  expect(await compuestos(page)).toEqual(["El texto congelado."]);
});
