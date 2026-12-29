// SPDX-License-Identifier: GPL-3.0-or-later
// La columna de las páginas (la izquierda), abierta antes de usar lo que hay en ella. Se mira su estado,
// el aria-expanded de su pestaña (src/componentes/marco.ts: en pantalla ancha, si la columna no está
// plegada; en la estrecha, si el cajón está abierto), nunca si algo de dentro se ve ya. «New page» no se
// ve hasta que la app sabe que quien entra puede escribir (src/editor/app.ts, pintarNuevaPagina): mirarla
// al instante y pulsar la pestaña si no se ve plegaba una columna abierta, y el clic en «New page» se
// quedaba esperando (incidencia #72 de GitHub).
import { expect, type Locator, type Page } from "@playwright/test";

/** Abre la columna de las páginas si está plegada (o su cajón, si está cerrado), y espera a `dentro`. */
export async function abrirColumnaIzq(
  page: Page,
  dentro: Locator,
  timeout = 30_000,
): Promise<void> {
  const pestana = page.locator("#plegar-izq");
  // La pestaña se enseña al montar el marco, con su estado ya puesto.
  await expect(pestana).toBeVisible({ timeout });
  if ((await pestana.getAttribute("aria-expanded")) === "false") await pestana.click({ timeout });
  await expect(pestana).toHaveAttribute("aria-expanded", "true", { timeout });
  await expect(dentro).toBeVisible({ timeout });
}
