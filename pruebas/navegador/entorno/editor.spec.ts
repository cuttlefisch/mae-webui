// SPDX-License-Identifier: GPL-3.0-or-later
// El editor en un navegador de verdad (Chromium y Firefox), contra el demonio del entorno
// por C, por el mismo servidor de Vite (desarrollo/pasarela-c.ts): la página abre un nodo con
// el resaltado de mae-org; dos pestañas del mismo navegador (un solo SharedWorker) escriben a la
// vez y convergen con el demonio, y dos navegadores (editor-a y editor-b) también; lo que se
// escribe llega tal cual; sin conexión se sigue escribiendo, la página lo dice, y al volver llega
// aunque el rol haya cambiado mientras; el formato a la vista: se ve el formato, el marcado
// solo donde está el cursor, y el texto, la copia y la coedición son los del texto plano; y
// una KB que no cabe en el tope de salida del demonio (1011) dice por qué no se abre, sin bucle, y
// otra KB del mismo navegador sigue. Con npm run test:navegador:entorno (con su propio demonio).
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect as expectBase, test, type Page } from "@playwright/test";

// Contra el demonio de verdad, una conexión nueva puede tardar segundos (vite.config.ts): 30 s de
// plazo en cada espera, para que un fallo sea de la prueba y no del reloj.
const expect = expectBase.configure({ timeout: 30_000 });
test.setTimeout(120_000);
import * as Y from "yjs";
import { abrirComo, huellaEditor, puertoVite, type Editor } from "../../../desarrollo/entorno.ts";
import { componer } from "../../../src/mae-org/componer.ts";
import { mapaDeEnlaces } from "../../../src/mae-org/enlaces.ts";
import {
  CSP_MARCO,
  cspDelMarco,
  fuenteDeImagenes,
  SANDBOX_MARCO,
} from "../../../src/editor/vista-previa.ts";
import {
  guardadoHace,
  SE_GUARDARA,
  TODO_GUARDADO,
  textoDeModo,
} from "../../../src/editor/estado-conexion.ts";
import { maeOrgNode } from "../comun.ts";
import { LEFT_TEXT } from "../../../src/editor/textos-izquierda.ts";
import { REVISION_TEXT } from "../../../src/editor/textos-revision.ts";
import { botonEditar, editar, TEXTOS_PAGINA } from "../editar.ts";
import { dirControlDe } from "../../../desarrollo/pasarela-c.ts";
import {
  aplicarBase64,
  cuerpoDe,
  docColeccion,
  docNodo,
  estadoBase64,
  idClienteKb,
  type NodoSemilla,
  comprobarSembrados,
} from "../../../src/demonio/kb.ts";

const kb = `pagina-${randomBytes(4).toString("hex")}`;
const NODOS = [
  { id: "n1", titulo: "Uno", cuerpo: "* Título uno\nTexto con *negrita*.\n", creado: "0" },
  { id: "n2", titulo: "Dos", cuerpo: "* Dos\n", creado: "0" },
  { id: "n3", titulo: "Tres", cuerpo: "* Tres\n", creado: "0" },
  // Un documento con fin de línea \r\n y un \r suelto, como los que vienen de MAE.
  { id: "n4", titulo: "Cuatro", cuerpo: "* Cuatro\r\nUno \r dos 𝄞\r\n", creado: "0" },
];

/** El directorio de control de la pasarela de C del Vite de las pruebas (cortes y sesiones). */
const CONTROL = dirControlDe(puertoVite());

/** Cuántas sesiones con el demonio ha abierto `editor` en la KB (una por SharedWorker). */
function sesionesDe(editor: Editor, nombre: string): number {
  const f = join(CONTROL, "sesiones", `${nombre}@${editor}`);
  return existsSync(f) ? Number(readFileSync(f, "utf8")) : 0;
}

/** Se cae la red de una KB: la pasarela de C corta sus conexiones y no deja abrir otras. */
function cortar(nombre: string): Promise<() => Promise<void>> {
  const f = join(CONTROL, "cortes", nombre);
  mkdirSync(join(CONTROL, "cortes"), { recursive: true, mode: 0o700 });
  writeFileSync(f, "");
  return Promise.resolve(() => {
    rmSync(f, { force: true });
    return Promise.resolve();
  });
}

async function crearKb(
  nombre: string,
  nodos: readonly NodoSemilla[] = NODOS,
  extra: Record<string, (raiz: Y.Map<unknown>) => void> = {},
): Promise<void> {
  const a = await abrirComo("editor-a");
  try {
    const id = idClienteKb(huellaEditor("editor-a"), 0n);
    const compartida = await a.pedir("kb/share", {
      kb_id: nombre,
      name: nombre,
      creator: "editor-a",
      // La colección con otros títulos que los nodos: el que vale es el del documento del nodo (MAE,
      // 2026-11-09). El índice y la vista previa tienen que usar ese (el mismo que el lector).
      collection_state: estadoBase64(
        docColeccion(
          nombre,
          "editor-a",
          nodos.map((n) => ({ ...n, titulo: `Colección ${n.id}` })),
          id,
        ),
      ),
      nodes: nodos.map((n) => {
        const doc = docNodo(n, id);
        const poner = extra[n.id];
        if (poner)
          doc.transact(() => {
            poner(doc.getMap("node"));
          });
        return { id: n.id, state: estadoBase64(doc) };
      }),
    });
    await comprobarSembrados(
      (m, p) => a.pedir(m, p),
      nombre,
      nodos.map((n) => n.id),
      compartida,
    );
    await a.pedir("kb/add_member", {
      kb_id: nombre,
      member: huellaEditor("editor-b"),
      role: "editor",
      label: "editor-b",
    });
  } finally {
    a.cerrar();
  }
}

async function enElDemonio(nombre: string, nodo: string): Promise<string> {
  const c = await abrirComo("editor-a");
  try {
    const r = (await c.pedir("kb/node_fetch", { kb_id: nombre, node_id: nodo })) as {
      state: string;
    };
    const doc = new Y.Doc();
    aplicarBase64(doc, r.state);
    return cuerpoDe(doc);
  } finally {
    c.cerrar();
  }
}

/** Abre el nodo y pasa a editar (la página se abre leyendo); con `leer`, se queda leyendo. */
async function abrir(
  page: Page,
  editor: Editor,
  nombre: string,
  nodo: string,
  { leer = false }: { leer?: boolean } = {},
): Promise<void> {
  await page.goto(`/_/editor/${nombre}/nodo/${encodeURIComponent(nodo)}?editor=${editor}`);
  await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
  await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea");
  if (!leer) await editar(page);
  // Los campos de la página (fichas, marcas, propiedades) van en un grupo plegado de la columna
  // derecha (vista-derecha.ts): abierto, para las pruebas que los usan.
  await abrirPropiedades(page);
}

/** Abre el grupo plegado de los campos de la página (la columna derecha), si está cerrado. */
async function abrirPropiedades(page: Page): Promise<void> {
  const grupo = page.locator("#propiedades-pagina");
  if ((await grupo.getAttribute("open")) === null) await grupo.locator("[slot=summary]").click();
  await expect(grupo).toHaveAttribute("open", "");
}

async function tituloEnElDemonio(nombre: string, nodo: string): Promise<string> {
  const c = await abrirComo("editor-a");
  try {
    const r = (await c.pedir("kb/node_fetch", { kb_id: nombre, node_id: nodo })) as {
      state: string;
    };
    const doc = new Y.Doc();
    aplicarBase64(doc, r.state);
    return (doc.getMap("node").get("title") as Y.Text).toJSON();
  } finally {
    c.cerrar();
  }
}

/** El texto del editor de la página (del estado de CodeMirror, no del DOM). */
const textoDe = (page: Page) =>
  page.evaluate(() => {
    const g = globalThis as unknown as {
      editor: {
        vista: {
          state: { doc: { sliceString(a: number, b: number, s: string): string; length: number } };
        };
      };
    };
    const d = g.editor.vista.state.doc;
    return d.sliceString(0, d.length, "\n");
  });

/** Escribe al final del documento, como quien teclea. */
async function escribirAlFinal(page: Page, texto: string): Promise<void> {
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(texto);
}

test("abre un nodo con el resaltado de mae-org", async ({ page }, info) => {
  const nombre = `${kb}-${info.project.name}-e1`;
  await crearKb(nombre);
  await abrir(page, "editor-a", nombre, "n1");
  await expect(page.locator(".cm-content")).toContainText("Título uno");
  await expect(page.locator(".cm-content .org-headline-title").first()).toBeVisible();
  await expect(page.locator(".cm-content .org-bold").first()).toHaveText(/negrita/);
});

test("el resaltado sigue lo que se escribe", async ({ page }, info) => {
  const nombre = `${kb}-${info.project.name}-sigue`;
  await crearKb(nombre);
  await abrir(page, "editor-a", nombre, "n1");
  await expect(page.locator(".cm-content .org-bold").first()).toHaveText(/negrita/);
  await escribirAlFinal(page, "Y ahora *nuevo* también.");
  await expect(page.locator(".cm-content .org-bold", { hasText: "nuevo" })).toHaveCount(1);
});

test("dos pestañas del mismo navegador escriben a la vez y convergen con el demonio", async ({
  context,
}, info) => {
  const nombre = `${kb}-${info.project.name}-pestanas`;
  await crearKb(nombre);
  const [p1, p2] = [await context.newPage(), await context.newPage()];
  await abrir(p1, "editor-a", nombre, "n2");
  await abrir(p2, "editor-a", nombre, "n2");
  await Promise.all([escribirAlFinal(p1, "de la uno. "), escribirAlFinal(p2, "de la dos. ")]);
  await expect
    .poll(async () => {
      const [a, b, d] = [await textoDe(p1), await textoDe(p2), await enElDemonio(nombre, "n2")];
      return a === b && b === d && d.includes("de la uno. ") && d.includes("de la dos. ");
    })
    .toBe(true);
});

