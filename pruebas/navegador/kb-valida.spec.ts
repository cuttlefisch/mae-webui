// SPDX-License-Identifier: GPL-3.0-or-later
// Una KB de la URL que no es un kb-id (un punto que se coló al copiar el enlace, una mayúscula): las
// páginas del editor lo dicen y no se unen a nada (ni SharedWorker ni /ws). Sin esto, el demonio
// contestaba «no existe» al unirse y la página enseñaba otro estado, que confundía.
import { expect, test } from "@playwright/test";

const MALA = "0eecc885-b0f2-49e0-982d-e3918374cded.";

for (const [pagina, estado] of [
  ["indice", "#estado"],
  ["editor", "#estado"],
  ["clave", "#clave-error"],
] as const) {
  test(`${pagina}.html con kb=«…cded.»: «KB no válida», sin SharedWorker ni /ws`, async ({
    page,
  }) => {
    const pedidas: string[] = [];
    page.on("request", (r) => pedidas.push(new URL(r.url()).pathname));
    await page.goto(`/src/editor/${pagina}.html?editor=e&kb=${encodeURIComponent(MALA)}`);
    await expect(page.locator(estado)).toHaveText(/^KB no válida/);
    await expect(page.locator(estado)).toHaveAttribute("data-estado", "bloqueado");
    expect(
      pedidas.filter((p) => p.includes("trabajador-compartido") || p.startsWith("/mae/ws")),
    ).toEqual([]);
  });
}

test("revision.html con una KB que no vale: lo dice y no pide nada", async ({ page }) => {
  const pedidas: string[] = [];
  page.on("request", (r) => pedidas.push(new URL(r.url()).pathname));
  await page.goto(`/src/editor/revision.html?kb=${encodeURIComponent("Demo")}`);
  await expect(page.locator("#revision-error")).toHaveText(/^KB no válida/);
  expect(pedidas.filter((p) => p.startsWith("/_/"))).toEqual([]);
});
