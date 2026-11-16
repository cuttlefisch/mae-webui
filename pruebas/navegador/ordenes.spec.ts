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

const ponerNodos = (page: Page, nodos: { id: string; titulo: string }[]) =>
  page.evaluate((nodos) => {
    const g = globalThis as unknown as Global;
    g.pruebas.formato.nodos.splice(0, Infinity, ...nodos);
  }, nodos);

const ID_APUNTES = "0f000000-0000-4000-8000-0000000000b2";
const ID_VIAJE = "0f000000-0000-4000-8000-0000000000c3";
const NODOS = [
  { id: "0f000000-0000-4000-8000-0000000000a1", titulo: "Receta de galletas" },
  { id: ID_APUNTES, titulo: "Apuntes: receta del pan" },
  { id: ID_VIAJE, titulo: "Viaje a Lisboa" },
];

test("enlace: Ctrl+K abre el buscador; se busca, se elige con las flechas e Intro, y el enlace envuelve lo seleccionado", async ({
  page,
}) => {
  await montar(page, "Ver esto ya\n");
  await ponerNodos(page, NODOS);
  await seleccionar(page, 4, 8);
  await page.keyboard.press("Control+k");
  const dialogo = page.getByRole("dialog", { name: "Enlazar a otra página" });
  await expect(dialogo).toBeVisible();
  const cuadro = dialogo.getByRole("combobox");
  await expect(cuadro).toBeFocused();
  await cuadro.fill("RECETA");
  await expect(dialogo.getByRole("option")).toHaveText([
    "Receta de galletas",
    "Apuntes: receta del pan",
  ]);
  await expect(dialogo.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  await expect(dialogo.getByRole("option").nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(cuadro).toHaveAttribute("aria-activedescendant", /-1$/);
  await page.keyboard.press("Enter");
  await expect(dialogo).toHaveCount(0);
  // El <dialog> avisa del cierre en otra tarea (Chromium): se espera al texto.
  await expect.poll(() => texto(page)).toBe(`Ver [[id:${ID_APUNTES}][esto]] ya\n`);
  expect(await page.evaluate(() => (globalThis as unknown as Global).ed.vista.hasFocus)).toBe(true);
});

/**
 * Como con la máquina cargada: el reloj de la página salta un segundo cada vez que el editor recibe
 * el foco. Al volver el foco al editor, Firefox pone la selección del DOM al principio del texto, y
 * CodeMirror solo lo deshace si lo lee en los 200 ms siguientes al foco (lo mide con Date.now): con
 * el salto, nunca. Así caía, de tarde en tarde, la prueba de Ctrl+K con la máquina cargada.
 */
const relojQueSaltaAlEnfocar = (page: Page) =>
  page.evaluate(() => {
    const g = globalThis as unknown as Global;
    const real = Date.now.bind(Date);
    let salto = 0;
    Date.now = () => real() + salto;
    // Detrás del de CodeMirror (puesto al crear la vista): él apunta la hora del foco sin el salto.
    g.ed.vista.contentDOM.addEventListener("focus", () => {
      salto += 1000;
    });
  });

/** Espera a que el buscador abierto se cierre y a que el editor haya hecho lo suyo con ello. */
const alCerrarse = async (page: Page, cerrar: () => Promise<void>) => {
  await page.evaluate(() => {
    const dialogo = document.querySelector("dialog");
    if (!dialogo) throw new Error("sin buscador");
    (globalThis as unknown as { cerrado: Promise<void> }).cerrado = new Promise((ok) => {
      dialogo.addEventListener("close", () => setTimeout(ok, 0));
    });
  });
  await cerrar();
  await page.evaluate(() => (globalThis as unknown as { cerrado: Promise<void> }).cerrado);
};

test("enlace: cuenta lo seleccionado al abrir el buscador, movido con lo escrito mientras, aunque el navegador mueva la selección del editor", async ({
  page,
}) => {
  await montar(page, "Ver esto ya\n");
  await ponerNodos(page, NODOS);
  await relojQueSaltaAlEnfocar(page);
  await seleccionar(page, 4, 8);
  const dialogo = page.getByRole("dialog", { name: "Enlazar a otra página" });
  const cuadro = dialogo.getByRole("combobox");
  // Sin elegir nada: el editor vuelve a lo seleccionado (Firefox lo dejaba al principio).
  await page.keyboard.press("Control+k");
  await expect(cuadro).toBeFocused();
  await alCerrarse(page, () => page.keyboard.press("Escape"));
  expect(await seleccion(page)).toEqual([4, 8]);
  expect(await texto(page)).toBe("Ver esto ya\n");
  // Eligiendo: mientras el buscador está abierto, otro escribe delante (la coedición) y algo mueve
  // la selección del editor (como Firefox al volver el foco, aquí en los dos navegadores). El enlace
  // envuelve lo que se seleccionó, donde esté ahora.
  await page.keyboard.press("Control+k");
  await expect(cuadro).toBeFocused();
  await page.evaluate(() => {
    const { vista } = (globalThis as unknown as Global).ed;
    vista.dispatch({ changes: { from: 0, insert: "» " } });
    vista.dispatch({ selection: { anchor: 0 } });
  });
  await cuadro.fill("apuntes");
  await expect(dialogo.getByRole("option")).toHaveText(["Apuntes: receta del pan"]);
  await alCerrarse(page, () => page.keyboard.press("Enter"));
  expect(await texto(page)).toBe(`» Ver [[id:${ID_APUNTES}][esto]] ya\n`);
  expect(await seleccion(page)).toEqual([55, 55]);
});

test("enlace: Escape cierra el buscador sin escribir nada; el botón de la barra también lo abre", async ({
  page,
}) => {
  await montar(page, "uno\n");
  await ponerNodos(page, NODOS);
  await seleccionar(page, 3, 3);
  await page.locator("#orden-enlace").click();
  const dialogo = page.getByRole("dialog", { name: "Enlazar a otra página" });
  await expect(dialogo).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialogo).toHaveCount(0);
  expect(await texto(page)).toBe("uno\n");
  // Otra vez, eligiendo con el ratón: sin selección, el título del nodo en el cursor.
  await page.locator("#orden-enlace").click();
  await dialogo.getByRole("option", { name: "Viaje a Lisboa" }).click();
  // El <dialog> avisa del cierre en otra tarea (Chromium): se espera al texto.
  await expect.poll(() => texto(page)).toBe(`uno[[id:${ID_VIAJE}][Viaje a Lisboa]]\n`);
});

test("enlace: con el modo quitado, Ctrl+K no abre el buscador", async ({ page }) => {
  await montar(page, "uno\n", false);
  await ponerNodos(page, NODOS);
  await seleccionar(page, 0, 3);
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await texto(page)).toBe("uno\n");
});