test("dos navegadores, editor-a y editor-b, escriben a la vez y convergen", async ({
  browser,
}, info) => {
  const nombre = `${kb}-${info.project.name}-navegadores`;
  await crearKb(nombre);
  const [ca, cb] = [await browser.newContext(), await browser.newContext()];
  try {
    const [pa, pb] = [await ca.newPage(), await cb.newPage()];
    await abrir(pa, "editor-a", nombre, "n3");
    await abrir(pb, "editor-b", nombre, "n3");
    await Promise.all([escribirAlFinal(pa, "A escribe. "), escribirAlFinal(pb, "B escribe. ")]);
    await expect
      .poll(async () => {
        const [a, b, d] = [await textoDe(pa), await textoDe(pb), await enElDemonio(nombre, "n3")];
        return a === b && b === d && d.includes("A escribe. ") && d.includes("B escribe. ");
      })
      .toBe(true);
  } finally {
    await ca.close();
    await cb.close();
  }
});

test("lo que se escribe o se pega llega tal cual, y los \\r que había siguen", async ({
  page,
  context,
  browserName,
}, info) => {
  const nombre = `${kb}-${info.project.name}-e3`;
  await crearKb(nombre);
  await abrir(page, "editor-a", nombre, "n4");
  // Teclear: el navegador convierte un \r tecleado en salto de línea antes de que CodeMirror lo vea,
  // y ninguna tecla escribe un \r suelto; lo que importa es que los \r que ya había no cambien.
  await escribirAlFinal(page, "más 𝄞 ");
  // Escribir dentro de la línea que lleva un \r suelto: el \r sigue donde estaba.
  await page.evaluate(() => {
    const g = globalThis as unknown as {
      editor: { vista: { state: { doc: { toString(): string } }; dispatch(s: unknown): void } };
    };
    const pos = g.editor.vista.state.doc.toString().indexOf("Uno ") + 4;
    g.editor.vista.dispatch({ selection: { anchor: pos } });
  });
  await page.keyboard.insertText("Y");
  // Pegar, con el portapapeles de verdad: CodeMirror lee lo pegado con el separador "\n", y el \r
  // se queda.
  if (browserName === "chromium") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  }
  await page.evaluate(() => navigator.clipboard.writeText("p\r\nq\r"));
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("ControlOrMeta+V");
  // Comparado como JSON: así un "\r" de más o de menos se ve en la diferencia.
  const esperado = JSON.stringify("* Cuatro\r\nUno Y\r dos 𝄞\r\nmás 𝄞 p\r\nq\r");
  await expect.poll(async () => JSON.stringify(await enElDemonio(nombre, "n4"))).toBe(esperado);
  expect(JSON.stringify(await textoDe(page))).toBe(esperado);
});

test("sin conexión se sigue escribiendo, la página lo dice, y al volver llega aunque el rol cambiara", async ({
  page,
}, info) => {
  const nombre = `${kb}-${info.project.name}-e5`;
  await crearKb(nombre);
  await abrir(page, "editor-b", nombre, "n2");
  // Se cae la red: la página lo dice, y se sigue escribiendo.
  const volver = await cortar(nombre);
  await expect(page.locator("#estado")).toHaveAttribute("data-estado", "sin-conexion");
  await escribirAlFinal(page, " [sin red]");
  // Lo escrito espera, y se dice; irse ahora lo perdería (es la única pestaña): el navegador pregunta.
  await expect(page.locator("#estado")).toHaveText(SE_GUARDARA);
  await expect(page.locator("#estado")).toHaveAttribute("data-pendiente", "true");
  // Y se puede guardar una copia (el texto de ahora, con lo no mandado), en un fichero .org.
  const guardarCopia = page.getByRole("button", { name: TEXTOS_PAGINA.saveCopy });
  await expect(guardarCopia).toBeVisible();
  const bajada = page.waitForEvent("download");
  await guardarCopia.click();
  const copia = await bajada;
  expect(copia.suggestedFilename()).toBe("Dos.org");
  const ruta = await copia.path();
  expect(readFileSync(ruta, "utf8")).toContain("[sin red]");
  const preguntas: string[] = [];
  page.once("dialog", (d) => {
    preguntas.push(d.type());
    void d.dismiss();
  });
  await page.evaluate(() => {
    location.href = "about:blank";
  });
  await expect.poll(() => preguntas).toEqual(["beforeunload"]);
  // Mientras, la dueña cambia su rol (dos épocas nuevas): lo no enviado ya no pasaría la valla tal cual.
  for (const role of ["viewer", "editor"]) {
    const a = await abrirComo("editor-a");
    try {
      await a.pedir("kb/add_member", {
        kb_id: nombre,
        member: huellaEditor("editor-b"),
        role,
        label: "editor-b",
      });
    } finally {
      a.cerrar();
    }
  }
  expect(await enElDemonio(nombre, "n2")).toBe("* Dos\n");
  // Vuelve la red: llega, reautorizado con la época nueva.
  await volver();
  await expect.poll(() => enElDemonio(nombre, "n2")).toBe("* Dos\n [sin red]");
  await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea");
  expect(await textoDe(page)).toBe("* Dos\n [sin red]");
  // Todo guardado: irse ya no pregunta nada; la copia ya no hace falta; y se dice cuándo se guardó.
  await expect(page.locator("#estado")).toHaveText(TODO_GUARDADO);
  await expect(guardarCopia).toBeHidden();
  await expect(page.locator("#guardado")).toHaveText(guardadoHace(0));
  page.once("dialog", (d) => {
    preguntas.push(d.type());
    void d.dismiss();
  });
  await page.goto("about:blank");
  expect(preguntas).toEqual(["beforeunload"]);
});

test("cada editor ve el cursor y la selección del otro, con su nombre", async ({
  browser,
}, info) => {
  const nombre = `${kb}-${info.project.name}-presencia`;
  await crearKb(nombre);
  const [ca, cb] = [await browser.newContext(), await browser.newContext()];
  try {
    const [pa, pb] = [await ca.newPage(), await cb.newPage()];
    await abrir(pa, "editor-a", nombre, "n1");
    await abrir(pb, "editor-b", nombre, "n1");
    // B se pone al principio y selecciona tres caracteres.
    await pb.locator(".cm-content").click();
    await pb.keyboard.press("ControlOrMeta+Home");
    for (let i = 0; i < 3; i++) await pb.keyboard.press("Shift+ArrowRight");
    // A ve su cursor, con la etiqueta de su identidad, y lo que tiene seleccionado.
    const cursor = pa.locator('.cm-presencia-cursor[data-nombre="editor-b"]');
    await expect(cursor).toHaveCount(1);
    // La selección puede quedar en varios trozos (el resaltado parte el texto): juntos, "* T".
    await expect
      .poll(async () => (await pa.locator(".cm-presencia-seleccion").allTextContents()).join(""))
      .toBe("* T");
    // Y B no ve el suyo.
    await expect(pb.locator(".cm-presencia-cursor")).toHaveCount(0);
    // Quién más está en la página, en una línea, en cada una.
    await expect(pa.locator("#presentes")).toHaveText(TEXTOS_PAGINA.present("editor-b"));
    // B escribe: su cursor sigue donde escribe, también para A (el texto de antes de él, en A).
    await pb.keyboard.press("ArrowRight");
    await pb.keyboard.insertText("¡");
    const antesDelCursor = () =>
      pa.evaluate(() => {
        const el = document.querySelector('.cm-presencia-cursor[data-nombre="editor-b"]');
        const contenido = document.querySelector(".cm-content");
        if (!el || !contenido) return undefined;
        const r = document.createRange();
        r.setStart(contenido, 0);
        r.setEndBefore(el);
        return r.toString();
      });
    await expect.poll(antesDelCursor).toBe("* T¡");
  } finally {
    await ca.close();
    await cb.close();
  }
});

test("el índice lista los nodos con su título, abre cada uno en el editor y se pone al día", async ({
  page,
}, info) => {
  const nombre = `${kb}-${info.project.name}-indice`;
  await crearKb(nombre);
  await page.goto(`/_/editor/${nombre}/?editor=editor-a`);
  await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
  await expect(page.locator("#nodos [data-nodo] a")).toHaveText(["Cuatro", "Dos", "Tres", "Uno"]);
  // El centro del índice, las mismas, con el filtro de la columna (el único; en el teléfono, el centro
  // es la única lista a la vista).
  const centro = page.locator("#indice-paginas li a");
  await expect(centro).toHaveText(["Cuatro", "Dos", "Tres", "Uno"]);
  await page.locator("#filtro input").fill("tres");
  await expect(centro).toHaveText(["Tres"]);
  await expect(page.locator("#nodos [data-nodo] a")).toHaveText(["Tres"]);
  await page.locator("#filtro input").fill("zzz");
  await expect(centro).toHaveCount(0);
  await expect(page.locator("#indice-aviso")).toHaveText(LEFT_TEXT.en.noMatch);
  await expect(page.locator("#aviso")).toHaveText(LEFT_TEXT.en.noMatch);
  await page.locator("#filtro input").fill("");
  await expect(centro).toHaveCount(4);
  // Abre "Dos" en el editor, desde el centro.
  await centro.filter({ hasText: "Dos" }).click();
  await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
  await expect(page).toHaveURL(new RegExp(`/_/editor/${nombre}/nodo/n2\\?editor=editor-a$`));
  await editar(page);
  await expect(page.locator(".cm-content")).toContainText("* Dos");
  // Y vuelve al índice.
  await page.locator("#al-indice").click();
  await expect(page.locator("#nodos [data-nodo] a")).toHaveCount(4);
  // El índice y el editor, a la vez en dos pestañas, son un SharedWorker: una sesión con el demonio.
  const otra = await page.context().newPage();
  const antes = sesionesDe("editor-b", nombre);
  await otra.goto(`/_/editor/${nombre}/?editor=editor-b`);
  await expect(otra.locator("#nodos [data-nodo] a")).toHaveCount(4);
  const editorB = await page.context().newPage();
  await editorB.goto(`/_/editor/${nombre}/nodo/n1?editor=editor-b`);
  await expect(editorB.locator("body[data-listo='1']")).toHaveCount(1);
  await expect(editorB.locator("#estado")).toHaveAttribute("data-estado", "en-linea");
  expect(sesionesDe("editor-b", nombre) - antes).toBe(1);
  await editorB.close();
  await otra.close();
  // Con «Tres» abierto en otra pestaña, la dueña lo quita de la KB: desaparece del índice sin recargar,
  // y la pestaña que lo tenía abierto lo dice en palabras, con la vuelta al índice.
  const tres = await page.context().newPage();
  await tres.goto(`/_/editor/${nombre}/nodo/n3?editor=editor-a`);
  await expect(tres.locator("body[data-listo='1']")).toHaveCount(1);
  await editar(tres);
  await expect(tres.locator(".cm-content")).toContainText("* Tres");
  const a = await abrirComo("editor-a");
  try {
    await a.pedir("kb/collection_node_remove", { kb_id: nombre, node_id: "n3" });
  } finally {
    a.cerrar();
  }
  await expect(page.locator("#nodos [data-nodo] a")).toHaveText(["Cuatro", "Dos", "Uno"]);
  await expect(page.locator("#indice-paginas li a")).toHaveText(["Cuatro", "Dos", "Uno"]);
  const retirada = textoDeModo({ soloLectura: false, parado: { motivo: "retirado", mensaje: "" } });
  await expect(tres.locator("#modo")).toHaveAttribute("data-modo", "parado");
  await expect(tres.locator("#modo")).toContainText(retirada ?? "");
  await tres.locator("#modo").getByRole("link", { name: TEXTOS_PAGINA.backToIndex }).click();
  await expect(tres).toHaveURL(new RegExp(`/_/editor/${nombre}/\\?editor=editor-a$`));
  await expect(tres.locator("#nodos [data-nodo] a")).toHaveText(["Cuatro", "Dos", "Uno"]);
  await tres.close();
});

