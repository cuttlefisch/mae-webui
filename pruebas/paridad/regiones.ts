// SPDX-License-Identifier: GPL-3.0-or-later
// Un landmark por su nombre, sin que el navegador calcule nombres accesibles. En el Firefox de
// Playwright, getByRole("navigation", { name }) sobre un <nav aria-labelledby="…"> y después
// cualquier getByRole dentro tumba la página («Page crashed»), con un HTML mínimo y válido (comprobado
// el 2026-11-22; Chromium, bien; con aria-label, bien). El motor de MAE nombra así sus regiones, así
// que aquí el nombre se lee del propio HTML: aria-label, o el texto del elemento al que apunta
// aria-labelledby (el primero, si apunta a varios). Solo lo visible, como getByRole.
import type { Locator, Page } from "@playwright/test";

export type PapelLandmark = "navigation" | "region" | "complementary";

const PAPEL: Record<PapelLandmark, string> = {
  navigation: "(self::nav or @role='navigation')",
  // Una <section> solo es una región si tiene nombre.
  region: "((self::section and (@aria-label or @aria-labelledby)) or @role='region')",
  complementary: "(self::aside or @role='complementary')",
};

/** Un literal de XPath 1.0 para cualquier texto (con comillas simples o dobles dentro). */
export function literalXpath(s: string): string {
  if (!s.includes("'")) return `'${s}'`;
  if (!s.includes('"')) return `"${s}"`;
  return `concat(${s
    .split("'")
    .map((p) => `'${p}'`)
    .join(`, "'", `)})`;
}

/** El landmark de alguno de `papeles` cuyo nombre es exactamente `nombre`. */
export function landmark(
  page: Page,
  nombre: string,
  papeles: readonly PapelLandmark[] = ["navigation", "region", "complementary"],
): Locator {
  const l = literalXpath(nombre);
  const papel = papeles.map((p) => PAPEL[p]).join(" or ");
  // aria-labelledby manda sobre aria-label (accname 1.2, 2B y 2C).
  const conNombre =
    `(@aria-labelledby and normalize-space(id(@aria-labelledby))=${l}) or ` +
    `(not(@aria-labelledby) and normalize-space(@aria-label)=${l})`;
  return page.locator(`xpath=//*[(${papel}) and (${conNombre})]`).filter({ visible: true });
}
