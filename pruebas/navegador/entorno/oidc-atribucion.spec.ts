// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que se escribe en el navegador es de quien entró, de punta a punta, con la configuración de
// producción (el demonio niega lo que no va firmado: require_signed_content_ops; el editor firma en la KB:
// MAE_WEB_FIRMAR_KBS). usuario1 y dora, dos personas del grupo del demonio, entran por authentik, crean cada
// una su clave en su navegador (vinculada a su cuenta por prueba de posesión) y el operador les da el
// alta de editoras en la KB en vivo (`mae-daemon kb member add`, por el socket de operador), como en
// producción. Escriben por turnos: usuario1, dora, usuario1. MAE corta una versión cada vez que escribe alguien que no
// estaba en la sesión del nodo (ADR-116 D2 de MAE, el relevo): la que corta dora guarda lo de usuario1, y la
// que corta usuario1 después guarda lo de dora. El historial de cada una (kb/history.list, por su sesión)
// dice «tú» en la suya y la huella de la otra en la otra; y la tabla de vinculaciones del demonio
// (`binding list`) une cada huella a la cuenta (iss, sub) de quien entró. Con
// npm run test:navegador:oidc; una vez (Chromium): no depende del navegador.
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { origenLector } from "../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  filas,
  KB_LECTOR,
  PAGINAS_LECTOR,
} from "../../../desarrollo/demonio-lector.ts";
import type { Usuario } from "../../../desarrollo/authentik.ts";
import { HISTORY_TEXT } from "../../../src/editor/textos-historial.ts";
import { editar } from "../editar.ts";
import { montarEntornoServidor, type EntornoServidor } from "./entorno-servidor.ts";
import { entrarComo } from "./flujos/sesion.ts";

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });
// Cada prueba se prepara sola (vincula, desvincula, entra): una que falla no deja sin correr a las
// demás. De una en una lo hace la configuración (workers: 1 con OIDC), no el modo.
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

/** Lo que el historial enseña de una huella que no es la de quien mira (historial.ts, corta). */
const corta = (h: string) => `${h.slice(0, 15)}…`;
/** «tú» en el idioma que sea de la página. */
const TU = new RegExp(`^(?:${HISTORY_TEXT.es.you}|${HISTORY_TEXT.en.you})$`);

/**
 * `u` entra, crea su clave en este navegador (vinculada por prueba de posesión), el operador le da el
 * alta de editora en la KB, y queda en el editor de PAGINA, editando y en línea. Devuelve su huella.
 */
async function prepararEditora(page: Page, context: BrowserContext, u: Usuario): Promise<string> {
  await entrarComo(page, context, u, ORIGEN);
  await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/clave`);
  await page.getByRole("button", { name: "Create my key", exact: true }).click();
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "esperando", {
    timeout: 30_000,
  });
  const huella = (await page.locator("#clave-huella").textContent())?.trim() ?? "";
  expect(huella).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
  huellas.push(huella);
  await elDemonio().cli([
    "kb",
    "member",
    "add",
    "--kb-id",
    KB_LECTOR,
    "--member",
    huella,
    "--role",
    "editor",
  ]);
  await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/nodo/${encodeURIComponent(PAGINA.id)}`);
  await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
    timeout: 60_000,
  });
  await editar(page);
  return huella;
}

/** Escribe `texto` al final de la página y espera a que el lector (lo que tiene el demonio) lo tenga. */
async function escribir(page: Page, texto: string): Promise<void> {
  await page.locator("#vista .cm-content").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(texto);
  await expect
    .poll(
      async () => {
        const r = await page.context().request.get(`${ORIGEN}/kb/${KB_LECTOR}/${PAGINA.id}`);
        return r.ok() ? await r.text() : "";
      },
      { timeout: 30_000 },
    )
    .toContain(texto.trim());
}

/** Las versiones del historial de la página, de la más nueva a la más vieja: «quién» de cada una. */
async function quienes(page: Page): Promise<string[]> {
  // La sección se pide al abrirse (vista-historial.ts); se abre aquí, que la columna derecha puede
  // estar plegada a este ancho y lo que se mira es lo que dice, no cómo se despliega.
  await page.evaluate(() => {
    const s = document.querySelector<HTMLDetailsElement>("#seccion-historial");
    if (s === null) throw new Error("sin la sección del historial");
    s.open = true;
  });
  const filasHistorial = page.locator("#versiones > li");
  await expect.poll(() => filasHistorial.count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
  return filasHistorial.locator(".version-quien").allTextContents();
}

async function otroContexto(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({ ignoreHTTPSErrors: true });
}

test("cada edición del navegador queda como de quien entró, firmada, hasta la vinculación del demonio (iss, sub)", async ({
  page,
  context,
  browser,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "no depende del navegador: una vez basta");
  const ctxDora = await otroContexto(browser);
  const paginaDora = await ctxDora.newPage();
  try {
    const huellaAna = await prepararEditora(page, context, "usuario1");
    const huellaDora = await prepararEditora(paginaDora, ctxDora, "dora");
    expect(corta(huellaAna)).not.toBe(corta(huellaDora));

    // La tabla del demonio: cada huella, de la cuenta de quien la creó, vinculada por prueba de
    // posesión (la página de la clave), no por la CLI.
    const [usuario1, dora] = [await cuentaLector("usuario1"), await cuentaLector("dora")];
    expect(usuario1.sub).not.toBe(dora.sub);
    const tabla = await filas(elDemonio());
    for (const [c, h] of [
      [usuario1, huellaAna],
      [dora, huellaDora],
    ] as const)
      expect(
        tabla
          .filter((f) => f.issuer === c.iss && f.subject === c.sub)
          .map((f) => [f.fingerprint, f.bound_by]),
      ).toEqual([[h, "proof"]]);

    // Por turnos: cada relevo corta la versión de quien escribía antes.
    const marca = `d2-${Date.now().toString(36)}`;
    await escribir(page, ` ${marca} de usuario1.`);
    await escribir(paginaDora, ` ${marca} de dora.`);
    await escribir(page, ` ${marca} de usuario1 otra vez.`);

    // usuario1: la más nueva (cortada al volver usuario1) es de dora; la anterior (cortada al llegar dora), suya.
    const vistoPorAna = await quienes(page);
    expect(vistoPorAna[0]).toContain(corta(huellaDora));
    expect(vistoPorAna[0]).not.toMatch(TU);
    expect(vistoPorAna[1]).toMatch(TU);
    // dora, en su navegador y con su sesión: lo mismo, desde el otro lado.
    const vistoPorDora = await quienes(paginaDora);
    expect(vistoPorDora[0]).toMatch(TU);
    expect(vistoPorDora[1]).toContain(corta(huellaAna));
    expect(vistoPorDora[1]).not.toMatch(TU);
  } finally {
    await ctxDora.close();
  }
});