test("moverse entre las vistas de una KB en una pestaña no recarga la página ni abre otra sesión con el demonio (ADR-0020); atrás y adelante, tampoco", async ({
  page,
}, info) => {
  const nombre = `${kb}-${info.project.name}-rutas`;
  await crearKb(nombre);
  await page.goto(`/_/editor/${nombre}/?editor=editor-a`);
  await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
  await expect(page.locator("#nodos [data-nodo] a")).toHaveCount(4);
  // Una marca en la página: si algo recarga, se pierde.
  await page.evaluate(() => {
    (globalThis as unknown as { marcaRutas: number }).marcaRutas = 1;
  });
  const marca = () =>
    page.evaluate(() => (globalThis as unknown as { marcaRutas?: number }).marcaRutas);
  const sesiones = sesionesDe("editor-a", nombre);
  expect(sesiones).toBe(1);
  const irA = async (titulo: string, texto: string, id: string) => {
    await page.locator("#nodos [data-nodo] a", { hasText: titulo }).click();
    await expect(page).toHaveURL(new RegExp(`/_/editor/${nombre}/nodo/${id}\\?editor=editor-a$`));
    await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
    // Cada página se abre leyendo (su dirección no lleva ?modo=editar): a editar.
    await editar(page);
    await expect(page.locator("#vista .cm-content")).toContainText(texto);
    await expect(page.locator(`#nodos [data-nodo='${id}'] a`)).toHaveAttribute(
      "aria-current",
      "page",
    );
  };
  await irA("Dos", "* Dos", "n2");
  await page.locator("#al-indice").click();
  await expect(page).toHaveURL(new RegExp(`/_/editor/${nombre}/\\?editor=editor-a$`));
  await expect(page.locator("#indice-resumen")).toHaveText(LEFT_TEXT.en.indexSummary(4, 0));
  await irA("Tres", "* Tres", "n3");
  await page.locator("#a-revision").click();
  await expect(page).toHaveURL(new RegExp(`/_/editor/${nombre}/revisiones\\?editor=editor-a$`));
  await expect(page.locator("#revision h1")).toHaveText(REVISION_TEXT.en.page.title);
  // Atrás: el nodo de antes; adelante: la revisión.
  await page.goBack();
  await expect(page.locator("#vista .cm-content")).toContainText("* Tres");
  await page.goForward();
  await expect(page.locator("#revision h1")).toHaveText(REVISION_TEXT.en.page.title);
  expect(await marca()).toBe(1);
  expect(sesionesDe("editor-a", nombre)).toBe(sesiones);
  // Lo que se escribe en un nodo al que se vuelve llega al demonio (la vista nueva, con el mismo
  // SharedWorker, está viva).
  await page.goBack();
  await expect(page.locator("#vista .cm-content")).toContainText("* Tres");
  await expect(page.locator("#vista .cm-content")).toBeVisible();
  await page.locator("#vista .cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" otra vez");
  await expect.poll(() => enElDemonio(nombre, "n3")).toContain("otra vez");
  expect(await marca()).toBe(1);
  expect(sesionesDe("editor-a", nombre)).toBe(sesiones);
});

/**
 * El HTML del cuerpo del marco de la vista previa, y `html` leído por el mismo analizador. Sin los
 * botones de plegar que la página pone en cada apartado (vista-previa.ts; son de la página, no de lo
 * compuesto) y sin apartados plegados: lo demás, tal cual.
 */
const vistaPreviaY = (page: Page, html: string) =>
  page.evaluate((h) => {
    const marco = document.querySelector("#vista-previa iframe") as HTMLIFrameElement;
    const otro = document.implementation.createHTMLDocument("");
    otro.body.innerHTML = h;
    const visto = marco.contentDocument?.body.cloneNode(true) as HTMLElement | undefined;
    for (const b of visto?.querySelectorAll("button.plegar") ?? []) b.remove();
    return {
      visto: visto?.innerHTML ?? "",
      plegados: visto?.querySelectorAll("[data-plegada]").length ?? -1,
      esperado: otro.body.innerHTML,
    };
  }, html);

test("lectura primero: la página se abre compuesta, con su título y su tiempo de lectura, sin editor ni barra; «Edit» los enseña y «Done» vuelve, sin perder lo escrito; el modo va en la dirección; los apartados se pliegan", async ({
  page,
}, info) => {
  const nombre = `${kb}-${info.project.name}-lectura`;
  await crearKb(nombre);
  const t = TEXTOS_PAGINA;
  await abrir(page, "editor-a", nombre, "n1", { leer: true });
  const marco = page.frameLocator("#vista-previa iframe");
  // Leyendo: la página compuesta, el título del nodo (no el de la colección) y «1 min read».
  await expect(marco.locator("body")).toContainText("negrita");
  await expect(page.locator("#titulo-vista")).toHaveText("Uno");
  await expect(page.locator("#titulo-vista")).toBeVisible();
  await expect(page.locator("#tiempo-lectura")).toHaveText(t.readingTime(1));
  await expect(page.locator("#barra")).toBeHidden();
  await expect(page.locator(".cm-content")).toBeHidden();
  await expect(page.locator("#titulo")).toBeHidden();
  // El marco crece con la página: no se desplaza por dentro.
  const altos = await page.evaluate(() => {
    const m = document.querySelector("#vista-previa iframe") as HTMLIFrameElement;
    const d = m.contentDocument as Document;
    return { marco: m.clientHeight, documento: d.documentElement.scrollHeight };
  });
  expect(altos.marco).toBeGreaterThanOrEqual(altos.documento);
  // «Collapse all» pliega el apartado; otra vez, lo despliega.
  const plegar = page.locator("#vista").getByRole("button", { name: t.collapseAll });
  await plegar.click();
  await expect(marco.locator("section[data-plegada]")).toHaveCount(1);
  await expect(marco.locator("section p")).toBeHidden();
  await page.locator("#vista").getByRole("button", { name: t.expandAll }).click();
  await expect(marco.locator("section[data-plegada]")).toHaveCount(0);
  await expect(marco.locator("section p")).toBeVisible();
  // «Edit»: el editor (con el foco) y la barra; lo escrito llega a la página compuesta al volver.
  await botonEditar(page).click();
  await expect(page.locator("#barra")).toBeVisible();
  await expect(page.locator(".cm-content")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText("Sin perder nada.");
  await page.locator("#vista").getByRole("button", { name: t.done, exact: true }).click();
  await expect(page.locator("#barra")).toBeHidden();
  await expect(page.locator(".cm-content")).toBeHidden();
  await expect(marco.locator("body")).toContainText("Sin perder nada.");
  await botonEditar(page).click();
  await expect(page.locator(".cm-content")).toContainText("Sin perder nada.");
  await expect.poll(() => enElDemonio(nombre, "n1")).toContain("Sin perder nada.");
  // Editando, recargar sigue editando (la pestaña lo recuerda); otra pestaña se abre leyendo.
  await page.reload();
  await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
  await expect(page.locator(".cm-content")).toBeVisible();
  await expect(page.locator("#barra")).toBeVisible();
  const otra = await page.context().newPage();
  await abrir(otra, "editor-a", nombre, "n1", { leer: true });
  await expect(otra.locator(".cm-content")).toBeHidden();
  await expect(botonEditar(otra)).toBeVisible();
  await otra.close();
});

/**
 * En la página (antes que su código): dónde está «Edit» en el primer fotograma tras activarse (le
 * quitan disabled), en window.__editarAlActivarse: lo primero que se puede pulsar. Entonces aún no ha
 * llegado la página compuesta (tras ESPERA_VISTA_PREVIA y mae-org).
 */
const MEDIR_EDITAR_AL_ACTIVARSE = () => {
  const w = window as unknown as { __editarAlActivarse?: { x: number; y: number } };
  addEventListener("DOMContentLoaded", () => {
    const observador = new MutationObserver(() => {
      const b = document.querySelector("#editar-pagina");
      if (b === null || b.hasAttribute("disabled")) return;
      observador.disconnect();
      requestAnimationFrame(() => {
        const r = b.getBoundingClientRect();
        w.__editarAlActivarse = { x: Math.round(r.left), y: Math.round(r.top) };
      });
    });
    observador.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ["disabled"],
    });
  });
};

test("«Edit» no se mueve mientras la página termina de pintarse (issue 67): el tiempo de lectura llega después; antes lo bajaba, y un clic que bajaba sobre «Edit» subía en otra parte y no pasaba a editar", async ({
  browser,
}, info) => {
  const nombre = `${kb}-${info.project.name}-editar-quieto`;
  await crearKb(nombre);
  // A lo ancho y con las tres columnas a 1024 (el flujo 3). En el teléfono, aún no: allí las fechas de
  // MAE llegan después y pasan «Copy link» a otra línea, y «Edit» baja con ella.
  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 1024, height: 768 },
  ]) {
    const c = await browser.newContext({ viewport });
    try {
      await c.addInitScript(MEDIR_EDITAR_AL_ACTIVARSE);
      const page = await c.newPage();
      await page.goto(`/_/editor/${nombre}/nodo/n1?editor=editor-a`);
      await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
      // La página, compuesta: lo último que llega.
      await expect(page.locator("#vista-previa-estado")).toHaveAttribute("data-estado", "al-dia");
      await expect(page.locator("#tiempo-lectura")).toHaveText(TEXTOS_PAGINA.readingTime(1));
      const alActivarse = await page.evaluate(
        () => (window as unknown as { __editarAlActivarse?: unknown }).__editarAlActivarse,
      );
      const ahora = await page.locator("#editar-pagina").evaluate((b) => {
        const r = b.getBoundingClientRect();
        return { x: Math.round(r.left), y: Math.round(r.top) };
      });
      expect(alActivarse, `a ${String(viewport.width)} px`).toEqual(ahora);
    } finally {
      await c.close();
    }
  }
});

