// SPDX-License-Identifier: GPL-3.0-or-later
// Una KB de la URL que no es un kb-id (un punto que se coló al copiar el enlace, una mayúscula): las
// páginas del editor no se unen a nada (ni SharedWorker ni /ws). Sin esto, el demonio contestaba «no
// existe» al unirse y la página enseñaba otro estado, que confundía.
import { expect, test } from "@playwright/test";

const MALA = "0eecc885-b0f2-49e0-982d-e3918374cded.";

// Con las rutas del editor (ADR-0020), la KB va en la ruta: una que no es un kb-id no es una ruta del
// editor, y ni el servidor ni Vite dan la carcasa ni la página de la clave (src/servicio/bff/estaticos.ts,
// paginaDelEditor; desarrollo/rutas-editor.ts).
for (const ruta of [
  `/_/editor/${MALA}/`,
  `/_/editor/${MALA}/nodo/n1`,
  `/_/editor/${MALA}/revisiones`,
  `/_/editor/${MALA}/clave`,
  "/_/editor/Demo/",
]) {
  test(`${ruta}: no es una página del editor (404), sin SharedWorker ni /ws`, async ({ page }) => {
    const pedidas: string[] = [];
    page.on("request", (r) => pedidas.push(new URL(r.url()).pathname));
    const r = await page.goto(`${ruta}?editor=e`);
    expect(r?.status()).toBe(404);
    expect(
      pedidas.filter((p) => p.includes("trabajador-compartido") || p.startsWith("/mae/ws")),
    ).toEqual([]);
  });
}
