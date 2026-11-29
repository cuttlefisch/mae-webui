// SPDX-License-Identifier: GPL-3.0-or-later
// La sección «Historial» de una página (src/editor/vista-historial.ts) en Chromium y Firefox, con un
// cliente de mentira: se lee al abrirla (no antes), cada versión dice qué, cuándo y quién, «Ver más»
// pide las anteriores con before_seq, y una negativa de MAE se dice en palabras.
import { expect, test } from "@playwright/test";
import { abrir, type Pruebas } from "./comun";
import { CONTROLS_TEXT } from "../../src/editor/textos-controles";

/** Los textos del diálogo de restaurar (en inglés, el idioma por omisión). */
const T = CONTROLS_TEXT.en;

type Global = {
  pruebas: Pruebas;
  h: { pedidas: unknown[]; restauradas: { node: string; seq: number; baseSeq: number }[] };
};

const v = (seq: number, kind: string, extra: Record<string, unknown> = {}) => ({
  seq,
  kind,
  created_at: "2026-11-28T10:00:00Z",
  editors: [{ kind: "principal", principal: seq % 2 ? "SHA256:yo" : "SHA256:BBBBBBBBBBBBBBBB" }],
  pruned: false,
  ...extra,
});

test("historial: se lee al abrir la sección; qué, cuándo y quién; «Ver más» pide las anteriores", async ({
  page,
}) => {
  await abrir(page);
  await page.evaluate(
    (paginas) => {
      const g = globalThis as unknown as Global;
      g.h = g.pruebas.historial.montar(paginas);
    },
    {
      "": {
        versions: [v(3, "rollback", { restored_from: 1 }), v(2, "named", { name: "Lista" })],
        next: 2,
      },
      "2": { versions: [v(1, "seed")], next: null },
    },
  );
  const pedidas = () => page.evaluate(() => (globalThis as unknown as Global).h.pedidas.length);
  expect(await pedidas()).toBe(0);
  await page.getByText("Historial").click();
  const filas = page.locator("#versiones li");
  await expect(filas).toHaveCount(2);
  await expect(filas.nth(0)).toContainText("v3 · Restaurada desde la versión 1");
  await expect(filas.nth(0)).toContainText("tú");
  await expect(filas.nth(1)).toContainText("v2 · «Lista»");
  await expect(filas.nth(1)).toContainText("SHA256:BBBBBBBB…");
  await page.getByRole("button", { name: "Ver más" }).click();
  await expect(filas).toHaveCount(3);
  await expect(filas.nth(2)).toContainText("v1 · Sembrada");
  await expect(page.getByRole("button", { name: "Ver más" })).toBeHidden();
  await expect(page.locator("#historial-estado")).toHaveText(
    "Todo el historial desde que se empezó a registrar.",
  );
});

test("historial: una negativa de MAE (not_member), en palabras", async ({ page }) => {
  await abrir(page);
  await page.evaluate(() => {
    const g = globalThis as unknown as Global;
    g.h = g.pruebas.historial.montar({}, "not_member");
  });
  await page.getByText("Historial").click();
  await expect(page.locator("#historial-estado")).toHaveText(
    "No puedes leer el historial de esta página.",
  );
});

test("historial: a quien solo lee la versión publicada (published_view_only), en palabras", async ({
  page,
}) => {
  await abrir(page);
  await page.evaluate(() => {
    const g = globalThis as unknown as Global;
    g.h = g.pruebas.historial.montar({}, "published_view_only");
  });
  await page.getByText("Historial").click();
  await expect(page.locator("#historial-estado")).toHaveText(
    "Solo ves la versión publicada: el historial es para quien edita la página.",
  );
});

const PAGINAS = {
  "": {
    versions: [v(3, "edit"), v(2, "named", { name: "Lista" }), v(1, "seed", { pruned: true })],
    next: null,
  },
};

test("restaurar: las anteriores a la última (no la última ni una podada), con su diálogo; manda la versión y la última vista", async ({
  page,
}) => {
  await abrir(page);
  await page.evaluate((paginas) => {
    const g = globalThis as unknown as Global;
    g.h = g.pruebas.historial.montar(paginas);
  }, PAGINAS);
  await page.getByText("Historial").click();
  const filas = page.locator("#versiones li");
  await expect(filas).toHaveCount(3);
  await expect(filas.nth(0).getByRole("button", { name: /Restaurar/ })).toHaveCount(0);
  await expect(filas.nth(2).getByRole("button", { name: /Restaurar/ })).toHaveCount(0);
  await filas.nth(1).getByRole("button", { name: "Restaurar la versión 2" }).click();
  const dialogo = page.locator("#dialogo-restaurar");
  await expect(dialogo).toBeVisible();
  // La versión y cuándo es (su hora, la del navegador: no se compara).
  await expect(dialogo).toContainText(T.restore.text(2, "").split("(")[0] ?? "");
  await expect(dialogo).toContainText(T.restore.text(2, "").split(")")[1] ?? "");
  // Cancelar no manda nada.
  await dialogo.getByRole("button", { name: T.dialog.cancel }).click();
  await expect(dialogo).toBeHidden();
  expect(await page.evaluate(() => (globalThis as unknown as Global).h.restauradas)).toEqual([]);
  // Restaurar: la versión 2, vista con la 3 la última.
  await filas.nth(1).getByRole("button", { name: "Restaurar la versión 2" }).click();
  await dialogo.getByRole("button", { name: T.restore.confirm, exact: true }).click();
  // Lo dice, y lo sigue diciendo cuando el historial se ha leído otra vez (la segunda lectura).
  await expect
    .poll(() => page.evaluate(() => (globalThis as unknown as Global).h.pedidas.length))
    .toBe(2);
  await expect(filas).toHaveCount(3);
  await expect(page.locator("#historial-estado")).toHaveText(
    "Restaurada la versión 2. Arriba, la versión nueva.",
  );
  expect(await page.evaluate(() => (globalThis as unknown as Global).h.restauradas)).toEqual([
    { node: "n1", seq: 2, baseSeq: 3 },
  ]);
});

test("restaurar: si la página cambió mientras tanto (stale_version), se dice en palabras y el botón vuelve", async ({
  page,
}) => {
  await abrir(page);
  await page.evaluate((paginas) => {
    const g = globalThis as unknown as Global;
    g.h = g.pruebas.historial.montar(paginas, undefined, "stale_version");
  }, PAGINAS);
  await page.getByText("Historial").click();
  const boton = page.getByRole("button", { name: "Restaurar la versión 2" });
  await boton.click();
  await page
    .locator("#dialogo-restaurar")
    .getByRole("button", { name: T.restore.confirm, exact: true })
    .click();
  await expect(page.locator("#historial-estado")).toHaveText(
    "La página cambió mientras tanto: no se restauró. Mira el historial otra vez y vuelve a elegir.",
  );
  await expect(boton).toBeEnabled();
  await expect(boton).toBeFocused();
});