test("la vista previa es la página: el mismo HTML, tal cual, que mae-org en Node con el texto del demonio (con sus \\r) y el mapa de enlaces de la KB; sigue lo que se escribe", async ({
  page,
}, info) => {
  const nombre = `${kb}-${info.project.name}-vista-previa`;
  await crearKb(nombre);
  // n4: fin de línea \r\n y un \r suelto; la vista previa tiene que componer eso mismo.
  await abrir(page, "editor-a", nombre, "n4");
  // Editando, la vista previa, al lado solo si se pide (y se recuerda en este navegador).
  const ver = page.locator("#ver-vista-previa");
  await expect(page.locator("#panel-vista-previa")).toBeHidden();
  await ver.click();
  await expect(ver).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#panel-vista-previa")).toBeVisible();
  await page.reload();
  await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
  await expect(page.locator("#panel-vista-previa")).toBeVisible();
  const marco = page.frameLocator("#vista-previa iframe");
  const estado = page.locator("#vista-previa-estado");
  await expect(marco.locator("body")).toContainText("Cuatro");
  await escribirAlFinal(page, "Ver [[id:n2]] y *más*.");
  // El enlace es la dirección de la página en la app (la que sirve el servidor), sin consulta (la lista
  // cerrada de mae-org no la deja pasar); al ir, la de la vista (aquí, el editor de pruebas) va con ella.
  const aN2 = (id: string) => `/_/editor/${nombre}/nodo/${encodeURIComponent(id)}`;
  const enlaceN2 = marco.locator(`a[href="${aN2("n2")}"]`);
  const irAN2 = new RegExp(`${aN2("n2")}\\?editor=editor-a$`);
  await expect(enlaceN2).toHaveCount(1);
  await expect(estado).toHaveAttribute("data-estado", "al-dia");
  // El enlace dice el título del nodo, no el de la colección.
  await expect(enlaceN2).toHaveText("Dos");
  // El texto de referencia es el del demonio (el que leerá el almacén de lectura), no el del editor.
  await expect.poll(() => enElDemonio(nombre, "n4")).toContain("Ver [[id:n2]] y *más*.");
  const texto = await enElDemonio(nombre, "n4");
  expect(texto).toContain("\r\n");
  expect(texto).toContain(" \r ");
  const enlaces = mapaDeEnlaces(
    NODOS.map((n) => ({ id: n.id, titulo: n.titulo })),
    aN2,
  );
  const esperado = componer(maeOrgNode, { texto, enlaces }).html;
  // Lo último que recibió el marco, tal cual (no releído), es lo de mae-org en Node...
  const recibido = await page.evaluate(
    () =>
      (
        globalThis as unknown as { editor: { vistaPrevia: { html(): string | undefined } } }
      ).editor.vistaPrevia.html() ?? "",
  );
  expect(recibido).toBe(esperado);
  // ...y es lo que se ve.
  const { visto, plegados, esperado: releido } = await vistaPreviaY(page, recibido);
  expect(plegados).toBe(0);
  expect(visto).toBe(releido);
  // Con Ctrl, la página del nodo en otra pestaña, sin opener: la misma dirección, y se abre (hasta el
  // 8/12 el enlace era /n2, y en otra pestaña salía la página de «no existe»; esto solo miraba la URL).
  const [otra] = await Promise.all([
    page.context().waitForEvent("page"),
    enlaceN2.click({ modifiers: ["Control"] }),
  ]);
  await expect.poll(() => otra.url()).toMatch(irAN2);
  expect(await otra.evaluate(() => window.opener === null)).toBe(true);
  await expect(otra.locator("body[data-listo='1']")).toHaveCount(1);
  await expect(otra.frameLocator("#vista-previa iframe").locator("body")).toContainText("Dos");
  await otra.close();
  // Un clic, a la página del nodo en esta misma pestaña, sin recargar ni abrir otra: como un enlace
  // del explorador, y para leerla.
  const nuevas: Page[] = [];
  page.context().on("page", (p) => nuevas.push(p));
  await page.evaluate(() => {
    (globalThis as unknown as { sinRecargar?: boolean }).sinRecargar = true;
  });
  await enlaceN2.click();
  await expect(page).toHaveURL(irAN2);
  const marcoN2 = page.frameLocator("#vista-previa iframe");
  await expect(marcoN2.locator("body")).toContainText("Dos");
  await expect(marcoN2.locator("body")).not.toContainText("Cuatro");
  // Leyendo: el botón «Edit», no el editor.
  await expect(botonEditar(page)).toBeVisible();
  await expect(page.locator("#vista .cm-content")).toBeHidden();
  expect(
    await page.evaluate(() => (globalThis as unknown as { sinRecargar?: boolean }).sinRecargar),
  ).toBe(true);
  expect(nuevas).toEqual([]);
});

test("la vista previa sigue el texto cuando se recarga, y lo que escribe otro editor", async ({
  browser,
}, info) => {
  const nombre = `${kb}-${info.project.name}-vista-previa-sigue`;
  await crearKb(nombre);
  const [ca, cb] = [await browser.newContext(), await browser.newContext()];
  try {
    const [pa, pb] = [await ca.newPage(), await cb.newPage()];
    await abrir(pa, "editor-a", nombre, "n3");
    await abrir(pb, "editor-b", nombre, "n3");
    const marco = pa.frameLocator("#vista-previa iframe");
    await expect(marco.locator("body")).toContainText("Tres");
    await escribirAlFinal(pb, "Lo escribe B.");
    await expect(marco.locator("body")).toContainText("Lo escribe B.");
    // Un estado nuevo (recargar sustituye el estado de la vista): la vista previa es la del texto nuevo.
    await pa.evaluate(() => {
      const g = globalThis as unknown as { editor: { nodo: { recibir(m: unknown): void } } };
      g.editor.nodo.recibir({ t: "recargar", nodo: "n3", texto: "* Recargado\n", version: 0 });
    });
    await expect(marco.locator("body")).toContainText("Recargado");
    await expect(marco.locator("body")).not.toContainText("Lo escribe B.");
  } finally {
    await ca.close();
    await cb.close();
  }
});

test("el marco de la vista previa lleva el sandbox y la CSP (cada uno probado solo en ../vista-previa.spec.ts): lo que llega no se ejecuta, no pide nada ni se envía; un marco sin ellos, sí", async ({
  page,
}, info) => {
  const nombre = `${kb}-${info.project.name}-vista-previa-aislada`;
  await crearKb(nombre);
  await abrir(page, "editor-a", nombre, "n2");
  await expect(page.frameLocator("#vista-previa iframe").locator("body")).toContainText("Dos");
  // El marco de la página lleva el sandbox y la CSP que se prueban solos en ../vista-previa.spec.ts.
  await expect(page.locator("#vista-previa iframe")).toHaveAttribute("sandbox", SANDBOX_MARCO);
  const csp = await page.evaluate(
    () =>
      (document.querySelector("#vista-previa iframe") as HTMLIFrameElement).contentDocument
        ?.querySelector('meta[http-equiv="Content-Security-Policy"]')
        ?.getAttribute("content") ?? "",
  );
  // La de siempre, con img-src solo para los adjuntos de su KB (../vista-previa.spec.ts).
  expect(csp).toBe(cspDelMarco(fuenteDeImagenes(new URL(page.url()).origin, nombre)));
  expect(csp.startsWith(`${CSP_MARCO}; img-src `)).toBe(true);
  // Lo que sale de verdad, en todo el contexto (también lo que se abriera en otra pestaña): lo que
  // el servidor contesta (Chromium da "request" también para lo que la CSP para antes de la red).
  const pedidas: string[] = [];
  page.context().on("response", (r) => pedidas.push(new URL(r.url()).pathname));
  // Como si mae-org dejara pasar algo: una imagen (con un manejador) y un formulario que se envía.
  // El control, un marco sin sandbox ni CSP con lo mismo: prueba que esto sí pasaría.
  await page.evaluate(async () => {
    const cebo = (n: string) =>
      `<img src="/${n}-imagen.png" onerror="parent.document.body.dataset['${n}'] = 'ejecutado'">` +
      `<form action="/${n}-formulario" method="get"><button id="enviar">x</button></form>`;
    // La imagen primero (que acabe, o como mucho 2 s) y luego el formulario: enviarlo navega el
    // marco y cortaría la imagen.
    const enviar = async (d: Document | null | undefined, n: string) => {
      if (!d) throw new Error("sin documento");
      d.body.innerHTML = cebo(n);
      const img = d.querySelector("img") as HTMLImageElement;
      await new Promise((ok) => {
        img.addEventListener("error", ok, { once: true });
        img.addEventListener("load", ok, { once: true });
        setTimeout(ok, 2000);
      });
      (d.getElementById("enviar") as HTMLButtonElement).click();
    };
    const marco = document.querySelector("#vista-previa iframe") as HTMLIFrameElement;
    await enviar(marco.contentDocument, "sonda");
    // El control, con su propio documento ya cargado (Firefox cambia el about:blank inicial de un
    // iframe nuevo después: lo escrito en él se perdería).
    const control = document.createElement("iframe");
    control.srcdoc = "<!doctype html><html><body></body></html>";
    const cargado = new Promise((ok) => {
      control.addEventListener("load", ok, { once: true });
    });
    document.body.append(control);
    await cargado;
    await enviar(control.contentDocument, "control");
  });
  await expect.poll(() => pedidas).toContain("/control-imagen.png");
  await expect.poll(() => pedidas).toContain("/control-formulario");
  await expect(page.locator("body[data-control='ejecutado']")).toHaveCount(1);
  expect(pedidas).not.toContain("/sonda-imagen.png");
  expect(pedidas).not.toContain("/sonda-formulario");
  await expect(page.locator("body[data-sonda]")).toHaveCount(0);
});

