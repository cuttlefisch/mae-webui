// SPDX-License-Identifier: GPL-3.0-or-later
// Los tres diálogos de la carcasa (app.html: nueva página, restaurar una versión, borrar una página),
// con wa-dialog de Web Awesome: abrir y cerrar (que valen también para un <dialog> nativo, el de las
// páginas de pruebas), y sus textos del catálogo (textos-controles.ts) al arrancar. Todo con
// textContent.
//
// Lo que cuida abrir y cerrar:
// - El foco al abrir: wa-dialog lo da, un fotograma después de abrirse, al elemento con autofocus (si
//   no, al diálogo). Por eso se marca con autofocus el que debe tenerlo, en lugar de llamar a focus().
// - Al cerrar, wa-dialog devuelve el foco a lo que lo tenía al abrir, pero después de su animación (el
//   nativo, en el acto). Lo que va después de cerrar (ir a otra página) espera a que lo haya hecho
//   (closeDialog): si no, ese foco tardío se lo quitaría a la página nueva.
// - Su botón de cerrar lleva un icono de Web Awesome que no se pinta (web-awesome.ts: sin
//   bibliotecas de iconos), y no tiene ranura: se oculta (estilos-controles.css) y va el nuestro en
//   «header-actions», con data-dialog="close", que wa-dialog atiende como el suyo.
import { crearIcono } from "../componentes/iconos.ts";
import type { ControlsText } from "./textos-controles.ts";

/** Lo que se usa de wa-dialog (sin importar su clase: la registra web-awesome.ts). */
interface WaDialogLike extends HTMLElement {
  open: boolean;
  label: string;
}

function isWaDialog(d: HTMLElement): d is WaDialogLike {
  return d.localName === "wa-dialog";
}

/** Un <dialog> nativo (el de las páginas de pruebas). */
function isNativeDialog(d: HTMLElement): d is HTMLDialogElement {
  return typeof HTMLDialogElement !== "undefined" && d instanceof HTMLDialogElement;
}

/** Abre `d` (modal) con el foco en `focus`. */
export function openDialog(d: HTMLElement, focus: HTMLElement): void {
  if (isNativeDialog(d)) {
    d.showModal();
    focus.focus();
    return;
  }
  for (const e of d.querySelectorAll("[autofocus]")) e.removeAttribute("autofocus");
  focus.setAttribute("autofocus", "");
  if (isWaDialog(d)) d.open = true;
}

/**
 * Cierra `d`. Se cumple cuando ya está cerrado y el foco ya volvió a donde estaba al abrir: wa-dialog
 * lo devuelve en un setTimeout que pone antes de avisar (wa-after-hide); el de aquí va detrás.
 */
export function closeDialog(d: HTMLElement): Promise<void> {
  if (isNativeDialog(d)) {
    d.close();
    return Promise.resolve();
  }
  if (!isWaDialog(d) || !d.open) return Promise.resolve();
  return new Promise((done) => {
    d.addEventListener(
      "wa-after-hide",
      () => {
        setTimeout(done, 0);
      },
      { once: true },
    );
    d.open = false;
  });
}

/** El botón de cerrar de un diálogo, con nuestro icono. */
export function closeButton(label: string, doc: Document = document): HTMLButtonElement {
  const b = doc.createElement("button");
  b.type = "button";
  b.className = "boton-icono dialogo-cerrar";
  b.slot = "header-actions";
  b.dataset["dialog"] = "close";
  b.setAttribute("aria-label", label);
  b.title = label;
  b.append(crearIcono("cerrar", doc));
  return b;
}

function byId(doc: Document, id: string): HTMLElement | null {
  return doc.getElementById(id);
}

function text(doc: Document, id: string, t: string): void {
  const e = byId(doc, id);
  if (e) e.textContent = t;
}

/** Pone los textos de los tres diálogos y su botón de cerrar (una vez, al arrancar la carcasa). */
export function mountDialogs(doc: Document, t: ControlsText): void {
  const dialogs: [string, string][] = [
    ["dialogo-nueva-pagina", t.newPage.title],
    ["dialogo-restaurar", t.restore.title],
    ["dialogo-borrar-pagina", t.deletePage.title],
  ];
  for (const [id, title] of dialogs) {
    const d = byId(doc, id);
    if (!d) continue;
    d.setAttribute("label", title);
    if (!d.querySelector(".dialogo-cerrar")) d.prepend(closeButton(t.dialog.close, doc));
  }
  const label = byId(doc, "etiqueta-titulo-nueva-pagina");
  if (label) {
    const required = doc.createElement("span");
    required.className = "obligatorio";
    required.textContent = t.newPage.required;
    label.replaceChildren(`${t.newPage.titleLabel} `, required);
  }
  text(doc, "crear-nueva-pagina", t.newPage.create);
  text(doc, "confirmar-restaurar", t.restore.confirm);
  text(doc, "confirmar-borrar-pagina", t.deletePage.confirm);
  for (const id of ["cancelar-nueva-pagina", "cancelar-restaurar", "cancelar-borrar-pagina"])
    text(doc, id, t.dialog.cancel);
  text(doc, "antes-titulo-borrar-pagina", t.deletePage.leaves.before);
  text(doc, "despues-titulo-borrar-pagina", t.deletePage.leaves.after);
}
