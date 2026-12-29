// SPDX-License-Identifier: GPL-3.0-or-later
// La sesión termina con la página abierta (caducó, o el proveedor ya no la renueva): quien solo lee y
// no deja la pestaña lo ve, encima de lo que lee, con el botón para entrar y volver a la misma página.
// Antes lo decía solo la cabecera, y solo al volver a la pestaña: la página seguía ahí, parada y
// callada. La sesión se acaba en el servidor y el navegador sigue mandando su cookie de antes, como
// cuando caduca: cada petición vuelve con 401. El plazo (REFRESCO_KBS_MS, 5 min) no se espera: se
// adelanta el reloj de la página. Con npm run test:navegador:oidc, en los dos navegadores.
import { expect, test, type Page } from "@playwright/test";
import { GRUPO_DEMONIO } from "../../../desarrollo/authentik.ts";
import { origenLector } from "../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  KB_LECTOR,
  PAGINAS_LECTOR,
} from "../../../desarrollo/demonio-lector.ts";
import { REFRESCO_KBS_MS } from "../../../src/editor/sesion.ts";
import { CONTROLS_TEXT } from "../../../src/editor/textos-controles.ts";
import { montarEntornoServidor, type EntornoServidor } from "./entorno-servidor.ts";
import { AUTHENTIK, irAEntrar, rellenarEntrada } from "./oidc-comun.ts";

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });
test.describe.configure({ mode: "default", timeout: 240_000 });

const ORIGEN = origenLector();
const T = CONTROLS_TEXT.en.session;
const { portada, otra } = PAGINAS_LECTOR;
const PAGINA = `${ORIGEN}/_/editor/${KB_LECTOR}/nodo/${encodeURIComponent(portada.id)}`;
let entorno: EntornoServidor | undefined;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  entorno = await montarEntornoServidor({
    origen: ORIGEN,
    topeSesionS: 600,
    lectoresPorClaim: { [KB_LECTOR]: [GRUPO_DEMONIO] },
  });
  await entorno.demonio.cli(["kb", "set-writers", "--kb-id", KB_LECTOR, "--none"]);
  await desvincular(entorno.demonio, await cuentaLector("usuario1"));
});
test.afterAll(async () => {
  await entorno?.cerrar();
});

const aviso = (page: Page) => page.locator("#session-ended");
/** El título de la página que se lee (no el de las migas ni el del explorador). */
const titulo = (page: Page) => page.locator("#vista h1");
/** El enlace del texto de la portada, en el marco aislado donde va el cuerpo. */
const enlace = (page: Page) =>
  page.frameLocator("#vista-previa iframe").getByRole("link", { name: "la otra página" });

/** Entra como usuario1, que lee solo por su grupo, y abre la portada con el reloj de la página en la mano. */
async function leyendo(page: Page): Promise<void> {
  await irAEntrar(page, ORIGEN);
  await expect(page).toHaveURL(new RegExp(`^${AUTHENTIK}/`), { timeout: 30_000 });
  await rellenarEntrada(page, "usuario1", true);
  await expect(page).toHaveURL(`${ORIGEN}/_/`, { timeout: 30_000 });
  await page.clock.install();
  await page.goto(PAGINA);
  await expect(titulo(page)).toHaveText(portada.titulo, { timeout: 30_000 });
  await expect(enlace(page)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("#sesion")).toHaveAttribute("data-estado", "dentro");
  await expect(page.locator("#mis-kbs")).toHaveAttribute("data-estado", "lista");
}

/** Acaba la sesión en el servidor, y deja en el navegador la cookie de antes (como al caducar). */
async function acabarSesion(page: Page): Promise<void> {
  const ctx = page.context();
  const galletas = await ctx.cookies(ORIGEN);
  const yo = await ctx.request.get(`${ORIGEN}/_/yo`, { headers: { "X-Mae-Web": "1" } });
  expect(yo.status()).toBe(200);
  const { csrf } = (await yo.json()) as { csrf: string };
  const r = await ctx.request.post(`${ORIGEN}/_/salir`, {
    headers: { Origin: ORIGEN },
    form: { csrf },
  });
  expect(r.status()).toBe(200);
  await ctx.addCookies(galletas);
  const despues = await ctx.request.get(`${ORIGEN}/_/yo`, { headers: { "X-Mae-Web": "1" } });
  expect(despues.status()).toBe(401);
}

test("quien lee y no deja la pestaña: a la siguiente consulta sola de la página, el aviso con el camino para entrar, sin perder lo que leía; y entrar vuelve a la misma página, sin el aviso", async ({
  page,
}) => {
  await leyendo(page);
  const veces = async () => Number(await page.locator("#mis-kbs").getAttribute("data-veces"));
  // El control: con la sesión viva, la misma consulta ocurre (la cuenta sube) y no sale ningún aviso.
  const antes = await veces();
  await page.clock.fastForward(REFRESCO_KBS_MS);
  await expect.poll(veces).toBeGreaterThan(antes);
  await expect(aviso(page)).toHaveCount(0);

  await acabarSesion(page);
  // Nada aún: la página no ha preguntado (nadie ha vuelto a la pestaña ni ha tocado nada).
  await expect(aviso(page)).toHaveCount(0);
  await page.clock.fastForward(REFRESCO_KBS_MS);
  await expect(aviso(page)).toBeInViewport({ timeout: 15_000 });
  await expect(aviso(page)).toHaveAttribute("role", "alert");
  await expect(aviso(page)).toContainText(T.endedNotice.title);
  await expect(page.locator("#sesion")).toHaveAttribute("data-estado", "fuera");
  // Lo que leía sigue ahí.
  await expect(titulo(page)).toHaveText(portada.titulo);
  await expect(enlace(page)).toBeVisible();

  // Entrar: con la sesión del proveedor viva, vuelve sola a la misma página.
  await aviso(page).getByRole("button", { name: T.signIn, exact: true }).click();
  await expect(page.locator("#sesion")).toHaveAttribute("data-estado", "dentro", {
    timeout: 60_000,
  });
  await expect(page).toHaveURL(new RegExp(`/_/editor/${KB_LECTOR}/nodo/${portada.id}`));
  await expect(titulo(page)).toHaveText(portada.titulo);
  await expect(enlace(page)).toBeVisible();
  await expect(aviso(page)).toHaveCount(0);
});

test("quien sigue un enlace con la sesión ya terminada: el aviso en el acto, sin esperar a la consulta de cada 5 minutos", async ({
  page,
}) => {
  await leyendo(page);
  await acabarSesion(page);
  await expect(aviso(page)).toHaveCount(0);
  // El enlace del texto de la portada: la app lee la otra página por HTTPS, y vuelve sin sesión.
  await enlace(page).click();
  await expect(aviso(page)).toBeInViewport({ timeout: 15_000 });
  // No dio la página sin sesión.
  await expect(titulo(page).filter({ hasText: otra.titulo })).toHaveCount(0);
});
