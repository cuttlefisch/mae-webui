// SPDX-License-Identifier: GPL-3.0-or-later
// Entrar en los flujos (ADR-0021): una vez por navegador y persona en cada fichero de flujos (el
// servidor de ese fichero guarda las sesiones en su memoria), y después la misma cookie. Así no se
// espera a un código TOTP nuevo en cada combinación (authentik no acepta dos veces el mismo).
import { expect, test, type BrowserContext, type Cookie, type Page } from "@playwright/test";
import { abrirColumnaIzq } from "../../columnas.ts";
import type { Usuario } from "../../../../desarrollo/authentik.ts";
import { AUTHENTIK, irAEntrar, rellenarEntrada } from "../oidc-comun.ts";

const sesiones = new Map<string, Cookie[]>();

/** Entra como `u` en `origen` (o pone la sesión de antes de este mismo fichero). */
export async function entrarComo(
  page: Page,
  context: BrowserContext,
  u: Usuario,
  origen: string,
): Promise<void> {
  const clave = `${test.info().project.name}:${u}`;
  const antes = sesiones.get(clave);
  if (antes !== undefined) {
    await context.addCookies(antes);
    return;
  }
  await irAEntrar(page, origen);
  await expect(page).toHaveURL(new RegExp(`^${AUTHENTIK}/`), { timeout: 30_000 });
  await rellenarEntrada(page, u, true);
  await expect(page).toHaveURL(`${origen}/_/`, { timeout: 30_000 });
  sesiones.set(clave, (await context.storageState()).cookies);
}

/**
 * Al índice de la KB como lo haría una persona: por la ruta de la cabecera; en el teléfono (sin
 * ruta), por el cajón de las páginas y el nombre de la KB.
 */
export async function irAlIndice(page: Page): Promise<void> {
  if (await page.locator("#ruta-kb").isVisible()) {
    await page.locator("#ruta-kb").click();
    return;
  }
  await abrirColumnaIzq(page, page.locator("#nombre-kb"));
  await page.locator("#nombre-kb").click();
}
