// SPDX-License-Identifier: GPL-3.0-or-later
// Entrar en la instancia de pruebas con la cuenta de prueba (pruebas/lab/): lo comparten los flujos de la clave y
// los de la interfaz. Los secretos van a los campos sin `fill` (la salida de Playwright cuando algo falla
// repite lo que `fill` escribió) y nunca salen de aquí.
import type { Locator, Page } from "@playwright/test";
import { totpFresh, type LabConfig } from "./lab-env.ts";

/** Un campo de authentik (los suyos, no las copias ocultas para los gestores de contraseñas). */
export const field = (p: Page, name: string) =>
  p.locator(`input.pf-c-form-control[name="${name}"]`);
export const button = (p: Page, name: string) => p.getByRole("button", { name, exact: true });

/**
 * Pone un secreto en un campo sin `fill`: la salida de Playwright cuando algo falla repite lo que
 * `fill` escribió; el argumento de `evaluate`, no. El evento input, como al teclear.
 */
export async function fillSecret(target: Locator, value: string): Promise<void> {
  await target.evaluate((el, v) => {
    const input = el as HTMLInputElement;
    input.value = v;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, value);
}

export async function signIn(page: Page, cfg: LabConfig): Promise<void> {
  // /_/ sin sesión lleva derecho al proveedor (por /_/entrar).
  await page.goto(`${cfg.baseUrl}/_/`);
  await field(page, "uidField").fill(cfg.user);
  await field(page, "uidField").press("Enter");
  await fillSecret(field(page, "password"), cfg.password);
  await field(page, "password").press("Enter");
  const code = field(page, "code");
  // Nunca un paso ya usado: authentik lo cuenta como intento fallido (lab-env.ts, esperaTotp).
  await fillSecret(code, await totpFresh(cfg));
  await page.getByRole("button", { name: "Continue" }).click();
  // De vuelta en el sitio (a donde lleve tras entrar); la prueba va después a la KB de prueba, nunca a
  // otra.
  await page.waitForURL((u) => u.origin === cfg.baseUrl, { timeout: 30_000 });
}
