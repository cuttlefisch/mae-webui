// SPDX-License-Identifier: GPL-3.0-or-later
// La sesión del servidor del lector contra el authentik de desarrollo (ADR-0005, enmienda del
// 2026-11-21; npm run test:navegador:oidc): el servidor (desarrollo/bff.ts) es el cliente confidencial
// mae-web-lector-desarrollo, en https://127.0.0.1:<MAE_WEB_PUERTO_LECTOR>; authentik, en localhost, es
// otro sitio, como en un despliegue real. Lo que las pruebas unitarias no pueden ver (pruebas/unidad/
// bff-sesion.test.ts, contra un proveedor de mentira): que authentik de verdad acepta el secreto
// (client_secret_basic), el PKCE y la vuelta; que la cookie Strict llega pese a que la vuelta viene de
// otro sitio (la página que se refresca); que salir revoca de verdad; y las puertas de authentik.
//
// Y el lector (/kb/…), contra el demonio propio del lector (desarrollo/demonio-lector.ts: el sitio vivo
// de MAE, ADR-119 L1a, con su KB pequeña): usuario1, vinculada y lectora, ve las páginas, sus enlaces (por
// el enrutador del sitio, con Trusted Types), la portada, las etiquetas, las hojas y los guiones; sin
// vincular, o fuera del grupo del demonio (usuario3), la misma 404 nuestra.
// El servidor corre aparte (node desarrollo/bff.ts), con NODE_EXTRA_CA_CERTS: fetch solo lo lee al
// arrancar, y el certificado del demonio es nuevo en cada arranque.
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { akShell, CLIENTE_LECTOR, type Usuario } from "../../../desarrollo/authentik.ts";
import { origenLector } from "../../../desarrollo/bff.ts";
import {
  arrancarDemonioLector,
  cuentaLector,
  desvincular,
  ETIQUETA_LECTOR,
  KB_LECTOR,
  PAGINAS_LECTOR,
  TITULO_SITIO_LECTOR,
  vincular,
  type DemonioLector,
} from "../../../desarrollo/demonio-lector.ts";
import { RAIZ } from "../../../desarrollo/entorno.ts";
import { MENSAJE_SIN_SEGUNDO_FACTOR } from "../../../src/editor/oidc.ts";
import { CSP_DEMONIO } from "../../../src/servicio/bff/cabeceras.ts";
import { COOKIE_ENTRADA, COOKIE_SESION } from "../../../src/servicio/sesion/rutas.ts";
import { AUTHENTIK, irAEntrar, rellenarEntrada } from "./oidc-comun.ts";

// Cada prueba se prepara sola (vincula, desvincula, entra): una que falla no deja sin correr a las
// demás. De una en una lo hace la configuración (workers: 1 con OIDC), no el modo.
test.describe.configure({ mode: "default", timeout: 120_000 });
// El certificado del servidor es autofirmado, nuevo en cada arranque.
test.use({ ignoreHTTPSErrors: true });