// El formato a la vista (ADR-0014), primer paso: énfasis y encabezados.
const CUERPO_FORMATO = "* Título uno\nTexto con *negrita* y más.\n** Dos\nfin\n";
const NODOS_FORMATO = [
  { id: "f1", titulo: "F1", cuerpo: CUERPO_FORMATO, creado: "0" },
  { id: "f2", titulo: "F2", cuerpo: CUERPO_FORMATO, creado: "0" },
];

const botonFormato = (page: Page) => page.getByRole("button", { name: TEXTOS_PAGINA.formatted });

/** Con el formato a la vista puesto (lo está por omisión; si se quitó, se pone). */
async function ponerFormato(page: Page): Promise<void> {
  if ((await botonFormato(page).getAttribute("aria-pressed")) !== "true")
    await botonFormato(page).click();
  await expect(botonFormato(page)).toHaveAttribute("aria-pressed", "true");
}

/** Con el texto plano: el formato a la vista se quita (por omisión está puesto). */
async function quitarFormato(page: Page): Promise<void> {
  if ((await botonFormato(page).getAttribute("aria-pressed")) !== "false")
    await botonFormato(page).click();
  await expect(botonFormato(page)).toHaveAttribute("aria-pressed", "false");
}

/** Pone la selección (en posiciones del texto) y el foco en el editor. */
async function seleccionar(page: Page, anchor: number, head = anchor): Promise<void> {
  await page.evaluate(
    ({ anchor, head }) => {
      const g = globalThis as unknown as {
        editor: { vista: { dispatch(s: unknown): void; focus(): void } };
      };
      g.editor.vista.focus();
      g.editor.vista.dispatch({ selection: { anchor, head } });
    },
    { anchor, head },
  );
}

const lineas = (page: Page) => page.locator(".cm-content .cm-line");

test("formato a la vista: puesto por omisión, el botón lo quita y se recuerda; la negrita se ve sin sus estrellas, y con ellas donde está el cursor", async ({
  page,
}, info) => {
  const nombre = `${kb}-${info.project.name}-formato`;
  await crearKb(nombre, NODOS_FORMATO);
  await abrir(page, "editor-a", nombre, "f1");
  // Por omisión, el formato a la vista (decisión del 2026-11-10): un botón de verdad, pulsado.
  await expect(botonFormato(page)).toHaveAttribute("aria-pressed", "true");
  // El cursor, en la última línea: lejos de la negrita y de los encabezados.
  await seleccionar(page, CUERPO_FORMATO.length - 1);
  const negrita = lineas(page).nth(1).locator(".cm-fmt-negrita");
  await expect(lineas(page).nth(1)).toHaveText("Texto con negrita y más.");
  await expect(negrita).toHaveText("negrita");
  expect(Number(await negrita.evaluate((el) => getComputedStyle(el).fontWeight))).toBeGreaterThan(
    500,
  );
  // Un clic en la palabra la revela; al irse el cursor (Fin de línea), se oculta otra vez.
  await negrita.click();
  await expect(lineas(page).nth(1)).toHaveText("Texto con *negrita* y más.");
  await page.keyboard.press("End");
  await expect(lineas(page).nth(1)).toHaveText("Texto con negrita y más.");
  // Se quita: el texto plano otra vez, también lo que se ocultaba.
  await botonFormato(page).click();
  await expect(botonFormato(page)).toHaveAttribute("aria-pressed", "false");
  await expect(lineas(page).nth(1)).toHaveText("Texto con *negrita* y más.");
  await expect(lineas(page).nth(0)).toHaveText("* Título uno");
  await expect(page.locator(".cm-fmt-negrita")).toHaveCount(0);
  // Se recuerda en el navegador: al volver, sigue quitado; y se puede poner otra vez.
  await page.reload();
  await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
  await expect(botonFormato(page)).toHaveAttribute("aria-pressed", "false");
  await expect(lineas(page).nth(1)).toHaveText("Texto con *negrita* y más.");
  await ponerFormato(page);
  await seleccionar(page, CUERPO_FORMATO.length - 1);
  await expect(lineas(page).nth(1)).toHaveText("Texto con negrita y más.");
});

test("formato a la vista: un encabezado se ve como encabezado, sin sus estrellas salvo en su línea", async ({
  page,
  browserName,
}, info) => {
  const nombre = `${kb}-${info.project.name}-formato-encabezado`;
  await crearKb(nombre, NODOS_FORMATO);
  await abrir(page, "editor-a", nombre, "f1");
  await ponerFormato(page);
  await seleccionar(page, CUERPO_FORMATO.length - 1);
  const [uno, texto, dos] = [lineas(page).nth(0), lineas(page).nth(1), lineas(page).nth(2)];
  await expect(uno).toHaveText("Título uno");
  await expect(dos).toHaveText("Dos");
  await expect(uno).toHaveAttribute("role", "heading");
  await expect(uno).toHaveAttribute("aria-level", "1");
  await expect(dos).toHaveAttribute("aria-level", "2");
  await expect(texto).not.toHaveAttribute("role", "heading");
  const tamano = (l: typeof uno) => l.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  const [t1, tt, t2] = [await tamano(uno), await tamano(texto), await tamano(dos)];
  expect(t1).toBeGreaterThan(t2);
  expect(t2).toBeGreaterThan(tt);
  // El cursor en su línea (un clic en el título) revela sus estrellas, y solo las suyas.
  await uno.click();
  await expect(uno).toHaveText("* Título uno");
  await expect(dos).toHaveText("Dos");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(dos).toHaveText("** Dos");
  await expect(uno).toHaveText("Título uno");
  // En el árbol de accesibilidad del navegador (Chromium, por CDP), un encabezado con su nivel.
  if (browserName === "chromium") {
    const cdp = await page.context().newCDPSession(page);
    const { nodes } = (await cdp.send("Accessibility.getFullAXTree")) as {
      nodes: { role?: { value?: string }; name?: { value?: string }; properties?: unknown[] }[];
    };
    const encabezados = nodes
      .filter((n) => n.role?.value === "heading")
      .map((n) => n.name?.value ?? "");
    expect(encabezados).toContain("Título uno");
  }
});

/** Las mismas teclas, en una página: palabras, flechas por encima del marcado, borrar, deshacer. */
async function teclear(page: Page): Promise<void> {
  const k = page.keyboard;
  await seleccionar(page, 0);
  // Por encima de la estrella del encabezado, carácter a carácter.
  await k.press("ArrowRight");
  await k.insertText("a");
  await k.press("ArrowRight");
  await k.insertText("b");
  // Al final del encabezado y a la línea siguiente, por encima de la negrita.
  await k.press("End");
  await k.press("ArrowRight");
  for (let i = 0; i < 11; i++) await k.press("ArrowRight");
  await k.insertText("c");
  for (let i = 0; i < 9; i++) await k.press("ArrowRight");
  await k.insertText("d");
  await k.press("Backspace");
  await k.press("Backspace");
  await k.press("ControlOrMeta+ArrowRight");
  await k.press("ControlOrMeta+ArrowRight");
  await k.insertText("e");
  // Seleccionar hacia atrás por encima de la estrella de cierre y escribir encima.
  for (let i = 0; i < 4; i++) await k.press("Shift+ArrowLeft");
  await k.insertText("F");
  // Deshacer y rehacer.
  await k.press("ControlOrMeta+z");
  await k.press("ControlOrMeta+z");
  await k.press("ControlOrMeta+y");
  // Un encabezado y un énfasis nuevos, y por encima de ellos.
  await k.press("End");
  await k.press("Enter");
  await k.insertText("** Otro con =lit= x");
  for (let i = 0; i < 4; i++) await k.press("ArrowLeft");
  await k.press("Delete");
  await k.press("Home");
  await k.press("ArrowRight");
  await k.insertText("g");
  await k.press("ArrowLeft");
  await k.press("ArrowLeft");
  await k.press("Backspace");
  await k.insertText("h");
}

test("formato a la vista: las mismas teclas dan el mismo texto, byte a byte, que en el texto plano", async ({
  browser,
}, info) => {
  const nombre = `${kb}-${info.project.name}-formato-e3`;
  await crearKb(nombre, NODOS_FORMATO);
  const [ca, cb] = [await browser.newContext(), await browser.newContext()];
  try {
    const [plano, formato] = [await ca.newPage(), await cb.newPage()];
    await abrir(plano, "editor-a", nombre, "f1");
    await abrir(formato, "editor-a", nombre, "f2");
    await quitarFormato(plano);
    await ponerFormato(formato);
    // Antes de teclear, el formato está a la vista (si no, la prueba no probaría nada).
    await seleccionar(formato, CUERPO_FORMATO.length - 1);
    await expect(lineas(formato).nth(0)).toHaveText("Título uno");
    await expect(lineas(formato).nth(1)).toHaveText("Texto con negrita y más.");
    await teclear(plano);
    await teclear(formato);
    const esperado = await textoDe(plano);
    expect(esperado).not.toBe(CUERPO_FORMATO);
    expect(JSON.stringify(await textoDe(formato))).toBe(JSON.stringify(esperado));
    // Y es lo que guarda el demonio, en los dos.
    await expect.poll(() => enElDemonio(nombre, "f1")).toBe(esperado);
    await expect.poll(() => enElDemonio(nombre, "f2")).toBe(esperado);
  } finally {
    await ca.close();
    await cb.close();
  }
});

test("formato a la vista: copiar lo seleccionado copia el org, con el marcado oculto incluido", async ({
  page,
  context,
  browserName,
}, info) => {
  const nombre = `${kb}-${info.project.name}-formato-copiar`;
  await crearKb(nombre, NODOS_FORMATO);
  await abrir(page, "editor-a", nombre, "f1");
  await ponerFormato(page);
  // La segunda línea entera: la negrita queda dentro, sin que la toque un extremo, y oculta.
  const desde = CUERPO_FORMATO.indexOf("Texto");
  const hasta = CUERPO_FORMATO.indexOf("\n", desde);
  await seleccionar(page, desde, hasta);
  await expect(lineas(page).nth(1)).toHaveText("Texto con negrita y más.");
  if (browserName === "chromium") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  }
  await page.keyboard.press("ControlOrMeta+c");
  // Se pega en un área de texto de la página, con el portapapeles de verdad.
  await page.evaluate(() => {
    const area = document.createElement("textarea");
    area.id = "pegado";
    document.body.append(area);
    area.focus();
  });
  await page.keyboard.press("ControlOrMeta+v");
  await expect(page.locator("#pegado")).toHaveValue("Texto con *negrita* y más.");
});

