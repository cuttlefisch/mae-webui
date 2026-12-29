// SPDX-License-Identifier: GPL-3.0-or-later
// Quien se va pierde la escritura, leído de vuelta. Con la configuración de producción (el demonio
// niega lo que no va firmado; el editor firma en la KB), usuario1 y dora entran por authentik, crean cada
// una su clave y el operador les da el alta de editoras. usuario1 escribe (el control). El operador le da
// la baja como se hace en MAE: `mae-daemon kb member remove`. Desde ahí:
// - su pestaña, abierta, se para (MAE deja de mandarle la KB: session/doc_closed, y kb/join ya no la
//   admite) y el editor no deja escribir;
// - una edición mandada por su misma sesión de /ws (ticket y conexión de antes de la baja) se niega
//   con not_member: MAE mira el papel antes que la firma (la misma edición sin firma, antes de la
//   baja, se negaba con signature_required);
// - dora, otra miembro, lee el nodo igual que antes (su hash y el lector), y ella sí escribe.
// Lo que se cubre es la baja de la lista de miembros (quien se va deja
// de ser editora y lectora). No `member add --role viewer` (sigue leyendo; se negaría con
// role_forbidden) ni `kb set-writers --none` (de toda la KB, no de una persona: kb_read_only). Tampoco
// quitarla de un grupo de authentik (oidc-revocacion.spec.ts) ni desvincular su clave.
// Con npm run test:navegador:oidc; una vez (Chromium): no depende del navegador.
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { Usuario } from "../../../desarrollo/authentik.ts";
import { origenLector } from "../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  KB_LECTOR,
  PAGINAS_LECTOR,
} from "../../../desarrollo/demonio-lector.ts";
import { idClienteKb } from "../../../src/demonio/kb.ts";
import { NO_ACCESS } from "../../../src/editor/no-access.ts";
import { epocaDe } from "../../../src/editor/proveedor.ts";
import { editar } from "../editar.ts";
import {
  abrirWs,
  anadirAlCuerpo,
  cuerpoDe,
  estadoNodo,
  hashEstado,
  pedirWs,
} from "../ws-a-mano.ts";
import { montarEntornoServidor, type EntornoServidor } from "./entorno-servidor.ts";
import { entrarComo } from "./flujos/sesion.ts";

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });
test.describe.configure({ mode: "default", timeout: 300_000 });

const ORIGEN = origenLector();
const PAGINA = PAGINAS_LECTOR.otra;
let entorno: EntornoServidor | undefined;
const huellas: string[] = [];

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
    for (const h of huellas)
      await entorno.demonio
        .cli(["kb", "member", "remove", "--kb-id", KB_LECTOR, "--member", h])
        .catch(() => undefined);
    for (const u of ["usuario1", "dora"] as const)
      await desvincular(entorno.demonio, await cuentaLector(u)).catch(() => undefined);
  }
  await entorno?.cerrar();
});

function elDemonio() {
  if (entorno === undefined) throw new Error("el demonio no arrancó");
  return entorno.demonio;
}

/** Las filas de `kb member list` («papel huella», la dueña primero). */
async function miembros(): Promise<string[]> {
  const salida = await elDemonio().cli(["kb", "member", "list", "--kb-id", KB_LECTOR]);
  return salida
    .trim()
    .split("\n")
    .map((l) => l.trim().split(/\s+/).join(" "));
}

/**
 * `u` entra, crea su clave, el operador le da el alta de editora y queda editando PAGINA. Devuelve su
 * huella.
 */
