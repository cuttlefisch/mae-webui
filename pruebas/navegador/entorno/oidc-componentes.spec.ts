// SPDX-License-Identifier: GPL-3.0-or-later
// Los componentes del operador a través del lector (MAE #1013, ADR-119 enmienda 4; npm run
// test:navegador:oidc): contra un demonio del lector propio, arrancado con sus componentes
// (desarrollo/demonio-lector.ts, componentesLector: copy-link y versions, del ejemplo de MAE), aparte
// del de oidc-lector.spec.ts, para que un componente que no carga (y para el arranque del demonio) no
// tire las demás pruebas del lector. usuario1, vinculada y lectora, ve en una página el marcado de los huecos
// de los componentes; sus recursos c-<32 cifras> (el guion y la hoja) llegan por el servidor con su tipo,
// y el guion corre (el botón de copy-link); la página que emite versions es una página, con sus
// cabeceras; un nombre que no existe es la 404 nuestra; y el navegador no dice nada de la CSP.
// El servidor corre aparte (node desarrollo/bff.ts), con NODE_EXTRA_CA_CERTS, como en oidc-lector.
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { origenLector } from "../../../desarrollo/bff.ts";
import {
  arrancarDemonioLector,
  cuentaLector,
  KB_LECTOR,
  PAGINA_COMPONENTE,
  PAGINAS_LECTOR,
  vincular,
  type DemonioLector,
} from "../../../desarrollo/demonio-lector.ts";
import { RAIZ } from "../../../desarrollo/entorno.ts";
import { CSP_DEMONIO } from "../../../src/servicio/bff/cabeceras.ts";
import { AUTHENTIK, irAEntrar, rellenarEntrada } from "./oidc-comun.ts";

// Cada prueba se prepara sola (vincula, desvincula, entra): una que falla no deja sin correr a las
// demás. De una en una lo hace la configuración (workers: 1 con OIDC), no el modo.
test.describe.configure({ mode: "default", timeout: 120_000 });
// El certificado del servidor es autofirmado, nuevo en cada arranque.
test.use({ ignoreHTTPSErrors: true });

const ORIGEN = origenLector();
let demonio: DemonioLector | undefined;
let servidor: ChildProcess | undefined;
function elDemonio(): DemonioLector {
  if (demonio === undefined) throw new Error("el demonio del lector no arrancó");
  return demonio;
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  demonio = await arrancarDemonioLector({ componentes: true });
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

/** Entra con la cuenta de usuario1, vinculada a la huella lectora (la página queda en /_/). */
async function lectoraDentro(page: Page): Promise<void> {
  await vincular(elDemonio(), await cuentaLector("usuario1"), elDemonio().lectora);
  await irAEntrar(page, ORIGEN);
  await expect(page).toHaveURL(new RegExp(`^${AUTHENTIK}/`), { timeout: 30_000 });
  await rellenarEntrada(page, "usuario1", true);
  await expect(page).toHaveURL(`${ORIGEN}/_/`, { timeout: 30_000 });
}

/**
 * Lo que el navegador diga de la CSP o de Trusted Types: los avisos de la consola y los
 * securitypolicyviolation de cada documento (un guion de inicio, que la CSP de la página no para).
 */
async function avisosDeCsp(page: Page): Promise<() => Promise<string[]>> {
  const consola: string[] = [];
  page.on("console", (m) => {
    if (/Content[- ]Security[- ]Policy|TrustedHTML|Trusted ?Type/i.test(m.text()))
      consola.push(m.text());
  });
  await page.addInitScript(() => {
    const w = window as unknown as { violacionesCsp: string[] };
    w.violacionesCsp = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      w.violacionesCsp.push(`${e.effectiveDirective} ${e.blockedURI}`);
    });
  });
  return async () => [
    ...consola,
    ...(await page.evaluate(
      () => (window as unknown as { violacionesCsp?: string[] }).violacionesCsp ?? [],
    )),
  ];
}

/** La 404 nuestra, la de una KB que no existe: la referencia de las negativas. */
async function noExiste(ctx: BrowserContext): Promise<string> {
  const r = await ctx.request.get(`${ORIGEN}/kb/no-existe/nada`, { maxRedirects: 0 });
  expect(r.status()).toBe(404);
  return r.text();
}

const SITIO = `${ORIGEN}/kb/${KB_LECTOR}/site`;