test("formato a la vista: un editor con el formato y otro con el texto plano escriben a la vez y convergen", async ({
  browser,
}, info) => {
  const nombre = `${kb}-${info.project.name}-formato-e2`;
  await crearKb(nombre, NODOS_FORMATO);
  const [ca, cb] = [await browser.newContext(), await browser.newContext()];
  try {
    const [pa, pb] = [await ca.newPage(), await cb.newPage()];
    await abrir(pa, "editor-a", nombre, "f1");
    await abrir(pb, "editor-b", nombre, "f1");
    await ponerFormato(pa);
    await quitarFormato(pb);
    await Promise.all([
      escribirAlFinal(pa, "A escribe *a*. "),
      escribirAlFinal(pb, "B escribe /b/. "),
    ]);
    // Dentro de la negrita, cada uno por su lado.
    await seleccionar(pa, CUERPO_FORMATO.indexOf("negrita") + 3);
    await pa.keyboard.insertText("A");
    await seleccionar(pb, CUERPO_FORMATO.indexOf("negrita") + 3);
    await pb.keyboard.insertText("B");
    await expect
      .poll(async () => {
        const [a, b, d] = [await textoDe(pa), await textoDe(pb), await enElDemonio(nombre, "f1")];
        return (
          a === b &&
          b === d &&
          d.includes("A escribe *a*. ") &&
          d.includes("B escribe /b/. ") &&
          /\*negA?B?A?rita\*/.test(d)
        );
      })
      .toBe(true);
    // Lo de B se ve con formato en A: la cursiva de B, sin sus barras (el cursor de A, lejos).
    await seleccionar(pa, 0);
    await expect(pa.locator(".cm-fmt-cursiva")).toHaveText("b");
    await expect(pa.locator(".cm-content")).not.toContainText("/b/");
    await expect(pb.locator(".cm-content")).toContainText("/b/");
  } finally {
    await ca.close();
    await cb.close();
  }
});

test("la barra de formato: con el formato a la vista; aplica la orden; se oculta con el texto plano; en solo lectura, desactivada", async ({
  browser,
}, info) => {
  const nombre = `${kb}-${info.project.name}-barra`;
  await crearKb(nombre, NODOS_FORMATO);
  const a = await abrirComo("editor-a");
  try {
    await a.pedir("kb/add_member", {
      kb_id: nombre,
      member: huellaEditor("editor-b"),
      role: "viewer",
      label: "editor-b",
    });
  } finally {
    a.cerrar();
  }
  const [ca, cb] = [await browser.newContext(), await browser.newContext()];
  try {
    const [pa, pb] = [await ca.newPage(), await cb.newPage()];
    await abrir(pa, "editor-a", nombre, "f1");
    await ponerFormato(pa);
    const negrita = pa.getByRole("button", { name: "Negrita" });
    await expect(negrita).toBeVisible();
    await expect(negrita).toBeEnabled();
    // «fin» (la última línea), en negrita desde la barra.
    const fin = CUERPO_FORMATO.lastIndexOf("fin");
    await seleccionar(pa, fin, fin + 3);
    await negrita.click();
    await expect.poll(() => enElDemonio(nombre, "f1")).toBe(CUERPO_FORMATO.replace("fin", "*fin*"));
    // Y con el atajo (Ctrl+Alt+1): un título.
    await pa.keyboard.press("Control+Alt+1");
    await expect
      .poll(() => enElDemonio(nombre, "f1"))
      .toBe(CUERPO_FORMATO.replace("fin", "* *fin*"));
    // Con el texto plano, la barra no se ve.
    await quitarFormato(pa);
    await expect(negrita).toBeHidden();
    await ponerFormato(pa);
    await expect(negrita).toBeVisible();
    // Quien solo puede leer ve la barra desactivada.
    await abrir(pb, "editor-b", nombre, "f1");
    await expect(pb.locator("#modo")).toHaveText(textoDeModo({ soloLectura: true }) ?? "");
    await ponerFormato(pb);
    await expect(pb.getByRole("button", { name: "Negrita" })).toBeDisabled();
    // Si la dueña le da edición mientras tiene la página abierta, la barra se activa sin recargar.
    const duena = await abrirComo("editor-a");
    try {
      await duena.pedir("kb/add_member", {
        kb_id: nombre,
        member: huellaEditor("editor-b"),
        role: "editor",
        label: "editor-b",
      });
    } finally {
      duena.cerrar();
    }
    await expect(pb.locator("#modo")).toHaveText("");
    await expect(pb.getByRole("button", { name: "Negrita" })).toBeEnabled();
  } finally {
    await ca.close();
    await cb.close();
  }
});

test("el enlace a otro nodo: Ctrl+K busca entre los nodos de la KB y el enlace llega al demonio", async ({
  page,
}, info) => {
  const nombre = `${kb}-${info.project.name}-enlace`;
  await crearKb(nombre, NODOS_FORMATO);
  await abrir(page, "editor-a", nombre, "f1");
  await ponerFormato(page);
  const fin = CUERPO_FORMATO.lastIndexOf("fin");
  await seleccionar(page, fin, fin + 3);
  await page.keyboard.press("Control+k");
  const dialogo = page.getByRole("dialog", { name: "Enlazar a otra página" });
  // Los nodos del índice de la KB, con su título.
  await expect(dialogo.getByRole("option")).toHaveText(["F1", "F2"]);
  await dialogo.getByRole("combobox").fill("f2");
  await expect(dialogo.getByRole("option")).toHaveText(["F2"]);
  await page.keyboard.press("Enter");
  await expect
    .poll(() => enElDemonio(nombre, "f1"))
    .toBe(CUERPO_FORMATO.replace("fin", "[[id:f2][fin]]"));
});

test("el enlace a otro nodo: «[[» busca también por los alias que da el demonio, y el enlace llega al demonio en lugar de los «[[»", async ({
  page,
}, info) => {
  const nombre = `${kb}-${info.project.name}-enlace-alias`;
  await crearKb(nombre, [
    ...NODOS_FORMATO,
    { id: "c1", titulo: "Camión de bomberos", cuerpo: "", creado: "0", alias: ["Autobomba"] },
  ]);
  await abrir(page, "editor-a", nombre, "f1");
  await ponerFormato(page);
  const fin = CUERPO_FORMATO.lastIndexOf("fin") + 3;
  await seleccionar(page, fin, fin);
  await page.keyboard.type("[[autob");
  const dialogo = page.getByRole("dialog", { name: "Enlazar a otra página" });
  await expect(dialogo.getByRole("option")).toHaveText(["Camión de bomberos alias: Autobomba"]);
  await page.keyboard.press("Enter");
  await expect
    .poll(() => enElDemonio(nombre, "f1"))
    .toBe(CUERPO_FORMATO.replace("fin", "fin[[id:c1][Camión de bomberos]]"));
});

test("el título: lo que escribe un editor llega al otro y al demonio, y lo que llega no mueve el cursor de quien escribe", async ({
  browser,
}, info) => {
  const nombre = `${kb}-${info.project.name}-titulo`;
  await crearKb(nombre);
  const [ca, cb] = [await browser.newContext(), await browser.newContext()];
  try {
    const [pa, pb] = [await ca.newPage(), await cb.newPage()];
    await abrir(pa, "editor-a", nombre, "n1");
    await abrir(pb, "editor-b", nombre, "n1");
    const [ta, tb] = [pa.locator("#titulo"), pb.locator("#titulo")];
    await expect(ta).toHaveValue("Uno");
    await expect(tb).toHaveValue("Uno");
    await expect(ta).toBeEditable();
    // editor-a escribe al final del título, tecla a tecla.
    await ta.click();
    await pa.keyboard.press("End");
    await pa.keyboard.type(" más");
    await expect(tb).toHaveValue("Uno más");
    await expect.poll(() => tituloEnElDemonio(nombre, "n1")).toBe("Uno más");
    // editor-b tiene el cursor detrás de «Uno»; editor-a escribe al principio.
    await tb.click();
    await tb.evaluate((e: HTMLInputElement) => {
      e.setSelectionRange(3, 3);
    });
    await pa.keyboard.press("Home");
    await pa.keyboard.type("¡");
    await expect(tb).toHaveValue("¡Uno más");
    expect(await tb.evaluate((e: HTMLInputElement) => [e.selectionStart, e.selectionEnd])).toEqual([
      4, 4,
    ]);
    // Lo que teclea editor-b va donde tiene el cursor.
    await pb.keyboard.type("X");
    await expect.poll(() => tituloEnElDemonio(nombre, "n1")).toBe("¡UnoX más");
    await expect(ta).toHaveValue("¡UnoX más");
    // El cuerpo no se toca.
    expect(await enElDemonio(nombre, "n1")).toBe(NODOS[0]?.cuerpo);
    // editor-b pasa a lectora: su título ya no se puede escribir.
    const a = await abrirComo("editor-a");
    try {
      await a.pedir("kb/add_member", {
        kb_id: nombre,
        member: huellaEditor("editor-b"),
        role: "viewer",
        label: "editor-b",
      });
    } finally {
      a.cerrar();
    }
    await expect(tb).not.toBeEditable();
    await expect(tb).toHaveAttribute("aria-readonly", "true");
    await expect(ta).toBeEditable();
  } finally {
    await ca.close();
    await cb.close();
  }
});

