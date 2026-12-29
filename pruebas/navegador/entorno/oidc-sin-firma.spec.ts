// SPDX-License-Identifier: GPL-3.0-or-later
// ws_accept_bound_idp: por /ws con el
// token del proveedor vinculado, una edición sin firma no cuenta por venir del canal. Con la
// configuración de producción (require_signed_content_ops en el demonio; el editor firma: MAE_WEB_FIRMAR_KBS),
// usuario1 entra por authentik, crea su clave (vinculada por prueba de posesión) y el operador le da el alta
// de editora. Primero el control: su edición desde el editor, firmada, llega al demonio por este mismo
// camino (el ticket del servidor y /ws). Después, por el mismo camino y con su misma sesión, una edición
// sin firma (la app no puede mandarla: firma siempre que el demonio lo exige; sale a mano, como en
// pruebas/lab/sin-firma.spec.ts): el demonio la niega con su texto, y el nodo queda igual, por su hash y
// en el lector. Con npm run test:navegador:oidc; una vez (Chromium): no depende del navegador.
// Puede fallar: con firmaObligatoria en false (el demonio sin require_signed_content_ops), el demonio
// acepta la edición sin firma y la prueba cae (comprobado el 21/12/2026 sobre 0.14.326).
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { origenLector } from "../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  KB_LECTOR,
  PAGINAS_LECTOR,
} from "../../../desarrollo/demonio-lector.ts";
import { idClienteKb } from "../../../src/demonio/kb.ts";
import { epocaDe } from "../../../src/editor/proveedor.ts";
import { editar } from "../editar.ts";
import {
  abrirWs,
  anadirAlCuerpo,
  cuerpoDe,
  estadoNodo,
  hashEstado,
  NEGATIVA_SIN_FIRMA,
  pedirWs,
} from "../ws-a-mano.ts";
import { montarEntornoServidor, type EntornoServidor } from "./entorno-servidor.ts";
import { entrarComo } from "./flujos/sesion.ts";

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });
test.describe.configure({ mode: "default", timeout: 300_000 });

const ORIGEN = origenLector();
const PAGINA = PAGINAS_LECTOR.otra;
let entorno: EntornoServidor | undefined;
let huella: string | undefined;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  entorno = await montarEntornoServidor({
    origen: ORIGEN,
    topeSesionS: 600,
    firmar: [KB_LECTOR],
    firmaObligatoria: true,
  });
});
test.afterAll(async () => {
  if (entorno !== undefined) {
    if (huella !== undefined)
      await entorno.demonio
        .cli(["kb", "member", "remove", "--kb-id", KB_LECTOR, "--member", huella])
        .catch(() => undefined);
    await desvincular(entorno.demonio, await cuentaLector("usuario1")).catch(() => undefined);
  }
  await entorno?.cerrar();
});

function elDemonio() {
  if (entorno === undefined) throw new Error("el demonio no arrancó");
  return entorno.demonio;
}

/** usuario1 entra, crea su clave, el operador le da el alta de editora, y queda editando PAGINA. */
async function prepararEditora(page: Page, context: BrowserContext): Promise<string> {
  await entrarComo(page, context, "usuario1", ORIGEN);
  await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/clave`);
  await page.getByRole("button", { name: "Create my key", exact: true }).click();
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "esperando", {
    timeout: 30_000,
  });
  const h = (await page.locator("#clave-huella").textContent())?.trim() ?? "";
  expect(h).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
  huella = h;
  await elDemonio().cli([
    "kb",
    "member",
    "add",
    "--kb-id",
    KB_LECTOR,
    "--member",
    h,
    "--role",
    "editor",
  ]);
  await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/nodo/${encodeURIComponent(PAGINA.id)}`);
  await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
    timeout: 60_000,
  });
  await editar(page);
  return h;
}

/** Lo que el lector (lo que tiene el demonio) da de la página. */
async function enElLector(page: Page): Promise<string> {
  const r = await page.context().request.get(`${ORIGEN}/kb/${KB_LECTOR}/${PAGINA.id}`);
  return r.ok() ? await r.text() : "";
}

test("por /ws con el token vinculado, la edición firmada de una editora llega y la suya sin firma se niega, con el nodo igual", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "no depende del navegador: una vez basta");
  const h = await prepararEditora(page, context);

  // El control: por este camino, esta editora escribe (firmado, desde el editor).
  const firmada = `firmada-${Date.now().toString(36)}`;
  await page.locator("#vista .cm-content").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(` ${firmada}.`);
  await expect.poll(() => enElLector(page), { timeout: 30_000 }).toContain(firmada);

  // Lo mismo, sin firma, por el mismo ticket del servidor y /ws.
  const coleccion = await abrirWs(page, KB_LECTOR, true);
  if (coleccion === null) throw new Error("kb/join no dio el estado de la colección");
  // El id de cliente de esta sesión (el del editor): así la edición solo se distingue por la firma.
  const idCliente = idClienteKb(h, epocaDe(coleccion, h));
  const antes = await estadoNodo(page, KB_LECTOR, PAGINA.id);
  expect(cuerpoDe(antes)).toContain(firmada);
  const marca = `sin-firma-${Date.now().toString(36)}`;
  const r = await pedirWs(page, "kb/node_update", {
    kb_id: KB_LECTOR,
    node_id: PAGINA.id,
    update: anadirAlCuerpo(antes, marca, idCliente),
  });
  expect(r.result, "el demonio aceptó una edición sin firma").toBeUndefined();
  // Por su tipo (error.data.kind), y el texto de content_verify.rs con él.
  expect((r.error?.data as { kind?: unknown } | undefined)?.kind).toBe("signature_required");
  expect(String(r.error?.message)).toMatch(NEGATIVA_SIN_FIRMA);

  const despues = await estadoNodo(page, KB_LECTOR, PAGINA.id);
  expect(cuerpoDe(despues)).not.toContain(marca);
  expect(hashEstado(despues), "el nodo cambió").toBe(hashEstado(antes));
  expect(await enElLector(page)).not.toContain(marca);
});
