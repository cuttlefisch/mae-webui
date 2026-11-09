// SPDX-License-Identifier: GPL-3.0-or-later
// Lo común de las pruebas de navegador: la página y mae-org en Node como referencia.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { expect, type Page } from "@playwright/test";
import type * as ModuloMaeOrg from "mae-org";
import type { ClienteMaeOrg } from "../../src/mae-org/cliente";
import type { pintorDeMarco } from "../../src/editor/vista-previa";

export interface Pruebas {
  cliente: ClienteMaeOrg;
  cargarAlterado(): Promise<string>;
  pintorDeMarco: typeof pintorDeMarco;
}

export async function abrir(page: Page): Promise<void> {
  await page.goto("/pruebas/navegador/pagina.html");
  await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
}

// En el proceso de Playwright no hay alias de Vite: el cargador se importa por su ruta.
const vendor = new URL("../../vendor/mae-org/", import.meta.url);
const modulo = (await import(
  pathToFileURL(new URL("mae-org.mjs", vendor).pathname).href
)) as typeof ModuloMaeOrg;
export const maeOrgNode = modulo.instantiate(readFileSync(new URL("mae_org_wasm.wasm", vendor)));