test("etiquetas y alias: fichas que se ponen con Intro y se quitan con su botón, llegan al otro editor y al demonio; lo no válido se dice; en solo lectura, nada se cambia", async ({
  browser,
}, info) => {
  const nombre = `${kb}-${info.project.name}-conjuntos`;
  await crearKb(nombre);
  const [ca, cb] = [await browser.newContext(), await browser.newContext()];
  const enElDemonio = async (campo: "tags" | "aliases") => {
    const c = await abrirComo("editor-a");
    try {
      const r = (await c.pedir("kb/node_fetch", { kb_id: nombre, node_id: "n2" })) as {
        state: string;
      };
      const doc = new Y.Doc();
      aplicarBase64(doc, r.state);
      return (doc.getMap("node").get(campo) as Y.Array<string>).toArray();
    } finally {
      c.cerrar();
    }
  };
  try {
    const [pa, pb] = [await ca.newPage(), await cb.newPage()];
    await abrir(pa, "editor-a", nombre, "n2");
    await abrir(pb, "editor-b", nombre, "n2");
    const fichas = (p: Page, campo: string) => p.locator(`#${campo} li.ficha span`);
    // editor-a pone una etiqueta y un alias.
    await pa.getByLabel("Añadir la etiqueta").fill("uno");
    await pa.getByLabel("Añadir la etiqueta").press("Enter");
    await pa.getByLabel("Añadir el alias").fill("Otro nombre");
    await pa.getByLabel("Añadir el alias").press("Enter");
    await expect(fichas(pb, "etiquetas")).toHaveText(["uno"]);
    await expect(fichas(pb, "alias")).toHaveText(["Otro nombre"]);
    await expect.poll(() => enElDemonio("tags")).toEqual(["uno"]);
    await expect.poll(() => enElDemonio("aliases")).toEqual(["Otro nombre"]);
    // Una etiqueta con espacios no sale: se dice en el campo.
    const nueva = pa.getByLabel("Añadir la etiqueta");
    await nueva.fill("dos palabras");
    await nueva.press("Enter");
    await expect(nueva).toHaveAttribute("aria-invalid", "true");
    await expect(pa.locator("#etiquetas-aviso")).toContainText("espacios");
    await expect(fichas(pa, "etiquetas")).toHaveText(["uno"]);
    // editor-b la quita con su botón; el foco queda en el campo de añadir.
    await pb.getByRole("button", { name: "Quitar la etiqueta uno" }).click();
    await expect(pb.getByLabel("Añadir la etiqueta")).toBeFocused();
    await expect(fichas(pa, "etiquetas")).toHaveCount(0);
    await expect.poll(() => enElDemonio("tags")).toEqual([]);
    // Lo que cambia otro no le quita el foco a quien está en el botón de una ficha.
    await pa.getByLabel("Añadir la etiqueta").fill("dos");
    await pa.getByLabel("Añadir la etiqueta").press("Enter");
    const quitarDos = pb.getByRole("button", { name: "Quitar la etiqueta dos" });
    await quitarDos.focus();
    await pa.getByLabel("Añadir la etiqueta").fill("tres");
    await pa.getByLabel("Añadir la etiqueta").press("Enter");
    await expect(fichas(pb, "etiquetas")).toHaveText(["dos", "tres"]);
    await expect(quitarDos).toBeFocused();
    // El Intro que cierra una composición en Safari (keyCode 229) no añade nada.
    await nueva.fill("cuatro");
    const codigo = await nueva.evaluate((e) => {
      // keyCode 229 is what Safari sends for an Enter that ends a composition: deprecated on purpose here.
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      const ev = new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true });
      e.dispatchEvent(ev);
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      return ev.keyCode;
    });
    // Que el navegador lo haya puesto de verdad (si no, la prueba no probaría nada).
    expect(codigo).toBe(229);
    await expect(nueva).toHaveValue("cuatro");
    await expect(fichas(pa, "etiquetas")).toHaveText(["dos", "tres"]);
    await nueva.fill("");
    // editor-b pasa a lectora: no puede poner ni quitar.
    const a = await abrirComo("editor-a");
    try {
      await a.pedir("kb/add_member", {
        kb_id: nombre,
        member: huellaEditor("editor-b"),
        role: "viewer",
        label: "editor-b",
      });
    } finally {
      a.cerrar();
    }
    await expect(pb.getByLabel("Añadir el alias")).toBeHidden();
    await expect(pb.getByRole("button", { name: "Quitar el alias Otro nombre" })).toBeHidden();
    await expect(fichas(pb, "alias")).toHaveText(["Otro nombre"]);
    await expect(pa.getByLabel("Añadir el alias")).toBeVisible();
  } finally {
    await ca.close();
    await cb.close();
  }
});

test("el TODO y la prioridad: se eligen en su desplegable, llegan al otro editor y al demonio; «sin …» borra la clave; un valor de MAE fuera de la lista se ve tal cual; en solo lectura, desactivados; en una KB org-literal-v1, no están", async ({
  browser,
}, info) => {
  const nombre = `${kb}-${info.project.name}-marcas`;
  // n5 lleva un TODO de otra secuencia (WAITING, como lo traería MAE de un fichero); n6 es de una
  // KB org-literal-v1 (su org_header), donde no hay TODO ni prioridad.
  const extra: Record<string, (raiz: Y.Map<unknown>) => void> = {
    n5: (raiz) => raiz.set("todo", "WAITING"),
    n6: (raiz) => raiz.set("org_header", new Y.Map()),
  };
  const nodos = [
    ...NODOS,
    { id: "n5", titulo: "Cinco", cuerpo: "* Cinco\n", creado: "0" },
    { id: "n6", titulo: "Seis", cuerpo: "* Seis\n", creado: "0" },
  ];
  await crearKb(nombre, nodos, extra);
  const [ca, cb] = [await browser.newContext(), await browser.newContext()];
  const enElDemonio = async (clave: "todo" | "prio") => {
    const c = await abrirComo("editor-a");
    try {
      const r = (await c.pedir("kb/node_fetch", { kb_id: nombre, node_id: "n2" })) as {
        state: string;
      };
      const doc = new Y.Doc();
      aplicarBase64(doc, r.state);
      const raiz = doc.getMap("node");
      return raiz.has(clave) ? raiz.get(clave) : "(sin la clave)";
    } finally {
      c.cerrar();
    }
  };
  try {
    const [pa, pb] = [await ca.newPage(), await cb.newPage()];
    await abrir(pa, "editor-a", nombre, "n2");
    await abrir(pb, "editor-b", nombre, "n2");
    const estado = (p: Page) => p.getByLabel("Estado");
    const prioridad = (p: Page) => p.getByLabel("Prioridad");
    // Sin poner: «sin …», y ninguna clave en el demonio (nunca se escribe un valor por omisión).
    await expect(estado(pa)).toHaveValue("");
    await expect(prioridad(pa)).toHaveValue("");
    expect(await enElDemonio("todo")).toBe("(sin la clave)");
    expect(await enElDemonio("prio")).toBe("(sin la clave)");
    await estado(pa).selectOption("TODO");
    await prioridad(pb).selectOption("B");
    await expect(estado(pb)).toHaveValue("TODO");
    await expect(prioridad(pa)).toHaveValue("B");
    await expect.poll(() => enElDemonio("todo")).toBe("TODO");
    await expect.poll(() => enElDemonio("prio")).toBe("B");
    // Quitar borra la clave; el otro lo ve.
    await prioridad(pa).selectOption("");
    await expect(prioridad(pb)).toHaveValue("");
    await expect.poll(() => enElDemonio("prio")).toBe("(sin la clave)");
    expect(await enElDemonio("todo")).toBe("TODO");
    // editor-b pasa a lectora: no puede cambiar nada; editor-a, sí.
    const a = await abrirComo("editor-a");
    try {
      await a.pedir("kb/add_member", {
        kb_id: nombre,
        member: huellaEditor("editor-b"),
        role: "viewer",
        label: "editor-b",
      });
    } finally {
      a.cerrar();
    }
    await expect(estado(pb)).toBeDisabled();
    await expect(prioridad(pb)).toBeDisabled();
    await expect(estado(pb)).toHaveValue("TODO");
    await expect(estado(pa)).toBeEnabled();
    // Un TODO de MAE fuera de la lista se ve tal cual (no como «sin estado»).
    await abrir(pa, "editor-a", nombre, "n5");
    await expect(estado(pa)).toHaveValue("WAITING");
    await expect(estado(pa).locator("option:checked")).toHaveText("WAITING");
    // En una KB org-literal-v1 no están; las etiquetas, sí.
    await abrir(pa, "editor-a", nombre, "n6");
    await expect(pa.locator("#todo")).toBeHidden();
    await expect(pa.locator("#prioridad")).toBeHidden();
    await expect(pa.getByLabel("Añadir la etiqueta")).toBeVisible();
  } finally {
    await ca.close();
    await cb.close();
  }
});

