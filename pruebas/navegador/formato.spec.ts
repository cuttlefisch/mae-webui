// SPDX-License-Identifier: GPL-3.0-or-later
// El formato a la vista (src/editor/formato-cm.ts) en un CodeMirror de verdad, en Chromium y
// Firefox, sin el demonio: el análisis lo pide solo con el modo puesto; lo que se escribe mientras
// mae-org analiza mueve su respuesta; la de antes de recargar no se pone; y lo oculto es atómico para el movimiento del cursor de
// CodeMirror. Lo de la página del editor (el botón, la copia, la coedición) está en
// entorno/editor.spec.ts.
import { expect, test, type Page } from "@playwright/test";
import { abrir, type Pruebas } from "./comun";

const TEXTO = "* Uno\nx *negrita* y\n";

/** Monta el editor de la página de pruebas (queda en globalThis.ed). */
async function montar(page: Page, inicial: boolean, texto = TEXTO): Promise<void> {
  await abrir(page);
  await page.evaluate(
    ({ texto, inicial }) => {
      const g = globalThis as unknown as { pruebas: Pruebas; ed: unknown };
      g.ed = g.pruebas.formato.montar(texto, inicial);
    },
    { texto, inicial },
  );
}

type Global = {
  pruebas: Pruebas;
  ed: ReturnType<Pruebas["formato"]["montar"]>;
};

/** Cuántos análisis se han pedido. */
const pedidos = (page: Page) =>
  page.evaluate(() => (globalThis as unknown as Global).ed.pedidos.length);

/** Contesta el análisis `i` con lo que da mae-org (el Worker) para el texto que se le pidió. */
const contestar = (page: Page, i: number) =>
  page.evaluate(async (i) => {
    const g = globalThis as unknown as Global;
    const p = g.ed.pedidos[i];
    if (!p) throw new Error(`no hay pedido ${String(i)}`);
    p.contestar(await g.pruebas.cliente.formato(p.texto));
  }, i);

const modo = (page: Page, puesto: boolean) =>
  page.evaluate((puesto) => {
    const g = globalThis as unknown as Global;
    g.ed.vista.dispatch({ effects: g.pruebas.formato.cambiarModo.of(puesto) });
  }, puesto);

const escribir = (page: Page, desde: number, texto: string) =>
  page.evaluate(
    ({ desde, texto }) => {
      (globalThis as unknown as Global).ed.vista.dispatch({
        changes: { from: desde, insert: texto },
      });
    },
    { desde, texto },
  );

const linea = (page: Page, n: number) => page.locator(".cm-content .cm-line").nth(n);

test("formato: con el modo quitado no se pide ningún análisis; al ponerlo, sí; al quitarlo, se deja de pedir", async ({
  page,
}) => {
  await montar(page, false);
  await escribir(page, TEXTO.length, "más ");
  expect(await pedidos(page)).toBe(0);
  await expect(linea(page, 1)).toHaveText("x *negrita* y");
  await modo(page, true);
  expect(await pedidos(page)).toBe(1);
  await contestar(page, 0);
  await expect(linea(page, 1)).toHaveText("x negrita y");
  await expect(linea(page, 0)).toHaveText("Uno");
  await modo(page, false);
  await expect(linea(page, 1)).toHaveText("x *negrita* y");
  await escribir(page, 0, "a");
  expect(await pedidos(page)).toBe(1);
});

test("formato: lo escrito mientras mae-org analiza mueve su respuesta, y se pide otra vez", async ({
  page,
}) => {
  await montar(page, true);
  expect(await pedidos(page)).toBe(1);
  // Antes de que llegue la respuesta, se escribe delante (con caracteres de varias unidades).
  await escribir(page, TEXTO.indexOf("x"), "ñ😀 ");
  await contestar(page, 0);
  // Lo oculto es lo de la respuesta, movido: las estrellas, no otros caracteres.
  await expect(linea(page, 1)).toHaveText("ñ😀 x negrita y");
  await expect(linea(page, 1).locator(".cm-fmt-negrita")).toHaveText("negrita");
  expect(await pedidos(page)).toBe(2);
});

test("formato: la respuesta pedida antes de recargar (un estado nuevo) no se pone", async ({
  page,
}) => {
  await montar(page, true);
  expect(await pedidos(page)).toBe(1);
  await page.evaluate(() => {
    (globalThis as unknown as Global).ed.recargar("otro *x* aquí\n");
  });
  expect(await pedidos(page)).toBe(2);
  // La de antes (del texto de antes) llega tarde: no oculta nada del texto nuevo.
  await contestar(page, 0);
  await expect(linea(page, 0)).toHaveText("otro *x* aquí");
  await contestar(page, 1);
  await expect(linea(page, 0)).toHaveText("otro x aquí");
});

