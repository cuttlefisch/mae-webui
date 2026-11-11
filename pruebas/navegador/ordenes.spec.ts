// SPDX-License-Identifier: GPL-3.0-or-later
// Las órdenes de formato (src/editor/ordenes-cm.ts) y la barra (src/editor/barra.ts), en
// un CodeMirror de verdad, en Chromium y Firefox: los atajos con las teclas de verdad (Ctrl, Alt,
// Mayús), la barra que no se lleva el foco ni la selección, y nada de eso con el modo quitado.
import { expect, test, type Page } from "@playwright/test";
import { abrir, type Pruebas } from "./comun";

type Global = { pruebas: Pruebas; ed: ReturnType<Pruebas["formato"]["montar"]> };

async function montar(page: Page, texto: string, inicial = true): Promise<void> {
  await abrir(page);
  await page.evaluate(
    ({ texto, inicial }) => {
      const g = globalThis as unknown as Global;
      g.ed = g.pruebas.formato.montar(texto, inicial);
    },
    { texto, inicial },
  );
  // Contesta el primer análisis con mae-org de verdad (los elementos que usa quitar un énfasis).
  if (inicial) await contestarUltimo(page);
}

const contestarUltimo = (page: Page) =>
  page.evaluate(async () => {
    const g = globalThis as unknown as Global;
    const p = g.ed.pedidos.at(-1);
    if (!p) throw new Error("sin pedidos");
    p.contestar(await g.pruebas.cliente.formato(p.texto));
  });

const seleccionar = (page: Page, desde: number, hasta: number) =>
  page.evaluate(
    ({ desde, hasta }) => {
      const g = globalThis as unknown as Global;
      g.ed.vista.focus();
      g.ed.vista.dispatch({ selection: { anchor: desde, head: hasta } });
    },
    { desde, hasta },
  );

const texto = (page: Page) =>
  page.evaluate(() => (globalThis as unknown as Global).ed.vista.state.doc.toString());

const seleccion = (page: Page) =>
  page.evaluate(() => {
    const r = (globalThis as unknown as Global).ed.vista.state.selection.main;
    return [r.from, r.to];
  });

test("órdenes: los atajos escriben el marcado org, con las teclas de verdad", async ({
  page,
}) => {
  await montar(page, "uno dos\nlinea\n");
  await seleccionar(page, 4, 7);
  await page.keyboard.press("Control+b");
  expect(await texto(page)).toBe("uno *dos*\nlinea\n");
  expect(await seleccion(page)).toEqual([5, 8]);
  await page.keyboard.press("Control+i");
  expect(await texto(page)).toBe("uno */dos/*\nlinea\n");
  await page.keyboard.press("Control+Alt+1");
  expect(await texto(page)).toBe("* uno */dos/*\nlinea\n");
  await page.keyboard.press("Control+Alt+0");
  expect(await texto(page)).toBe("uno */dos/*\nlinea\n");
  await seleccionar(page, 14, 14);
  await page.keyboard.press("Control+Shift+8");
  expect(await texto(page)).toBe("uno */dos/*\n- linea\n");
  await page.keyboard.press("Control+Shift+9");
  expect(await texto(page)).toBe("uno */dos/*\n- [ ] linea\n");
  await page.keyboard.press("Control+Shift+9");
  expect(await texto(page)).toBe("uno */dos/*\n- [X] linea\n");
});

test("órdenes: Ctrl+B dentro de una negrita la quita (con los tramos de mae-org)", async ({
  page,
}) => {
  await montar(page, "a *bold* b\n");
  await seleccionar(page, 5, 5);
  await page.keyboard.press("Control+b");
  expect(await texto(page)).toBe("a bold b\n");
});

test("órdenes: la barra aplica la orden sin quitarle el foco ni la selección al editor", async ({
  page,
}) => {
  await montar(page, "uno dos\n");
  await seleccionar(page, 4, 7);
  const negrita = page.locator("#orden-negrita");
  await expect(negrita).toHaveAttribute("title", "Negrita (Ctrl+B)");
  await expect(negrita).toHaveAttribute("aria-keyshortcuts", "Control+B");
  // El editor no pierde el foco ni un momento: en la página, perderlo retira el cursor de los demás
  // (presencia, nodo.sinFoco).
  await page.evaluate(() => {
    const g = globalThis as unknown as Global & { perdidas: number };
    g.perdidas = 0;
    g.ed.vista.contentDOM.addEventListener("blur", () => {
      g.perdidas++;
    });
  });
  await negrita.click();
  expect(await page.evaluate(() => (globalThis as unknown as { perdidas: number }).perdidas)).toBe(
    0,
  );
  expect(await texto(page)).toBe("uno *dos*\n");
  expect(await seleccion(page)).toEqual([5, 8]);
  expect(await page.evaluate(() => (globalThis as unknown as Global).ed.vista.hasFocus)).toBe(true);
  await page.locator("#orden-titulo-2").click();
  expect(await texto(page)).toBe("** uno *dos*\n");
});

test("órdenes: con el modo quitado, la barra no se ve y Ctrl+B no escribe nada", async ({
  page,
}) => {
  await montar(page, "uno dos\n", false);
  await expect(page.locator("#orden-negrita")).toBeHidden();
  await seleccionar(page, 4, 7);
  await page.keyboard.press("Control+b");
  expect(await texto(page)).toBe("uno dos\n");
});

test("órdenes: en solo lectura, los botones de la barra, desactivados", async ({
  page,
}) => {
  await montar(page, "uno dos\n");
  await page.evaluate(() => {
    (globalThis as unknown as Global).ed.barra.pintar(true, true);
  });
  await expect(page.locator("#orden-negrita")).toBeDisabled();
});
