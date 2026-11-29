// SPDX-License-Identifier: GPL-3.0-or-later
// La página en el centro, lectura primero (como una página del sitio de Quartz): lo que se ve en cada
// modo, el modo recordado en esta pestaña, el tiempo de lectura y el plegado de los apartados. Sin DOM:
// vista-nodo.ts lo pinta y vista-previa.ts pliega; esto lo prueban las pruebas de Node.

/** Leyendo la página compuesta, o editando su texto org. */
export type PageMode = "reading" | "editing";

/** Where this tab remembers the mode (sessionStorage: per tab, gone when it closes). */
export const PAGE_MODE_KEY = "mae-web-modo-pagina";

/**
 * El modo recordado en esta pestaña; sin nada recordado (o sin almacenamiento), leer: la página se
 * abre como en el sitio, y se edita a propósito.
 */
export function readPageMode(storage: Pick<Storage, "getItem"> | undefined): PageMode {
  try {
    return storage?.getItem(PAGE_MODE_KEY) === "editing" ? "editing" : "reading";
  } catch {
    return "reading";
  }
}

export function savePageMode(storage: Pick<Storage, "setItem"> | undefined, mode: PageMode): void {
  try {
    storage?.setItem(PAGE_MODE_KEY, mode);
  } catch {
    // Sin almacenamiento: solo esta vez.
  }
}

/**
 * El modo va en la URL (?modo=editar): «Atrás» desde editar vuelve a leer, y una dirección copiada
 * abre la página como estaba. Sin el parámetro, leer.
 */
export const MODE_PARAM = "modo";
export const EDITING_VALUE = "editar";

/** The mode a page address asks for: editing with ?modo=editar, reading otherwise. */
export function modeFromUrl(href: string): PageMode {
  try {
    return new URL(href).searchParams.get(MODE_PARAM) === EDITING_VALUE ? "editing" : "reading";
  } catch {
    return "reading";
  }
}

/** The same address in `mode`: the other parameters and the fragment stay as they were. */
export function urlForMode(href: string, mode: PageMode): string {
  const u = new URL(href);
  if (mode === "editing") u.searchParams.set(MODE_PARAM, EDITING_VALUE);
  else u.searchParams.delete(MODE_PARAM);
  return u.href;
}

/**
 * Whether Escape leaves editing: not if something else already took it (CodeMirror's own panels and
 * tooltips, a completion), nor inside a dialog or an open menu.
 */
export function escapeLeavesEditing(e: {
  key: string;
  defaultPrevented: boolean;
  insideDialogOrMenu: boolean;
}): boolean {
  return e.key === "Escape" && !e.defaultPrevented && !e.insideDialogOrMenu;
}

/** Lo que se ve de la página en el centro. */
export interface PageLayout {
  /** data-vista de la zona: la lectura a lo ancho, el editor solo o el editor con la vista previa. */
  zone: "lectura" | "sola" | "dividida";
  /** La barra (formato y vista) y «Hecho»: solo editando. */
  toolbar: boolean;
  editor: boolean;
  /** La página compuesta (el marco de la vista previa). */
  rendered: boolean;
  /** «Editar», «Contraer todo» y el tiempo de lectura: solo leyendo. */
  readingActions: boolean;
}

/**
 * Lo que se ve en `mode`; `previewBeside`, si quien edita pidió la vista previa al lado. Cambiar de modo
 * solo enseña y oculta: el editor no se desmonta, y lo escrito y no enviado sigue en él.
 */
export function pageLayout(mode: PageMode, previewBeside: boolean): PageLayout {
  if (mode === "reading")
    return { zone: "lectura", toolbar: false, editor: false, rendered: true, readingActions: true };
  return {
    zone: previewBeside ? "dividida" : "sola",
    toolbar: true,
    editor: true,
    rendered: previewBeside,
    readingActions: false,
  };
}

/**
 * Las palabras de un texto: los tramos entre blancos con alguna letra o cifra (la puntuación suelta,
 * como un guion entre espacios, no cuenta), y cada ideograma o kana, una (no se separan con espacios).
 */
export function countWords(text: string): number {
  let n = 0;
  for (const tramo of text.split(/\s+/u)) {
    const ideogramas = tramo.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu);
    const resto = tramo.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, " ");
    n += ideogramas?.length ?? 0;
    n += resto.split(" ").filter((p) => /[\p{L}\p{N}]/u.test(p)).length;
  }
  return n;
}

/**
 * Las palabras por minuto del sitio: su «Se lee en N min» es el de reading-time con lo que trae por
 * omisión (200) y redondeado hacia arriba; el mismo número aquí, para que una página diga lo mismo en
 * el editor y en el sitio.
 */
export const WORDS_PER_MINUTE = 200;

/** Los minutos de lectura de `words` palabras, como el sitio: hacia arriba. Sin palabras, 0. */
export function readingMinutes(words: number): number {
  return words <= 0 ? 0 : Math.ceil(words / WORDS_PER_MINUTE);
}

/**
 * «Contraer todo» o «Desplegar todo»: desplegar solo si ya está todo plegado (con algo que plegar);
 * mientras quede un apartado abierto, contraer.
 */
export function collapseAllAction(
  sections: readonly string[],
  collapsed: ReadonlySet<string>,
): "collapse" | "expand" {
  return sections.length > 0 && sections.every((s) => collapsed.has(s)) ? "expand" : "collapse";
}

/** Los plegados tras pulsar el botón de todos: todos, o ninguno. */
export function afterCollapseAll(
  sections: readonly string[],
  collapsed: ReadonlySet<string>,
): Set<string> {
  return collapseAllAction(sections, collapsed) === "collapse" ? new Set(sections) : new Set();
}
