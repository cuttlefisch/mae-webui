// SPDX-License-Identifier: GPL-3.0-or-later
// El aviso de una KB a la que no se tiene acceso (src/editor/no-access.ts), de punta a punta: con
// la configuración de producción, usuario1 entra por authentik, crea su clave, el operador le da el alta de
// editora y abre la página. El operador le da la baja (`mae-daemon kb member remove`) y usuario1 recarga.
// La KB del entorno deja pedir la entrada: kb/join no contesta not_member sino status «pending» (su
// entrada espera a que la acepten; la primera vuelta de esta prueba lo vio, 25/12). La página lo dice
// en palabras, con «Try again», y el estado de la conexión también. El operador le vuelve a dar el
// alta: «Try again» abre otra vez la KB, el aviso se va y la pestaña escribe. El aviso de not_member
// (una KB que no deja pedirla) es el mismo con otra frase: pestanas.test.ts.
// Lo que se para y cómo niega MAE lo que manda una sesión de antes de la baja lo prueba
// oidc-baja-editora.spec.ts; aquí, lo que ve quien vuelve a la KB después.
// Con npm run test:navegador:oidc; una vez (Chromium): no depende del navegador.
import { expect, test, type Page } from "@playwright/test";
import { origenLector } from "../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  KB_LECTOR,
  PAGINAS_LECTOR,
} from "../../../desarrollo/demonio-lector.ts";
import { NO_ACCESS } from "../../../src/editor/no-access.ts";
import { editar } from "../editar.ts";
import { montarEntornoServidor, type EntornoServidor } from "./entorno-servidor.ts";
import { entrarComo } from "./flujos/sesion.ts";

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });
test.describe.configure({ mode: "default", timeout: 300_000 });

const ORIGEN = origenLector();
const PAGINA = PAGINAS_LECTOR.otra;
const URL_PAGINA = `${ORIGEN}/_/editor/${KB_LECTOR}/nodo/${encodeURIComponent(PAGINA.id)}`;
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

const alta = (h: string) =>
  elDemonio().cli(["kb", "member", "add", "--kb-id", KB_LECTOR, "--member", h, "--role", "editor"]);

/** Teclea `texto` al final del editor de la página. */
async function teclear(page: Page, texto: string): Promise<void> {
  await page.locator("#vista .cm-content").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(texto);
}

/** Lo que el lector (lo que tiene el demonio) da de la página. */
async function enElLector(page: Page): Promise<string> {
  const r = await page.context().request.get(`${ORIGEN}/kb/${KB_LECTOR}/${PAGINA.id}`);
  return r.ok() ? await r.text() : "";
}

test("dada de baja, al volver a la KB: el aviso de la entrada que espera, con «Try again»; con el alta de nuevo, «Try again» la abre y escribe", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "no depende del navegador: una vez basta");
  const T = NO_ACCESS.en;
  const aviso = page.locator("#no-access-notice");
  const otraVez = aviso.getByRole("button", { name: T.retry, exact: true });

  // usuario1, editora con su clave: la página abierta, en línea, y sin aviso (el control).
  await entrarComo(page, context, "usuario1", ORIGEN);
  await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/clave`);
  await page.getByRole("button", { name: "Create my key", exact: true }).click();
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "esperando", {
    timeout: 30_000,
  });
  const h = (await page.locator("#clave-huella").textContent())?.trim() ?? "";
  expect(h).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
  huella = h;
  await alta(h);
  await page.goto(URL_PAGINA);
  await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
    timeout: 60_000,
  });
  await expect(aviso).toHaveCount(0);

  // La baja, leída de vuelta, y usuario1 vuelve a la KB.
  await elDemonio().cli(["kb", "member", "remove", "--kb-id", KB_LECTOR, "--member", h]);
  const lista = await elDemonio().cli(["kb", "member", "list", "--kb-id", KB_LECTOR]);
  expect(lista).not.toContain(h);
  await page.goto(URL_PAGINA);
  await expect(aviso).toBeVisible({ timeout: 60_000 });
  await expect(aviso).toHaveAttribute("role", "alert");
  await expect(aviso.locator("p")).toHaveText(T.pending);
  await expect(otraVez).toBeVisible();
  await expect(page.locator("#estado")).toContainText(T.pending);
  // Que no lo reintenta sola lo prueban las unitarias (proveedor-c.test.ts), sin reloj.

  // El alta de nuevo: «Try again» abre la KB, el aviso se va y lo que teclea llega al demonio.
  await alta(h);
  await otraVez.click();
  await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
    timeout: 60_000,
  });
  await expect(aviso).toHaveCount(0);
  await editar(page);
  const marca = `aviso-${Date.now().toString(36)}`;
  await teclear(page, ` ${marca}.`);
  await expect.poll(() => enElLector(page), { timeout: 30_000 }).toContain(marca);
});
