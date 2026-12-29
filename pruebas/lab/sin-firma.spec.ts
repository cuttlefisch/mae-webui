// SPDX-License-Identifier: GPL-3.0-or-later
// Una edición sin firma, contra una instancia de pruebas, con la cuenta de prueba en la KB de pruebas: el demonio
// la niega (require_signed_content_ops, ADR-036 de MAE) y el nodo no cambia. La app no puede mandarla
// (firma en toda KB que se edita), así que sale a mano por el mismo camino que la app: un ticket del
// servidor con la sesión (POST /_/ws/ticket) y el WebSocket de /ws, desde la página del editor. El
// ticket no sale de la página; de vuelta solo llegan la negativa y los estados del nodo, que son de la
// KB de pruebas. Se lee dos veces: la negativa con su texto, y el nodo igual por su hash (y sin la
// marca en el cuerpo). Una negativa con el nodo cambiado es un fallo.
//   npm run test:lab -- -g "unsigned:"
import { expect, test } from "@playwright/test";
import {
  abrirWs,
  anadirAlCuerpo,
  cuerpoDe,
  estadoNodo,
  hashEstado,
  NEGATIVA_SIN_FIRMA,
  pedirWs,
} from "../navegador/ws-a-mano.ts";
import { readLabConfig } from "./lab-env.ts";
import { signIn } from "./lab-sesion.ts";

const cfg = readLabConfig();

test("unsigned: una edición sin firma se niega y el nodo no cambia (KB de pruebas)", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page, cfg);
  await page.goto(`${cfg.baseUrl}/_/editor/${cfg.kb}/`);
  await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
    timeout: 30_000,
  });
  await page.locator("#indice-paginas li a").first().click();
  await expect(page).toHaveURL(/\/nodo\//);
  const nodo = decodeURIComponent(/\/nodo\/([^/?#]+)/.exec(page.url())?.[1] ?? "");
  expect(nodo).not.toBe("");

  await abrirWs(page, cfg.kb);
  const antes = await estadoNodo(page, cfg.kb, nodo);

  // El cambio, sobre el estado de ahora: si el demonio lo aceptara, el cuerpo llevaría la marca.
  const marca = `Sin firma, ${new Date().toISOString()}.`;
  const update = anadirAlCuerpo(antes, marca);

  const r = await pedirWs(page, "kb/node_update", { kb_id: cfg.kb, node_id: nodo, update });
  expect(r.result, "el demonio aceptó una edición sin firma").toBeUndefined();
  expect(String(r.error?.message)).toMatch(NEGATIVA_SIN_FIRMA);
  console.log(`negativa: ${String(r.error?.code)} ${String(r.error?.message)}`);

  const despues = await estadoNodo(page, cfg.kb, nodo);
  expect(cuerpoDe(despues)).not.toContain(marca);
  expect(hashEstado(despues), "el nodo cambió").toBe(hashEstado(antes));
  console.log(
    `nodo ${nodo}: sha256 ${hashEstado(antes).slice(0, 16)} antes y ${hashEstado(despues).slice(0, 16)} después`,
  );
});