test("las propiedades: se añaden con su clave y su valor, se cambian en su campo y se quitan con su botón; llegan al otro editor y al demonio; lo que cambia otro no pisa lo que se escribe; lo no válido se dice; las de MAE, de solo lectura; en solo lectura, nada se cambia", async ({
  browser,
}, info) => {
  const nombre = `${kb}-${info.project.name}-propiedades`;
  // n5, de una KB org-literal-v1: su cajón con ID (de MAE).
  const extra: Record<string, (raiz: Y.Map<unknown>) => void> = {
    n5: (raiz) => {
      (raiz.get("props") as Y.Map<unknown>).set("ID", "n5");
      const h = new Y.Map<unknown>();
      raiz.set("org_header", h);
      h.set("property_order", Y.Array.from(["ID"]));
    },
  };
  await crearKb(
    nombre,
    [...NODOS, { id: "n5", titulo: "Cinco", cuerpo: "* Cinco\n", creado: "0" }],
    extra,
  );
  const [ca, cb] = [await browser.newContext(), await browser.newContext()];
  const enElDemonio = async (nodo: string) => {
    const c = await abrirComo("editor-a");
    try {
      const r = (await c.pedir("kb/node_fetch", { kb_id: nombre, node_id: nodo })) as {
        state: string;
      };
      const doc = new Y.Doc();
      aplicarBase64(doc, r.state);
      const raiz = doc.getMap("node");
      const h = raiz.get("org_header") as Y.Map<unknown> | undefined;
      return {
        props: (raiz.get("props") as Y.Map<unknown>).toJSON(),
        orden: (h?.get("property_order") as Y.Array<string> | undefined)?.toArray(),
      };
    } finally {
      c.cerrar();
    }
  };
  try {
    const [pa, pb] = [await ca.newPage(), await cb.newPage()];
    await abrir(pa, "editor-a", nombre, "n2");
    await abrir(pb, "editor-b", nombre, "n2");
    const filas = (p: Page) => p.locator("#propiedades tbody th");
    // editor-a añade una (con Intro); se guarda en minúsculas, se enseña en mayúsculas.
    await pa.getByLabel("Clave de la propiedad nueva").fill("Color");
    await pa.getByLabel("Valor de la propiedad nueva").fill(" rojo ");
    await pa.getByLabel("Valor de la propiedad nueva").press("Enter");
    await expect(pa.getByLabel("Clave de la propiedad nueva")).toBeFocused();
    await expect(pa.getByLabel("Clave de la propiedad nueva")).toHaveValue("");
    await expect(filas(pb)).toHaveText(["COLOR"]);
    await expect(pb.getByLabel("Valor de COLOR")).toHaveValue("rojo");
    await expect.poll(async () => (await enElDemonio("n2")).props).toEqual({ color: "rojo" });
    // editor-a escribe en el valor sin confirmarlo (con el teclado: fill confirmaría); editor-b lo
    // cambia: no pisa lo de editor-a.
    const valorA = pa.getByLabel("Valor de COLOR");
    await valorA.selectText();
    await valorA.pressSequentially("verde");
    await pb.getByLabel("Valor de COLOR").fill("azul");
    await pb.getByLabel("Valor de COLOR").press("Enter");
    await expect.poll(async () => (await enElDemonio("n2")).props).toEqual({ color: "azul" });
    await expect(valorA).toBeFocused();
    await expect(valorA).toHaveValue("verde");
    await valorA.press("Enter");
    await expect(pb.getByLabel("Valor de COLOR")).toHaveValue("verde");
    await expect.poll(async () => (await enElDemonio("n2")).props).toEqual({ color: "verde" });
    // Salir del campo también lo confirma.
    await valorA.selectText();
    await valorA.pressSequentially("marrón");
    await pa.getByLabel("Clave de la propiedad nueva").focus();
    await expect(pb.getByLabel("Valor de COLOR")).toHaveValue("marrón");
    await valorA.focus();
    // Con el foco pero sin nada suyo por confirmar, lo que cambia otro sí se ve.
    await expect(valorA).toBeFocused();
    await pb.getByLabel("Valor de COLOR").fill("negro");
    await pb.getByLabel("Valor de COLOR").press("Enter");
    await expect(valorA).toHaveValue("negro");
    await expect(valorA).toBeFocused();
    await pa.getByLabel("Valor de COLOR").fill("verde");
    await pa.getByLabel("Valor de COLOR").press("Enter");
    await expect.poll(async () => (await enElDemonio("n2")).props).toEqual({ color: "verde" });
    // Lo no válido se dice y no sale.
    const clave = pa.getByLabel("Clave de la propiedad nueva");
    for (const [k, v, dice] of [
      ["dos palabras", "x", "espacios"],
      ["ID", "x", "campo del nodo"],
      ["nota", "", "vacío"],
      ["COLOR", "x", "ya hay"],
    ] as const) {
      await clave.fill(k);
      await pa.getByLabel("Valor de la propiedad nueva").fill(v);
      await pa.getByRole("button", { name: "Añadir la propiedad" }).click();
      await expect(pa.locator("#propiedades-aviso")).toContainText(dice);
      await expect(clave).toHaveAttribute("aria-invalid", "true");
    }
    await pb.getByLabel("Valor de COLOR").fill("a\u00a0");
    await pb.getByLabel("Valor de COLOR").press("Enter");
    await expect(pb.locator("#propiedades-aviso")).toContainText("otro tipo");
    await expect(filas(pa)).toHaveText(["COLOR"]);
    expect((await enElDemonio("n2")).props).toEqual({ color: "verde" });
    // editor-b la quita con su botón; el foco va a la clave nueva. editor-a escribía en ella sin
    // confirmar: lo suyo se deja, no la vuelve a poner.
    await pa.getByLabel("Valor de COLOR").selectText();
    await pa.getByLabel("Valor de COLOR").pressSequentially("gris");
    await pb.getByRole("button", { name: "Quitar la propiedad COLOR" }).click();
    await expect(pb.getByLabel("Clave de la propiedad nueva")).toBeFocused();
    await expect(filas(pa)).toHaveCount(0);
    await pa.getByLabel("Clave de la propiedad nueva").fill("otra");
    await pa.getByLabel("Valor de la propiedad nueva").fill("1");
    await pa.getByLabel("Valor de la propiedad nueva").press("Enter");
    // Lo de editor-a sale en orden: si hubiera vuelto a poner COLOR, estaría antes que «otra».
    await expect.poll(async () => (await enElDemonio("n2")).props).toEqual({ otra: "1" });
    await pb.getByRole("button", { name: "Quitar la propiedad OTRA" }).click();
    await expect.poll(async () => (await enElDemonio("n2")).props).toEqual({});
    // En una KB org-literal-v1: ID es de MAE (sin quitar ni cambiar); una nueva va al orden.
    await abrir(pa, "editor-a", nombre, "n5");
    await expect(filas(pa)).toHaveText(["ID"]);
    // Su valor, como texto entero (no un campo: no se edita, y un id no cabía en él).
    await expect(pa.getByLabel("Valor de ID")).toHaveCount(0);
    // El que tiene en MAE, entero (0.14.227 guarda el del cajón tal cual; antes ponía un UUID).
    const idDeMae: unknown = (await enElDemonio("n5")).props["ID"];
    expect(typeof idDeMae).toBe("string");
    await expect(pa.locator("#propiedades .valor-de-mae")).toHaveText(String(idDeMae));
    await expect(pa.getByRole("button", { name: "Quitar la propiedad ID" })).toBeHidden();
    await pa.getByLabel("Clave de la propiedad nueva").fill("Nota");
    await pa.getByRole("button", { name: "Añadir la propiedad" }).click();
    await expect(filas(pa)).toHaveText(["ID", "Nota"]);
    await expect
      .poll(() => enElDemonio("n5"))
      .toEqual({ props: { ID: "n5", Nota: "" }, orden: ["ID", "Nota"] });
    // editor-b pasa a lectora: no puede cambiar nada.
    await abrir(pb, "editor-b", nombre, "n5");
    const a = await abrirComo("editor-a");
    try {
      await a.pedir("kb/add_member", {
        kb_id: nombre,
        member: huellaEditor("editor-b"),
        role: "viewer",
        label: "editor-b",
      });
    } finally {
      a.cerrar();
    }
    await expect(pb.getByLabel("Clave de la propiedad nueva")).toBeDisabled();
    await expect(pb.getByLabel("Valor de Nota")).toHaveAttribute("readonly", "");
    await expect(pb.getByRole("button", { name: "Quitar la propiedad Nota" })).toBeDisabled();
    await expect(pa.getByLabel("Clave de la propiedad nueva")).toBeEnabled();
  } finally {
    await ca.close();
    await cb.close();
  }
});

/**
 * Escribe `bytes` bytes de «x» al final del cuerpo del nodo, como editor-a por la sesión mTLS, en
 * cambios de `porCambio` (cada uno cabe en un cambio de MAE).
 */
async function crecer(
  nombre: string,
  nodo: string,
  bytes: number,
  porCambio: number,
): Promise<void> {
  const a = await abrirComo("editor-a");
  try {
    const r = (await a.pedir("kb/node_fetch", { kb_id: nombre, node_id: nodo })) as {
      state: string;
    };
    const doc = new Y.Doc();
    aplicarBase64(doc, r.state);
    // Después de aplicar: un estado con operaciones de este identificador haría que Yjs lo cambiara,
    // y la valla de época rechazaría el cambio.
    doc.clientID = idClienteKb(huellaEditor("editor-a"), 0n);
    const cuerpo = doc.getMap("node").get("body") as Y.Text;
    for (let hecho = 0; hecho < bytes; hecho += porCambio) {
      const antes = Y.encodeStateVector(doc);
      cuerpo.insert(cuerpo.length, "x".repeat(Math.min(porCambio, bytes - hecho)));
      const update = Buffer.from(Y.encodeStateAsUpdate(doc, antes)).toString("base64");
      await a.pedir("kb/node_update", { kb_id: nombre, node_id: nodo, update });
    }
  } finally {
    a.cerrar();
  }
}

test("una KB más grande que el tope de salida del demonio se abre (kb/join por páginas), sin volver a conectar; otra KB del mismo navegador sigue", async ({
  page,
  context,
}, info) => {
  test.setTimeout(240_000);
  // Como en pruebas/entorno/editor.test.ts: dos nodos de 7 MB, unos 18,7 MB en base64 en la
  // respuesta de kb/join, más que limits.max_outbound_bytes (15 029 592 en el entorno): sin páginas
  // cerraría con 1011 response_too_large; por páginas, se une en dos.
  const grande = `${kb}-${info.project.name}-grande`;
  await crearKb(grande, [
    { id: "n1", titulo: "Uno", cuerpo: "", creado: "0" },
    { id: "n2", titulo: "Dos", cuerpo: "", creado: "0" },
  ]);
  for (const n of ["n1", "n2"]) await crecer(grande, n, 7_000_000, 3_500_000);
  const otra = `${kb}-${info.project.name}-junto-a-la-grande`;
  await crearKb(otra);

  // La otra KB, abierta antes y durante: su propio SharedWorker, su propia sesión.
  const pagOtra = await context.newPage();
  await abrir(pagOtra, "editor-a", otra, "n2");

  await page.goto(`/_/editor/${grande}/?editor=editor-a`);
  const estado = page.locator("#estado");
  await expect(estado).toHaveAttribute("data-estado", "en-linea", { timeout: 60_000 });
  // Sin cortes: el proveedor espera de 0,5 s en adelante entre intentos; en 5 s habría abierto más.
  await page.waitForTimeout(5000);
  expect(sesionesDe("editor-a", grande)).toBe(1);
  await expect(estado).toHaveAttribute("data-estado", "en-linea");

  // La otra KB no se enteró: sigue en línea, con una sola sesión, y lo que se escribe llega.
  await expect(pagOtra.locator("#estado")).toHaveAttribute("data-estado", "en-linea");
  await escribirAlFinal(pagOtra, "[junto a la grande]");
  await expect.poll(() => enElDemonio(otra, "n2")).toContain("[junto a la grande]");
  expect(sesionesDe("editor-a", otra)).toBe(1);
  await pagOtra.close();
});