test("formato: lo oculto es atómico para el cursor de CodeMirror; lo revelado, no", async ({
  page,
}) => {
  await montar(page, true);
  await contestar(page, 0);
  await expect(linea(page, 0)).toHaveText("Uno");
  // Con el cursor fuera de la línea del encabezado, un paso a la derecha desde su principio salta
  // lo oculto ("* "), en vez de pararse dentro.
  const paso = () =>
    page.evaluate(() => {
      const g = globalThis as unknown as Global;
      const sel = g.pruebas.formato.EditorSelection;
      return g.ed.vista.moveByChar(sel.cursor(0), true).head;
    });
  expect(await paso()).toBe(2);
  // Con el cursor en la línea, el marcado se ve y el paso es de un carácter.
  await page.evaluate(() => {
    (globalThis as unknown as Global).ed.vista.dispatch({ selection: { anchor: 3 } });
  });
  await expect(linea(page, 0)).toHaveText("* Uno");
  expect(await paso()).toBe(1);
});

test("formato: un enlace se ve con su descripción y su destino de título; una casilla se marca con un clic, escribe la «X» y no mueve el cursor", async ({
  page,
}) => {
  const texto = "Ver [[id:abc][la nota]] y\n- [ ] uno\n- [X] dos\nfin\n";
  await montar(page, true, texto);
  await contestar(page, 0);
  await expect(linea(page, 0)).toHaveText("Ver la nota y");
  await expect(page.locator(".cm-fmt-enlace")).toHaveAttribute("title", "id:abc");
  await expect(linea(page, 1).locator(".cm-fmt-vineta")).toHaveText("•");
  const casilla = linea(page, 1).locator("input.cm-fmt-casilla");
  await expect(casilla).not.toBeChecked();
  await expect(linea(page, 2).locator("input.cm-fmt-casilla")).toBeChecked();
  const lineaDelTexto = (n: number) =>
    page.evaluate((n) => (globalThis as unknown as Global).ed.vista.state.doc.line(n).text, n);
  const cursor = () =>
    page.evaluate(() => (globalThis as unknown as Global).ed.vista.state.selection.main.head);
  const antes = await pedidos(page);
  // El foco, en el editor: el clic en la casilla no se lo quita.
  await page.evaluate(() => {
    (globalThis as unknown as Global).ed.vista.focus();
  });
  const cursorAntes = await cursor();
  await casilla.click();
  expect(await page.evaluate(() => (globalThis as unknown as Global).ed.vista.hasFocus)).toBe(true);
  expect(await lineaDelTexto(2)).toBe("- [X] uno");
  // Sin esperar a otro análisis: lo que se dibuja se lee del texto.
  expect(await pedidos(page)).toBe(antes + 1);
  await expect(linea(page, 1).locator("input.cm-fmt-casilla")).toBeChecked();
  expect(await cursor()).toBe(cursorAntes);
  await linea(page, 1).locator("input.cm-fmt-casilla").click();
  expect(await lineaDelTexto(2)).toBe("- [ ] uno");
  await expect(linea(page, 1).locator("input.cm-fmt-casilla")).not.toBeChecked();
  // Con el cursor en su línea, el texto tal cual.
  await page.evaluate(() => {
    const g = globalThis as unknown as Global;
    g.ed.vista.dispatch({ selection: { anchor: g.ed.vista.state.doc.line(2).to } });
  });
  await expect(linea(page, 1)).toHaveText("- [ ] uno");
});

test("formato: en solo lectura, la casilla se ve desactivada y un clic no escribe", async ({
  page,
}) => {
  const texto = "- [ ] uno\nfin\n";
  await montar(page, true, texto);
  await contestar(page, 0);
  const casilla = linea(page, 0).locator("input.cm-fmt-casilla");
  await expect(casilla).toBeEnabled();
  await page.evaluate(() => {
    const g = globalThis as unknown as Global;
    const { EditorState, StateEffect } = g.pruebas.formato;
    g.ed.vista.dispatch({ effects: StateEffect.appendConfig.of(EditorState.readOnly.of(true)) });
  });
  await expect(casilla).toBeDisabled();
  await casilla.click({ force: true });
  expect(
    await page.evaluate(() => (globalThis as unknown as Global).ed.vista.state.doc.line(1).text),
  ).toBe("- [ ] uno");
});

/**
 * Una composición de IME de verdad (CDP, solo Chromium): primero la tecla muerta «´» como composición
 * en curso, después el carácter compuesto. Es lo que hace un teclado con tecla muerta o un IME.
 *
 * Lo que comprueba es que la composición escribe lo compuesto donde está el cursor, junto a lo que
 * se oculta, sin desordenar el texto (lo pedía el primer paso). No vigila cómo se revela el
 * marcado: con el marcado oculto siempre, la composición escribe igual (CodeMirror la lleva al
 * texto por su cuenta); eso lo vigilan las pruebas unitarias de formato-cm.
 */
