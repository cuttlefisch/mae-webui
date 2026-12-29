// SPDX-License-Identifier: GPL-3.0-or-later
// La sección «Historial» de una página (src/editor/vista-historial.ts) en Chromium y Firefox, con un
// cliente de mentira: se lee al abrirla (no antes), cada versión dice qué, cuándo y quién, «Ver más»
// pide las anteriores con before_seq, y una negativa de MAE se dice en palabras.
import { expect, test } from "@playwright/test";
import { abrir, type Pruebas } from "./comun";
import { CONTROLS_TEXT } from "../../src/editor/textos-controles";
import { HISTORY_TEXT } from "../../src/editor/textos-historial";

/** Los textos del diálogo de restaurar (en inglés, el idioma por omisión). */
const T = CONTROLS_TEXT.en;
/** Los del historial, en el mismo idioma. */
const H = HISTORY_TEXT.en;

type Global = {
  pruebas: Pruebas;
  h: {
    pedidas: unknown[];
    restauradas: { node: string; seq: number; baseSeq: number }[];
    cambiarYo(h: string): void;
    cambiarPrimera(pagina: unknown): void;
  };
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
  await expect(filas.nth(0)).toContainText(`v3 · ${H.rolledBackFrom(1)}`);
  await expect(filas.nth(0)).toContainText(H.you);
  await expect(filas.nth(1)).toContainText("v2 · «Lista»");
  await expect(filas.nth(1)).toContainText("SHA256:BBBBBBBB…");
  await page.getByRole("button", { name: H.more }).click();
  await expect(filas).toHaveCount(3);
  await expect(filas.nth(2)).toContainText(`v1 · ${H.kinds.seed}`);
  await expect(page.getByRole("button", { name: H.more })).toBeHidden();
  await expect(page.locator("#historial-estado")).toHaveText(H.complete);
});

test("historial: si la sesión pasa a otra cuenta, las filas ya pintadas dicen quién de nuevo; «tú» nunca queda en las de otro", async ({
  page,
}) => {
  await abrir(page);
  await page.evaluate(
    (paginas) => {
      const g = globalThis as unknown as Global;
      g.h = g.pruebas.historial.montar(paginas);
    },
    { "": { versions: [v(3, "edit"), v(2, "edit")], next: null } },
  );
  await page.getByText("Historial").click();
  const quien = page.locator("#versiones li .version-quien");
  await expect(quien).toHaveText([H.you, "SHA256:BBBBBBBB…"]);
  await page.evaluate(() => {
    (globalThis as unknown as Global).h.cambiarYo("SHA256:BBBBBBBBBBBBBBBB");
  });
  await expect(quien).toHaveText(["SHA256:yo", H.you]);
});

test("historial: una negativa de MAE (not_member), en palabras", async ({ page }) => {
  await abrir(page);
  await page.evaluate(() => {
    const g = globalThis as unknown as Global;
    g.h = g.pruebas.historial.montar({}, "not_member");
  });
  await page.getByText("Historial").click();
  await expect(page.locator("#historial-estado")).toHaveText(H.refusals.not_member);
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
  await expect(page.locator("#historial-estado")).toHaveText(H.refusals.published_view_only);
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
  await expect(
    filas.nth(0).getByRole("button", { name: H.restoreLabel(0).slice(0, -1) }),
  ).toHaveCount(0);
  await expect(
    filas.nth(2).getByRole("button", { name: H.restoreLabel(0).slice(0, -1) }),
  ).toHaveCount(0);
  await filas
    .nth(1)
    .getByRole("button", { name: H.restoreLabel(2) })
    .click();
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
  await filas
    .nth(1)
    .getByRole("button", { name: H.restoreLabel(2) })
    .click();
  await dialogo.getByRole("button", { name: T.restore.confirm, exact: true }).click();
  // Lo dice, y lo sigue diciendo cuando el historial se ha leído otra vez (la segunda lectura).
  await expect
    .poll(() => page.evaluate(() => (globalThis as unknown as Global).h.pedidas.length))
    .toBe(2);
  await expect(filas).toHaveCount(3);
  await expect(page.locator("#historial-estado")).toHaveText(H.restored(2));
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
  const boton = page.getByRole("button", { name: H.restoreLabel(2) });
  await boton.click();
  await page
    .locator("#dialogo-restaurar")
    .getByRole("button", { name: T.restore.confirm, exact: true })
    .click();
  await expect(page.locator("#historial-estado")).toHaveText(H.restoreRefusals.stale_version);
  await expect(boton).toBeEnabled();
  await expect(boton).toBeFocused();
});

