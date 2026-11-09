// SPDX-License-Identifier: GPL-3.0-or-later
// El marco de la vista previa del editor (src/editor/vista-previa.ts), en Chromium y Firefox: lo que
// se pinta antes de que cargue no se pierde, y su sandbox, por sí solo (sin la CSP), no deja
// ejecutar nada. (Con la CSP y contra el demonio, en entorno/editor.spec.ts.)
import { expect, test } from "@playwright/test";
import { SANDBOX_MARCO } from "../../src/editor/vista-previa";
import { abrir, type Pruebas } from "./comun";

test("lo que se pinta antes de que el marco cargue se ve al cargar", async ({ page }) => {
  await abrir(page);
  const visto = await page.evaluate(async () => {
    const { pintorDeMarco } = (globalThis as unknown as { pruebas: Pruebas }).pruebas;
    const contenedor = document.createElement("div");
    document.body.append(contenedor);
    const pintor = pintorDeMarco(contenedor, document.createElement("div"));
    // Enseguida, antes de que el marco cargue su documento.
    pintor.pintar("<p id='primero'>primero</p>");
    const marco = contenedor.querySelector("iframe") as HTMLIFrameElement;
    await new Promise((ok) => {
      marco.addEventListener("load", ok, { once: true });
    });
    return marco.contentDocument?.getElementById("primero")?.textContent ?? "";
  });
  expect(visto).toBe("primero");
});

test("el sandbox del marco, sin la CSP, no deja ejecutar nada; un marco sin él, sí", async ({
  page,
}) => {
  await abrir(page);
  const ejecutados = await page.evaluate(async (sandbox) => {
    const probar = async (nombre: string, sb: string | undefined) => {
      const marco = document.createElement("iframe");
      if (sb !== undefined) marco.setAttribute("sandbox", sb);
      marco.srcdoc = "<!doctype html><html><body></body></html>";
      const cargado = new Promise((ok) => {
        marco.addEventListener("load", ok, { once: true });
      });
      document.body.append(marco);
      await cargado;
      const d = marco.contentDocument;
      if (!d) throw new Error("sin documento");
      d.body.innerHTML = `<img src="/no-existe-${nombre}.png" onerror="parent.document.body.dataset['${nombre}'] = '1'">`;
      const img = d.querySelector("img") as HTMLImageElement;
      await new Promise((ok) => {
        img.addEventListener("error", ok, { once: true });
        setTimeout(ok, 5000);
      });
      // El manejador del atributo corre antes que los que se añaden después: si iba a correr, ya.
      await new Promise((ok) => setTimeout(ok, 0));
    };
    await probar("control", undefined);
    await probar("sandbox", sandbox);
    return Object.fromEntries(Object.entries(document.body.dataset));
  }, SANDBOX_MARCO);
  expect(ejecutados["control"]).toBe("1");
  expect(ejecutados["sandbox"]).toBeUndefined();
});