async function componer(page: Page, enCurso: string, final: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: enCurso, selectionStart: 1, selectionEnd: 1 });
  await cdp.send("Input.insertText", { text: final });
  await cdp.detach();
}

const ponerCursor = (page: Page, en: number) =>
  page.evaluate((en) => {
    const g = globalThis as unknown as Global;
    g.ed.vista.focus();
    g.ed.vista.dispatch({ selection: { anchor: en } });
  }, en);

const textoDelEditor = (page: Page) =>
  page.evaluate(() => (globalThis as unknown as Global).ed.vista.state.doc.toString());

test("formato: una composición (tecla muerta o IME) junto a un marcador oculto escribe lo que se compone, sin tocar los marcadores", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "la composición de IME va por CDP, solo en Chromium");
  const texto = "* Título\nx *negrita* y [[id:a][enlace]] z\nfin\n";
  await montar(page, true, texto);
  await contestar(page, 0);
  // Dentro de la negrita, justo antes de su marcador de cierre (oculto hasta que llega el cursor).
  await ponerCursor(page, texto.indexOf("negrita") + "negrita".length);
  await componer(page, "´", "é");
  await expect.poll(() => textoDelEditor(page)).toBe(texto.replace("negrita*", "negritaé*"));
  // Justo detrás del marcador de cierre.
  let t = await textoDelEditor(page);
  await ponerCursor(page, t.indexOf("* y") + 1);
  await componer(page, "´", "á");
  await expect.poll(() => textoDelEditor(page)).toBe(t.replace("* y", "*á y"));
  // En un encabezado, tras sus estrellas (ocultas fuera de su línea).
  t = await textoDelEditor(page);
  await ponerCursor(page, 2);
  await componer(page, "~", "ñ");
  await expect.poll(() => textoDelEditor(page)).toBe(t.replace("* Título", "* ñTítulo"));
  // Junto a un enlace cuyos corchetes y destino se ocultan.
  t = await textoDelEditor(page);
  await ponerCursor(page, t.indexOf("]] z") + 2);
  await componer(page, "´", "ó");
  await expect.poll(() => textoDelEditor(page)).toBe(t.replace("]] z", "]]ó z"));
  // Con el cursor fuera, y otro análisis, todo vuelve a verse con su formato.
  await ponerCursor(page, (await textoDelEditor(page)).indexOf("fin"));
  await contestar(page, (await pedidos(page)) - 1);
  await expect(linea(page, 1)).toHaveText("x negritaéá y enlaceó z");
  await expect(linea(page, 0)).toHaveText("ñTítulo");
});

test("formato: las palabras clave y los cajones de propiedades no se ven (los bytes, iguales); lo que se escribe o se pega al principio del cuerpo tras un cajón va detrás de su :END:; lo que llega de otro, donde llega", async ({
  page,
}) => {
  const texto = "#+title: Nota\n* Uno\n:PROPERTIES:\n:ID: abc\n:END:\nCuerpo\n";
  const cajon = texto.indexOf(":PROPERTIES:");
  const tras = texto.indexOf("Cuerpo");
  const doc = () =>
    page.evaluate(() => (globalThis as unknown as Global).ed.vista.state.doc.toString());
  await montar(page, true, texto);
  await contestar(page, 0);
  const contenido = page.locator(".cm-content");
  await expect(contenido).toContainText("Cuerpo");
  await expect(contenido).not.toContainText("#+title");
  await expect(contenido).not.toContainText(":PROPERTIES:");
  await expect(contenido).not.toContainText(":ID:");
  expect(await doc()).toBe(texto);
  // Con el teclado, como una persona: el cursor al principio de «Cuerpo» (donde se ve el principio del
  // cuerpo) y una letra. Va detrás de :END:, no entre el encabezado y su cajón.
  await page.getByText("Cuerpo").click({ position: { x: 1, y: 5 } });
  await page.keyboard.press("Home");
  await page.keyboard.type("x");
  expect(await doc()).toBe(texto.slice(0, tras) + "x" + texto.slice(tras));
  // Pegado (sin el portapapeles: el mismo evento de quien edita) justo al principio del cajón: igual.
  await page.evaluate((desde) => {
    (globalThis as unknown as Global).ed.vista.dispatch({
      changes: { from: desde, insert: "p" },
      userEvent: "input.paste",
    });
  }, cajon);
  expect(await doc()).toBe(texto.slice(0, tras) + "px" + texto.slice(tras));
  // Un cambio de otro (sin evento de quien edita: la coedición) no se mueve.
  await escribir(page, cajon, "r");
  expect(await doc()).toBe(
    texto.slice(0, cajon) + "r" + texto.slice(cajon, tras) + "px" + texto.slice(tras),
  );
});