const ORIGEN = origenLector();
let demonio: DemonioLector | undefined;
let servidor: ChildProcess | undefined;
/** El demonio del lector, ya arrancado (beforeAll). */
function elDemonio(): DemonioLector {
  if (demonio === undefined) throw new Error("el demonio del lector no arrancó");
  return demonio;
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  demonio = await arrancarDemonioLector();
  servidor = spawn(process.execPath, ["desarrollo/bff.ts"], {
    cwd: RAIZ,
    env: { ...process.env, NODE_EXTRA_CA_CERTS: demonio.ca },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const h = servidor;
  await new Promise<void>((bien, mal) => {
    h.once("exit", (c) => {
      mal(new Error(`el servidor del lector salió (${String(c)})`));
    });
    if (!h.stdout) {
      mal(new Error("sin salida del servidor"));
      return;
    }
    createInterface({ input: h.stdout }).on("line", (l) => {
      if (l.startsWith("lector: ")) bien();
    });
  });
});
test.afterAll(async () => {
  // Si el arranque falló a medias, lo que haya; sin tapar el error del arranque.
  const h = servidor;
  if (h && h.exitCode === null) {
    await new Promise<void>((bien) => {
      h.once("exit", () => {
        bien();
      });
      h.kill("SIGTERM");
    });
  }
  await demonio?.cerrar();
});

/**
 * Las renovaciones (refresh tokens) de `u` en el cliente del lector, por su id, y si siguen vivas (sin
 * revocar). Se comparan las de antes con las de después por su id: contar todas fallaba, porque
 * authentik borra de vez en cuando las caducadas de otras vueltas (su base se conserva entre vueltas),
 * y una podía irse entre las dos cuentas (29/11: 97 en vez de 98).
 */
async function renovaciones(u: Usuario): Promise<{ id: string; viva: boolean }[]> {
  const r = await akShell(
    [
      "import json",
      "from authentik.providers.oauth2.models import RefreshToken",
      `q = RefreshToken.objects.filter(user__username='${u}', provider__client_id='${CLIENTE_LECTOR}')`,
      "print('renovaciones=' + json.dumps([[str(t.pk), not t.revoked] for t in q]))",
      "",
    ].join("\n"),
  );
  const m = /renovaciones=(\[.*\])/.exec(r);
  if (!m) throw new Error("ak shell no dijo cuáles");
  return (JSON.parse(m[1] ?? "[]") as [string, boolean][]).map(([id, viva]) => ({ id, viva }));
}

/** Las vivas de ahora que no estaban antes (`antes`: sus ids). */
async function nuevasVivas(u: Usuario, antes: ReadonlySet<string>): Promise<string[]> {
  return (await renovaciones(u)).filter((t) => t.viva && !antes.has(t.id)).map((t) => t.id);
}

/** Un token (un JWT) en un texto: el navegador no tiene que ver ninguno. */
const JWT = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./;

/** Lo que el navegador recibe del servidor del lector (los cuerpos de texto), para buscar tokens. */
function recogerCuerpos(ctx: BrowserContext): string[] {
  const cuerpos: string[] = [];
  ctx.on("response", (r) => {
    if (!r.url().startsWith(`${ORIGEN}/`)) return;
    void r
      .text()
      .then((t) => cuerpos.push(t))
      .catch(() => undefined);
  });
  return cuerpos;
}

/** Entra en el lector como `u`: /_/ → /_/entrar → authentik → /_/vuelta → (refresco) → /_/. */
async function entrar(page: Page, u: Usuario): Promise<void> {
  await irAEntrar(page, ORIGEN);
  await expect(page).toHaveURL(new RegExp(`^${AUTHENTIK}/`), { timeout: 30_000 });
  await rellenarEntrada(page, u, true);
}

async function cookiesDelLector(ctx: BrowserContext) {
  return (await ctx.cookies(ORIGEN)).filter((c) => c.name.startsWith("__Host-mw-"));
}

test("usuario1 entra: la cookie es opaca, __Host-, HttpOnly, Secure y Strict; el navegador no ve ningún token", async ({
  page,
  context,
}) => {
  const cuerpos = recogerCuerpos(context);
  await entrar(page, "usuario1");
  // La vuelta viene de otro sitio (authentik, en localhost): la página que se refresca lleva adentro
  // con la cookie Strict, y /_/ dice quién es.
  await expect(page).toHaveURL(`${ORIGEN}/_/`, { timeout: 30_000 });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Tu sesión");
  await expect(page.getByText("Usuario 1 (pruebas)")).toBeVisible();
  const cookies = await cookiesDelLector(context);
  expect(cookies.map((c) => c.name)).toEqual([COOKIE_SESION]);
  const [c] = cookies;
  expect(c?.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect({
    httpOnly: c?.httpOnly,
    secure: c?.secure,
    sameSite: c?.sameSite,
    path: c?.path,
    domain: c?.domain,
  }).toEqual({ httpOnly: true, secure: true, sameSite: "Strict", path: "/", domain: "127.0.0.1" });
  // JavaScript de la página no la ve.
  expect(await page.evaluate(() => document.cookie)).toBe("");
  // Ningún token en lo que mandó el servidor, ni en la URL.
  expect(page.url()).not.toMatch(/code=|state=/);
  await expect.poll(() => cuerpos.length).toBeGreaterThan(0);
  for (const t of cuerpos) expect(JWT.test(t)).toBe(false);
});

test("salir revoca la renovación en authentik, cierra su sesión, y la cookie de antes ya no vale", async ({
  page,
  context,
}) => {
  const antes = new Set((await renovaciones("usuario1")).map((t) => t.id));
  await entrar(page, "usuario1");
  await expect(page).toHaveURL(`${ORIGEN}/_/`, { timeout: 30_000 });
  // Entrar deja exactamente una renovación nueva, viva.
  const nueva = await nuevasVivas("usuario1", antes);
  expect(nueva).toHaveLength(1);
  const vieja = (await cookiesDelLector(context)).find((c) => c.name === COOKIE_SESION)?.value;
  expect(vieja).toBeDefined();

  await page.getByRole("button", { name: "Salir" }).click();
  // authentik cierra su sesión y vuelve al lector, que, sin sesión, lleva derecho a entrar otra vez:
  // el formulario del proveedor, con su sesión ya cerrada (pide el usuario de nuevo).
  await expect(page.locator('input[name="uidField"]').first()).toBeVisible({ timeout: 30_000 });
  expect(page.url().startsWith(`${ORIGEN}/`)).toBe(false);
  // Salir la revoca: ninguna renovación nueva sigue viva (ni la de esta sesión).
  expect(await nuevasVivas("usuario1", antes)).toEqual([]);
  expect((await cookiesDelLector(context)).map((c) => c.name)).not.toContain(COOKIE_SESION);

  // La cookie de antes, puesta a mano, ya no es una sesión: el servidor la borró.
  const r = await context.request.get(`${ORIGEN}/_/`, {
    headers: { Cookie: `${COOKIE_SESION}=${vieja ?? ""}` },
    maxRedirects: 0,
  });
  // Sin sesión: derecho a entrar, no la página de la sesión.
  expect(r.status()).toBe(302);
  expect(r.headers()["location"]).toBe("/_/entrar");
});

test("usuario2, fuera de grupo-prueba-editores, no pasa la puerta de authentik: no hay sesión", async ({
  page,
  context,
}) => {
  const vueltas: string[] = [];
  context.on("request", (r) => {
    if (r.url().startsWith(`${ORIGEN}/_/vuelta`)) vueltas.push(r.url());
  });
  await entrar(page, "usuario2");
  await expect(page.getByText(/permission denied|access denied|denied/i).first()).toBeVisible({
    timeout: 30_000,
  });
  expect(vueltas.filter((u) => new URL(u).searchParams.has("code"))).toEqual([]);
  expect((await cookiesDelLector(context)).map((c) => c.name)).not.toContain(COOKIE_SESION);
});

test("sin segundo factor (amr sin «mfa») no hay sesión: la vuelta lo dice y borra la entrada", async ({
  page,
  context,
}) => {
  // usuario1 entra en authentik por la entrada de pruebas sin segundo factor…
  await page.goto(`${AUTHENTIK}/if/flow/mae-web-pruebas-sin-segundo-factor/`);
  await rellenarEntrada(page, "usuario1", false);
  await expect(page).toHaveURL(/\/if\/user\//, { timeout: 30_000 });
  // …y después entra en el lector: authentik no pide nada más, y el token trae amr ["pwd"].
  await irAEntrar(page, ORIGEN);
  await expect(page).toHaveURL(new RegExp(`^${ORIGEN}/_/vuelta\\?`), { timeout: 30_000 });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("No se pudo entrar");
  await expect(page.getByText(MENSAJE_SIN_SEGUNDO_FACTOR)).toBeVisible();
  const nombres = (await cookiesDelLector(context)).map((c) => c.name);
  expect(nombres).not.toContain(COOKIE_SESION);
  expect(nombres).not.toContain(COOKIE_ENTRADA);
});

/** cuentaLector, una vez por usuario (ak shell tarda unos segundos). */
const cuentas = new Map<Usuario, Promise<{ iss: string; sub: string }>>();
function cuenta(u: Usuario): Promise<{ iss: string; sub: string }> {
  let c = cuentas.get(u);
  if (c === undefined) {
    c = cuentaLector(u);
    cuentas.set(u, c);
  }
  return c;
}

const pagina = (id: string) => `${ORIGEN}/kb/${KB_LECTOR}/${encodeURIComponent(id)}`;

/** La 404 nuestra (estado y cuerpo), la de una KB que no existe: la referencia de las negativas. */
async function noExiste(ctx: BrowserContext): Promise<string> {
  const r = await ctx.request.get(`${ORIGEN}/kb/no-existe/nada`, { maxRedirects: 0 });
  expect(r.status()).toBe(404);
  return r.text();
}

/** Entra con la cuenta vinculada y lectora (la página queda en /_/). */
async function lectoraDentro(page: Page): Promise<void> {
  await vincular(elDemonio(), await cuenta("usuario1"), elDemonio().lectora);
  await entrar(page, "usuario1");
  await expect(page).toHaveURL(`${ORIGEN}/_/`, { timeout: 30_000 });
}

test("sin sesión, una página del lector lleva a authentik y, al entrar, vuelve a ella (en la misma pestaña)", async ({
  page,
  context,
}) => {
  const { otra } = PAGINAS_LECTOR;
  await vincular(elDemonio(), await cuenta("usuario1"), elDemonio().lectora);
  await page.goto(pagina(otra.id));
  await expect(page).toHaveURL(new RegExp(`^${AUTHENTIK}/`), { timeout: 30_000 });
  await rellenarEntrada(page, "usuario1", true);
  await expect(page).toHaveURL(pagina(otra.id), { timeout: 30_000 });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(otra.titulo);
  expect(context.pages()).toEqual([page]);
});

test("usuario1, vinculada y lectora, ve las páginas: el título del sitio, los recursos, y el enlace sin recargar", async ({
  page,
  context,
}) => {
  const { portada, otra } = PAGINAS_LECTOR;
  await lectoraDentro(page);
  // Lo que el navegador diga de la CSP y de Trusted Types: con la CSP del demonio, nada.
  const avisos: string[] = [];
  page.on("console", (m) => {
    if (/Content Security Policy|TrustedHTML|Trusted Type/i.test(m.text())) avisos.push(m.text());
  });

  const r = await page.goto(pagina(portada.id));
  expect(r?.status()).toBe(200);
  expect(r?.headers()["cache-control"]).toBe("private, no-store");
  expect(r?.headers()["content-security-policy"]).toBe(CSP_DEMONIO);
  await expect(page).toHaveTitle(`${portada.titulo} \u2014 ${TITULO_SITIO_LECTOR}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(portada.titulo);
  await expect(page.locator("#mae-header > a")).toHaveAttribute("href", `/kb/${KB_LECTOR}/`);
  await expect(page.locator("#mae-header > a")).toHaveText(TITULO_SITIO_LECTOR);

  // Los cuatro recursos del sitio, por el servidor (inmutables), cada uno con su tipo.
  const recursos = await page
    .locator("head link[rel=stylesheet], head script[src]")
    .evaluateAll((es) => es.map((e) => e.getAttribute("href") ?? e.getAttribute("src") ?? ""));
  expect(recursos.map((u) => u.replace(/-[0-9a-f]{16}\./, "-<h>."))).toEqual([
    "/site-assets/prepaint-<h>.js",
    "/site-assets/palette-<h>.css",
    "/site-assets/base-<h>.css",
    "/site-assets/router-<h>.js",
  ]);
  for (const u of recursos) {
    const rr = await context.request.get(`${ORIGEN}${u}`, { maxRedirects: 0 });
    expect(rr.status(), u).toBe(200);
    expect(rr.headers()["content-type"], u).toBe(
      u.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8",
    );
  }

  // El enlace lleva a la otra página por el enrutador del sitio: el documento no se recarga (la marca
  // sigue), y la otra página tiene la portada entre las que la enlazan.
  await page.evaluate(() => {
    (window as unknown as { marca?: number }).marca = 1;
  });
  await page.locator("#mae-main").getByRole("link", { name: "la otra página" }).click();
  await expect(page).toHaveURL(pagina(otra.id));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(otra.titulo);
  await expect(
    page
      .getByRole("navigation", { name: "Enlaces a esta página" })
      .getByRole("link", { name: portada.titulo }),
  ).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { marca?: number }).marca)).toBe(1);
  expect(avisos).toEqual([]);
});

test("la portada de la KB, el índice de etiquetas y la página de la etiqueta", async ({ page }) => {
  const { portada, otra } = PAGINAS_LECTOR;
  await lectoraDentro(page);
  // /kb/<kb>/: la página que dice [oauth.site_home].
  const r = await page.goto(`${ORIGEN}/kb/${KB_LECTOR}/`);
  expect(r?.status()).toBe(200);
  expect(r?.headers()["content-security-policy"]).toBe(CSP_DEMONIO);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(portada.titulo);
  // El índice de etiquetas, con la de las dos páginas; y la de la etiqueta, con las dos.
  const ri = await page.goto(`${ORIGEN}/kb/${KB_LECTOR}/tags`);
  expect(ri?.status()).toBe(200);
  const etiqueta = page.locator(`#mae-main a[href="/kb/${KB_LECTOR}/tags/${ETIQUETA_LECTOR}"]`);
  await expect(etiqueta).toHaveCount(1);
  const re = await page.goto(`${ORIGEN}/kb/${KB_LECTOR}/tags/${ETIQUETA_LECTOR}`);
  expect(re?.status()).toBe(200);
  await expect(page.locator("#mae-main").getByRole("link", { name: portada.titulo })).toBeVisible();
  await expect(page.locator("#mae-main").getByRole("link", { name: otra.titulo })).toBeVisible();
  // El explorador (MAE #1007): su lista, por el servidor, como JSON; y el enrutador la pinta.
  const rx = await page.request.get(`${ORIGEN}/kb/${KB_LECTOR}/explorer.json`);
  expect(rx.status()).toBe(200);
  expect(rx.headers()["content-type"]).toBe("application/json; charset=utf-8");
  const lista = (await rx.json()) as { groups: { tag: string; pages: { title: string }[] }[] };
  expect(lista.groups.map((g) => [g.tag, g.pages.map((p) => p.title).sort()])).toEqual([
    [ETIQUETA_LECTOR, [otra.titulo, portada.titulo].sort()],
  ]);
  const explorador = page.locator("#mae-explorer");
  await expect(explorador).toBeVisible({ timeout: 15_000 });
  // Lleno con la lista (el grupo puede estar plegado: el enlace está, aunque no se vea).
  await expect(explorador.locator(`a[href="/kb/${KB_LECTOR}/${otra.id}"]`)).toHaveCount(1);
});

test("usuario1 sin vincular: su token vale, pero la página es la misma 404 que la de una KB que no existe", async ({
  page,
  context,
}) => {
  await vincular(elDemonio(), await cuenta("usuario1"), elDemonio().lectora);
  await entrar(page, "usuario1");
  await expect(page).toHaveURL(`${ORIGEN}/_/`, { timeout: 30_000 });
  const referencia = await noExiste(context);
  // El control (una ausencia que se da por buena tiene que poder fallar): vinculada, la misma
  // petición da la página. Si el lector no diera nada a nadie, la 404 de abajo no probaría nada.
  const antes = await context.request.get(pagina(PAGINAS_LECTOR.portada.id), { maxRedirects: 0 });
  expect(antes.status()).toBe(200);
  expect(await antes.text()).toContain(PAGINAS_LECTOR.portada.titulo);
  await desvincular(elDemonio(), await cuenta("usuario1"));
  const r = await context.request.get(pagina(PAGINAS_LECTOR.portada.id), { maxRedirects: 0 });
  expect(r.status()).toBe(404);
  expect(await r.text()).toBe(referencia);
  expect(await r.text()).not.toContain(PAGINAS_LECTOR.portada.titulo);
});

test("usuario3, vinculada pero fuera del grupo del demonio: la misma 404, no un fallo", async ({
  page,
  context,
}) => {
  await vincular(elDemonio(), await cuenta("usuario3"), elDemonio().lectora);
  await entrar(page, "usuario3");
  await expect(page).toHaveURL(`${ORIGEN}/_/`, { timeout: 30_000 });
  const referencia = await noExiste(context);
  const r = await context.request.get(pagina(PAGINAS_LECTOR.portada.id), { maxRedirects: 0 });
  expect(r.status()).toBe(404);
  expect(await r.text()).toBe(referencia);
});
