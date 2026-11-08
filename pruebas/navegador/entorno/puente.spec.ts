// SPDX-License-Identifier: GPL-3.0-or-later
// El puente de desarrollo desde un navegador de verdad, contra el demonio del entorno: una
// página de Vite habla con el demonio; una página de otro origen, aunque sea de la misma máquina, no
// llega a abrir el WebSocket. Con npm run test:navegador:entorno (con su propio demonio).
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "@playwright/test";
import { abrirComo, huellaEditor, puertoVite } from "../../../desarrollo/entorno.ts";
import { arrancarPuente, origenesDeVite, type Puente } from "../../../desarrollo/puente.ts";

let puente: Puente;
test.beforeAll(async () => {
  puente = await arrancarPuente({
    puerto: 0,
    origenes: origenesDeVite(puertoVite()),
    abrir: abrirComo,
    identidad: huellaEditor,
  });
});
test.afterAll(async () => {
  await puente.cerrar();
});

/** Un $/ping por el puente desde la página: la respuesta, "error" o "tiempo". */
function ping(page: Page, editor: string, p: Puente = puente): Promise<string> {
  const url = `ws://127.0.0.1:${String(p.puerto)}/${editor}`;
  return page.evaluate(
    (url) =>
      new Promise<string>((resolver) => {
        const ws = new WebSocket(url);
        ws.onopen = () => {
          ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "$/ping" }));
        };
        ws.onmessage = (e) => {
          resolver(String(e.data));
          ws.close();
        };
        ws.onerror = () => {
          resolver("error");
        };
        setTimeout(() => {
          resolver("tiempo");
        }, 5000);
      }),
    url,
  );
}

test("una página de Vite habla con el demonio por el puente", async ({ page }) => {
  await page.goto("/pruebas/navegador/pagina.html");
  expect(JSON.parse(await ping(page, "editor-a"))).toEqual({
    jsonrpc: "2.0",
    id: 1,
    result: "pong",
  });
});

test("una página de otro origen de la misma máquina no abre el WebSocket", async ({ page }) => {
  // Una página de verdad, servida desde otro puerto del bucle local: para el navegador es tan local
  // como la de Vite (no la bloquea él), así que lo único que la para es el puente.
  const ajena = createServer((_q, r) => {
    r.writeHead(200, { "Content-Type": "text/html" });
    r.end("<!doctype html><title>ajena</title>");
  });
  await new Promise<void>((r) => ajena.listen(0, "127.0.0.1", r));
  try {
    const { port } = ajena.address() as AddressInfo;
    const origen = `http://127.0.0.1:${String(port)}`;
    await page.goto(`${origen}/`);
    // Control: desde esta misma página, un puente que sí admite su origen contesta. Así, el "error"
    // de abajo lo pone la lista de orígenes del puente y no el navegador.
    const admite = await arrancarPuente({
      puerto: 0,
      origenes: [origen],
      abrir: abrirComo,
      identidad: huellaEditor,
    });
    try {
      expect(JSON.parse(await ping(page, "editor-a", admite))).toMatchObject({ result: "pong" });
    } finally {
      await admite.cerrar();
    }
    expect(await ping(page, "editor-a")).toBe("error");
  } finally {
    ajena.close();
  }
});
