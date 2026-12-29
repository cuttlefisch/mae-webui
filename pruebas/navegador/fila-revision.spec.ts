// SPDX-License-Identifier: GPL-3.0-or-later
// La fila del estado de la revisión (src/editor/vista-fila-revision.ts) en Chromium y Firefox, con los
// ejemplos de MAE (kb/review.status y kb/review.request): su código, su condición, lo que espera y el
// enlace a las revisiones; sin revisión de documentos (una negativa), no se ve; y en un borrador,
// «Request review»: el diálogo pide el motivo, manda kb/review.request con la versión de ahora y dice
// las negativas de MAE con sus palabras. Los textos, del catálogo (en inglés, el de omisión).
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { REVISION_TEXT } from "../../src/editor/textos-revision.ts";
import { abrir, type Pruebas } from "./comun";

const T = REVISION_TEXT.en;
const leer = (f: string) =>
  JSON.parse(readFileSync(new URL(`../datos/revisiones/${f}`, import.meta.url), "utf8")) as {
    examples: { name: string; response: { result: Record<string, unknown> } }[];
    refusals?: { case?: string; name?: string; response: unknown }[];
  };
const STATUS = leer("status.json");
const REQUEST = leer("request.json");
const conRevision = STATUS.examples.find(
  (x) => x.name === "in force, with a newer draft in review",
);
if (conRevision === undefined) throw new Error("falta el ejemplo de kb/review.status");
/** El ejemplo de MAE, sin la versión en revisión y con la copia de trabajo cambiada: un borrador. */
const borrador = structuredClone(conRevision.response);
borrador.result["in_review"] = null;
borrador.result["draft"] = true;
const VERSION = String(borrador.result["working_version"]);

async function montar(page: Page, status: unknown, alPedir?: unknown): Promise<void> {
  await abrir(page);
  await page.evaluate(
    ([r, p]) => {
      (globalThis as unknown as { pruebas: Pruebas }).pruebas.filaRevision.montar(r, p);
    },
    [status, alPedir] as const,
  );
}
const pedidos = (page: Page) =>
  page.evaluate(
    () =>
      (globalThis as unknown as { pedidosRevision: { method: string; params: unknown }[] })
        .pedidosRevision,
  );

test("la fila: código, condición, lo que espera y el enlace a las revisiones", async ({ page }) => {
  await montar(page, conRevision.response);
  const fila = page.locator("#fila-revision");
  await expect(fila).toBeVisible();
  await expect(fila).toContainText("Review: PRO-1 · ");
  await expect(fila).toContainText("A version in review: approve: ");
  await expect(fila.getByRole("link", { name: T.row.seeAll })).toHaveAttribute(
    "href",
    "/_/editor/kb1/revisiones",
  );
  // Con una versión en revisión, no se ofrece pedir otra.
  await expect(fila.getByRole("button", { name: T.request.button })).toHaveCount(0);
});

test("sin revisión de documentos (o sin poder leerla), la fila no se ve", async ({ page }) => {
  await montar(page, null);
  await page.waitForTimeout(200);
  await expect(page.locator("#fila-revision")).toBeHidden();
});

test("en un borrador, «Request review»: el motivo es obligatorio; se pide con la versión de ahora", async ({
  page,
}) => {
  const ejemplo = REQUEST.examples[0]?.response;
  await montar(page, borrador, ejemplo);
  const fila = page.locator("#fila-revision");
  await fila.getByRole("button", { name: T.request.button }).click();
  const dialogo = page.locator("#dialogo-pedir-revision");
  await expect(dialogo).toBeVisible();
  await expect(page.locator("#docs-pedir-revision li")).toHaveText(["Procedimiento de prueba"]);
  await expect(page.locator("#motivo-pedir-revision")).toBeFocused();
  // Sin motivo (o solo blancos), no se pide: se dice, y el foco vuelve al motivo.
  await page.locator("#motivo-pedir-revision").fill("   ");
  await page.locator("#enviar-pedir-revision").click();
  await expect(page.locator("#error-pedir-revision")).toHaveText(T.request.problems.no_reason);
  expect((await pedidos(page)).filter((p) => p.method === "kb/review.request")).toEqual([]);
  // Con motivo y nombre del conjunto: kb/review.request con la versión que dio kb/review.status.
  await page.locator("#motivo-pedir-revision").fill("Cambia el responsable del procedimiento.");
  await page.locator("#nombre-pedir-revision").fill("Sesión 1");
  await page.locator("#enviar-pedir-revision").click();
  await expect(dialogo).toBeHidden();
  const pedido = (await pedidos(page)).find((p) => p.method === "kb/review.request");
  expect(pedido?.params).toEqual({
    kb_id: "kb1",
    nodes: [{ node_id: "n1", version: VERSION }],
    set_name: "Sesión 1",
    reason: "Cambia el responsable del procedimiento.",
  });
  await expect(fila.getByRole("status")).toHaveText(T.request.sent);
});

test("una negativa de MAE (la página cambió) se dice con sus palabras y el diálogo sigue abierto", async ({
  page,
}) => {
  const cambio = REQUEST.refusals?.find((x) => (x.case ?? x.name) === "the working copy moved on");
  if (cambio === undefined) throw new Error("falta la negativa «the working copy moved on»");
  await montar(page, borrador, cambio.response);
  await page.locator("#fila-revision").getByRole("button", { name: T.request.button }).click();
  await page.locator("#motivo-pedir-revision").fill("Motivo.");
  await page.locator("#enviar-pedir-revision").click();
  await expect(page.locator("#error-pedir-revision")).toHaveText(
    T.request.refusals["stale_version"] ?? "",
  );
  await expect(page.locator("#dialogo-pedir-revision")).toBeVisible();
  await expect(page.locator("#enviar-pedir-revision")).toBeEnabled();
});

test("editar y después pedir: al guardar aparece el botón y se manda la versión nueva", async ({
  page,
}) => {
  const sinCambios = structuredClone(borrador);
  sinCambios.result["draft"] = false;
  await montar(page, sinCambios, REQUEST.examples[0]?.response);
  const fila = page.locator("#fila-revision");
  await expect(fila).toBeVisible();
  await expect(fila.getByRole("button", { name: T.request.button })).toHaveCount(0);
  const editado = structuredClone(borrador);
  editado.result["working_version"] = `${VERSION}-editada`;
  await page.evaluate((r) => {
    (globalThis as unknown as { guardarPagina: (r: unknown) => void }).guardarPagina(r);
  }, editado);
  await fila.getByRole("button", { name: T.request.button }).click();
  await page.locator("#motivo-pedir-revision").fill("Motivo.");
  await page.locator("#enviar-pedir-revision").click();
  await expect(page.locator("#dialogo-pedir-revision")).toBeHidden();
  const pedido = (await pedidos(page)).find((p) => p.method === "kb/review.request");
  expect(pedido?.params).toMatchObject({
    nodes: [{ node_id: "n1", version: `${VERSION}-editada` }],
  });
});
