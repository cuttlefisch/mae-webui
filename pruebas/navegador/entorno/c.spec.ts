// SPDX-License-Identifier: GPL-3.0-or-later
// El transporte C desde un navegador de verdad, por el mismo servidor de Vite (desarrollo/pasarela-c.ts),
// contra el demonio del entorno: el Origin que pone el navegador llega al demonio sin tocar, así que una
// página de Vite abre el WebSocket y una de otro origen, con el mismo ticket, no. Con
// npm run test:navegador:entorno (con su propio demonio).
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "@playwright/test";
import { huellaEditor, puertoVite } from "../../../desarrollo/entorno.ts";
import { origenVite, token } from "../../../desarrollo/ws.ts";
import { pedirCon } from "../../comun/c-node.ts";

/** Un ticket de /ws/ticket (por la pasarela de Vite) sacado con el Origin de Vite. */
async function ticket(): Promise<string> {
  const t = await token("editor-a");
  const r = await pedirCon(origenVite())(`http://127.0.0.1:${String(puertoVite())}/mae/ws/ticket`, {
    method: "POST",
    headers: { Authorization: `Bearer ${t}` },
  });
  expect(r.status).toBe(200);
  return (JSON.parse(await r.text()) as { ticket: string }).ticket;
}

/**
 * Desde la página, un WebSocket a /mae/ws de Vite con el ticket: la primera trama (session/hello), o
 * "error" o "tiempo". El ticket no sale de la prueba (va como argumento de evaluate, nunca a una URL).
 */
function abrir(page: Page, tk: string): Promise<string> {
  const url = `ws://127.0.0.1:${String(puertoVite())}/mae/ws`;
  return page.evaluate(
    ([url, tk]) =>
      new Promise<string>((resolver) => {
        const ws = new WebSocket(url, ["mae.v1", `mae.ticket.${tk}`]);
        ws.onmessage = (e) => {
          resolver(String(e.data));
          ws.close();
        };
        ws.onerror = () => {
          resolver("error");
        };
        setTimeout(() => {
          resolver("tiempo");
        }, 10_000);
      }),
    [url, tk] as const,
  );
}

test("una página de Vite abre /mae/ws con un ticket sacado desde Vite: el demonio dice session/hello con su principal", async ({
  page,
}) => {
  await page.goto("/pruebas/navegador/pagina.html");
  const hola = JSON.parse(await abrir(page, await ticket())) as {
    method: string;
    params: { principal: string; protocol: string };
  };
  expect(hola.method).toBe("session/hello");
  expect(hola.params.protocol).toBe("mae.v1");
  expect(hola.params.principal).toBe(huellaEditor("editor-a"));
});

test("una página de otro origen de la misma máquina no abre /mae/ws de Vite, ni con un ticket bueno", async ({
  page,
}) => {
  // Una página de verdad, servida desde otro puerto del bucle local: el navegador manda su Origin, la
  // pasarela lo pasa tal cual, y el demonio lo rechaza (si la pasarela lo cambiara por el de Vite,
  // abriría).
  const ajena = createServer((_q, r) => {
    r.writeHead(200, { "Content-Type": "text/html" });
    r.end("<!doctype html><title>ajena</title>");
  });
  await new Promise<void>((r) => ajena.listen(0, "127.0.0.1", r));
  try {
    const { port } = ajena.address() as AddressInfo;
    await page.goto(`http://127.0.0.1:${String(port)}/`);
    expect(await abrir(page, await ticket())).toBe("error");
  } finally {
    ajena.close();
  }
});