test("tablas: Tab va de celda en celda y alinea la tabla; desde la última, una fila; la barra inserta una tabla", async ({
  page,
}) => {
  await montar(page, "| a | b |\n|-\n| c | d |\nfin\n");
  await seleccionar(page, 3, 3);
  await page.keyboard.press("Tab");
  expect(await texto(page)).toBe("| a | b |\n|---+---|\n| c | d |\nfin\n");
  expect(await seleccion(page)).toEqual([6, 6]);
  await page.keyboard.press("Tab");
  expect(await seleccion(page)).toEqual([22, 22]);
  await page.keyboard.press("Shift+Tab");
  expect(await seleccion(page)).toEqual([6, 6]);
  await seleccionar(page, 27, 27);
  await page.keyboard.press("Tab");
  expect(await texto(page)).toBe("| a | b |\n|---+---|\n| c | d |\n|   |   |\nfin\n");
  // Fuera de la tabla, la barra pone una debajo de la línea.
  await seleccionar(page, 43, 43);
  await page.locator("#orden-tabla").click();
  expect(await texto(page)).toBe(
    "| a | b |\n|---+---|\n| c | d |\n|   |   |\nfin\n| Columna 1 | Columna 2 |\n|-----------+-----------|\n|           |           |\n",
  );
});