async function prepararEditora(page: Page, context: BrowserContext, u: Usuario): Promise<string> {
  await entrarComo(page, context, u, ORIGEN);
  await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/clave`);
  await page.getByRole("button", { name: "Create my key", exact: true }).click();
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "esperando", {
    timeout: 30_000,
  });
  const h = (await page.locator("#clave-huella").textContent())?.trim() ?? "";
  expect(h).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
  huellas.push(h);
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

/** Lo que el lector (lo que tiene el demonio) da de la página a quien la mira. */
async function enElLector(page: Page): Promise<string> {
  const r = await page.context().request.get(`${ORIGEN}/kb/${KB_LECTOR}/${PAGINA.id}`);
  return r.ok() ? await r.text() : "";
}

/** Teclea `texto` al final del editor de la página. */
async function teclear(page: Page, texto: string): Promise<void> {
  await page.locator("#vista .cm-content").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(texto);
}

/** La respuesta de kb/node_update por la sesión de /ws abierta a mano en `page`: aplicado y kind. */
async function mandarEdicion(page: Page, update: string): Promise<[unknown, unknown]> {
  const r = await pedirWs(page, "kb/node_update", {
    kb_id: KB_LECTOR,
    node_id: PAGINA.id,
    update,
  });
  return [r.result, (r.error?.data as { kind?: unknown } | undefined)?.kind];
}

test("la editora dada de baja no escribe más (not_member), y otra miembro lee el nodo igual", async ({
  page,
  context,
  browser,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "no depende del navegador: una vez basta");
  const ctxDora = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const dora = await ctxDora.newPage();
    const huellaAna = await prepararEditora(page, context, "usuario1");
    const huellaDora = await prepararEditora(dora, ctxDora, "dora");
    expect(await miembros()).toContain(`editor ${huellaAna}`);

    // El control: usuario1 escribe desde el editor, y lo lee otra persona.
    const marca = `t9-${Date.now().toString(36)}`;
    await teclear(page, ` ${marca}-antes.`);
    await expect.poll(() => enElLector(dora), { timeout: 30_000 }).toContain(`${marca}-antes`);

    // Su sesión de /ws a mano, abierta mientras es miembro, y la de dora para leer.
    const coleccion = await abrirWs(page, KB_LECTOR, true);
    if (coleccion === null) throw new Error("kb/join no dio el estado de la colección");
    const idCliente = idClienteKb(huellaAna, epocaDe(coleccion, huellaAna));
    await abrirWs(dora, KB_LECTOR);
    const conElla = await estadoNodo(page, KB_LECTOR, PAGINA.id);
    expect(cuerpoDe(conElla)).toContain(`${marca}-antes`);
    // Antes de la baja, la edición sin firma se niega por la firma, no por quién es.
    expect(
      await mandarEdicion(page, anadirAlCuerpo(conElla, `${marca}-sin-firma`, idCliente)),
    ).toEqual([undefined, "signature_required"]);

    // La baja, y leída de vuelta: ya no está en la lista (dora sí).
    await elDemonio().cli(["kb", "member", "remove", "--kb-id", KB_LECTOR, "--member", huellaAna]);
    const despuesDeLaBaja = await miembros();
    expect(despuesDeLaBaja.filter((f) => f.includes(huellaAna))).toEqual([]);
    expect(despuesDeLaBaja).toContain(`editor ${huellaDora}`);
    const quieto = await estadoNodo(dora, KB_LECTOR, PAGINA.id);
    expect(cuerpoDe(quieto)).toContain(`${marca}-antes`);

    // Su pestaña se para, y el editor no toma lo que teclea.
    await expect(page.locator("#estado")).toHaveAttribute("data-estado", "bloqueado", {
      timeout: 60_000,
    });
    // MAE deja de mandarle la KB y la pestaña vuelve a unirse: esta KB deja pedir la entrada, así que
    // kb/join contesta «pending» y la pestaña lo dice (no-access.ts), con «Try again».
    await expect(page.locator("#estado")).toContainText(NO_ACCESS.en.pending);
    await expect(page.locator("#no-access-notice")).toContainText(NO_ACCESS.en.pending);
    await expect(page.locator("#modo")).toHaveAttribute("data-modo", "parado");
    await teclear(page, ` ${marca}-parada.`);
    await expect(page.locator("#vista .cm-content")).not.toContainText(`${marca}-parada`);

    // Y el demonio niega lo que llegue por su sesión de antes: por su tipo (error.data.kind).
    expect(
      await mandarEdicion(page, anadirAlCuerpo(quieto, `${marca}-despues`, idCliente)),
    ).toEqual([undefined, "not_member"]);

    // Leído de vuelta por otra miembro: el nodo, igual.
    const final = await estadoNodo(dora, KB_LECTOR, PAGINA.id);
    expect(hashEstado(final), "el nodo cambió").toBe(hashEstado(quieto));
    const leido = await enElLector(dora);
    expect(leido).toContain(`${marca}-antes`);
    expect(leido).not.toContain(`${marca}-parada`);
    expect(leido).not.toContain(`${marca}-despues`);

    // La KB sigue admitiendo escrituras: la negativa es de usuario1, no de la KB.
    await teclear(dora, ` ${marca}-de-dora.`);
    await expect.poll(() => enElLector(dora), { timeout: 30_000 }).toContain(`${marca}-de-dora`);
  } finally {
    await ctxDora.close();
  }
});