test("una página con los componentes: el marcado de sus huecos, sus recursos c-<hex> con su tipo, y el guion corre", async ({
  page,
  context,
}) => {
  await lectoraDentro(page);
  const avisos = await avisosDeCsp(page);
  const r = await page.goto(`${ORIGEN}/kb/${KB_LECTOR}/${PAGINAS_LECTOR.portada.id}`);
  expect(r?.status()).toBe(200);
  expect(r?.headers()["content-security-policy"]).toBe(CSP_DEMONIO);

  // versions, en el pie del panel izquierdo: la versión más nueva, con un enlace a su página.
  const pie = page.locator("#mae-left-footer .site-version-footer a");
  await expect(pie).toHaveText("Version 2.0");
  await expect(pie).toHaveAttribute("href", `/kb/${KB_LECTOR}/site/${PAGINA_COMPONENTE.nombre}`);
  // copy-link, en la cabecera: el enlace que escribe la plantilla, y el botón que pone su guion (que
  // solo existe si el guion llegó, como módulo, y se registró en el enrutador).
  const copiar = page.locator("#mae-header .site-copy-link");
  await expect(copiar.locator("a.site-copy-link-anchor")).toHaveAttribute(
    "href",
    `/kb/${KB_LECTOR}/${PAGINAS_LECTOR.portada.id}`,
  );
  await expect(copiar.getByRole("button", { name: "Copy link" })).toBeVisible({ timeout: 15_000 });
  await expect(copiar.locator("a.site-copy-link-anchor")).toBeHidden();

  // Sus recursos: una hoja (la comparten los dos) y un guion, por su huella de 32 cifras.
  const hojas = await page
    .locator('head link[rel=stylesheet][href^="/site-assets/c-"]')
    .evaluateAll((es) => es.map((e) => e.getAttribute("href") ?? ""));
  const guiones = await page
    .locator('head script[src^="/site-assets/c-"]')
    .evaluateAll((es) => es.map((e) => e.getAttribute("src") ?? ""));
  expect(hojas).toHaveLength(1);
  expect(guiones).toHaveLength(1);
  expect(hojas[0]).toMatch(/^\/site-assets\/c-[0-9a-f]{32}\.css$/);
  expect(guiones[0]).toMatch(/^\/site-assets\/c-[0-9a-f]{32}\.js$/);
  for (const u of [...hojas, ...guiones]) {
    const rr = await context.request.get(`${ORIGEN}${u}`, { maxRedirects: 0 });
    expect(rr.status(), u).toBe(200);
    expect(rr.headers()["content-type"], u).toBe(
      u.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8",
    );
    expect(rr.headers()["cache-control"], u).toBe("public, max-age=31536000, immutable");
    expect(rr.headers()["content-security-policy"], u).toBe(CSP_DEMONIO);
  }
  // La hoja, cargada en la página con sus reglas.
  const reglas = await page.evaluate(
    (href) =>
      [...document.styleSheets].find((s) => s.href === new URL(href, location.href).href)?.cssRules
        .length ?? -1,
    hojas[0] ?? "",
  );
  expect(reglas).toBeGreaterThan(0);
  expect(await avisos()).toEqual([]);
});

test("la página que emite un componente: /kb/<kb>/site/<nombre>, 200 con las cabeceras de una página; otro nombre, la 404 nuestra", async ({
  page,
  context,
}) => {
  await lectoraDentro(page);
  const avisos = await avisosDeCsp(page);
  const r = await page.goto(`${SITIO}/${PAGINA_COMPONENTE.nombre}`);
  expect(r?.status()).toBe(200);
  const h = r?.headers() ?? {};
  expect(h["content-type"]).toBe("text/html; charset=utf-8");
  expect(h["cache-control"]).toBe("private, no-store");
  expect(h["content-security-policy"]).toBe(CSP_DEMONIO);
  expect(h["x-content-type-options"]).toBe("nosniff");
  expect(h["referrer-policy"]).toBe("no-referrer");
  await expect(page.locator("#mae-main h1")).toHaveText(PAGINA_COMPONENTE.titulo);
  // Las versiones, de la más nueva a la más vieja, con el texto escapado.
  const versiones = page.locator("#mae-main ol.site-changes > li");
  await expect(versiones).toHaveCount(3);
  await expect(versiones.first()).toContainText("2.0");
  await expect(versiones.nth(1)).toContainText("New section on <review> & approval.");
  expect(await avisos()).toEqual([]);

  // Un nombre que ningún componente emite, y uno que no cabe (un espacio; «%2e%2e» no sirve aquí: el
  // analizador de URL lo quita antes de pedirlo): la misma 404 que una KB que no existe.
  const referencia = await noExiste(context);
  for (const nombre of ["no-existe", "a%20b"]) {
    const rr = await context.request.get(`${SITIO}/${nombre}`, { maxRedirects: 0 });
    expect(rr.status(), nombre).toBe(404);
    expect(await rr.text(), nombre).toBe(referencia);
  }
});
