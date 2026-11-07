// SPDX-License-Identifier: GPL-3.0-or-later
// La vista previa (Worker de mae-org en el navegador) y la página (composición en el servidor,
// aquí mae-org en Node) dan el mismo HTML para las mismas entradas.
import { expect, test } from "@playwright/test";
import { componer, type EntradaComposicion } from "../../src/mae-org/componer";
import { documentoSintetico } from "../comun/sinteticos";
import { abrir, maeOrgNode, type Pruebas } from "./comun";

test("vista previa y página dan el mismo HTML en 30 documentos sintéticos", async ({
  page,
}) => {
  await abrir(page);
  for (let semilla = 1; semilla <= 30; semilla++) {
    const entrada = documentoSintetico(semilla);
    const navegador = await page.evaluate(
      (e: EntradaComposicion) =>
        (globalThis as unknown as { pruebas: Pruebas }).pruebas.cliente.componer(e),
      entrada,
    );
    expect(navegador, `semilla ${String(semilla)}`).toEqual(componer(maeOrgNode, entrada));
  }
});