test("ver antes de restaurar: el texto y los cambios de una versión, como texto; y se restaura desde ahí", async ({
  page,
}) => {
  await abrir(page);
  await page.evaluate(
    (paginas) => {
      const g = globalThis as unknown as Global;
      g.h = g.pruebas.historial.montar(paginas);
    },
    {
      ...PAGINAS,
      "get:2": {
        seq: 2,
        content: { title: "Antes", body: "<img src=x>", tags: [], properties: {} },
        verification: { ok: true },
      },
      "diff:2:3": { changes: [{ field: "title", change: { unified: "-Antes\n+Ahora\n" } }] },
    },
  );
  await page.getByText("Historial").click();
  const fila = page.locator('#versiones li[data-seq="2"]');
  await fila.getByRole("button", { name: H.viewLabel(2) }).click();
  await expect(fila.locator(".version-titulo")).toHaveText("Antes");
  await expect(fila.locator("pre")).toHaveText("<img src=x>");
  await expect(fila.locator("img")).toHaveCount(0);
  await fila.getByRole("button", { name: H.changesLabel(2) }).click();
  await expect(fila.locator("pre")).toContainText("+Ahora");
  await fila.getByRole("button", { name: H.restoreLabel(2) }).click();
  await page
    .locator("#dialogo-restaurar")
    .getByRole("button", { name: T.restore.confirm, exact: true })
    .click();
  await expect(page.locator("#historial-estado")).toHaveText(H.restored(2));
  expect(await page.evaluate(() => (globalThis as unknown as Global).h.restauradas)).toEqual([
    { node: "n1", seq: 2, baseSeq: 3 },
  ]);
});

test("restaurar tras stale_version: lee otra vez y el segundo intento va sobre la última", async ({
  page,
}) => {
  await abrir(page);
  await page.evaluate((paginas) => {
    const g = globalThis as unknown as Global;
    g.h = g.pruebas.historial.montar(paginas, undefined, "stale_version");
  }, PAGINAS);
  await page.getByText("Historial").click();
  await expect(page.locator("#versiones li")).toHaveCount(3);
  // Mientras tanto alguien escribió: la próxima lectura trae la versión 4.
  await page.evaluate(
    (pagina) => {
      (globalThis as unknown as Global).h.cambiarPrimera(pagina);
    },
    { versions: [v(4, "edit"), ...PAGINAS[""].versions], next: null },
  );
  const boton = page.getByRole("button", { name: H.restoreLabel(2) });
  const confirmar = page
    .locator("#dialogo-restaurar")
    .getByRole("button", { name: T.restore.confirm, exact: true });
  await boton.click();
  await confirmar.click();
  await expect(page.locator("#versiones li")).toHaveCount(4);
  await expect(page.locator("#historial-estado")).toHaveText(H.restoreRefusals.stale_version);
  await boton.click();
  await confirmar.click();
  await expect(page.locator("#historial-estado")).toHaveText(H.restored(2));
  expect(await page.evaluate(() => (globalThis as unknown as Global).h.restauradas)).toEqual([
    { node: "n1", seq: 2, baseSeq: 3 },
    { node: "n1", seq: 2, baseSeq: 4 },
  ]);
});
