// SPDX-License-Identifier: GPL-3.0-or-later
// La vista de CodeMirror de un nodo en una pestaña: liga el controlador de la pestaña (pestana.ts)
// con una EditorView, con historial (deshacer) y el mapa de teclas de siempre, el resaltado de
// mae-org y el modo de formato a la vista, con sus atajos. Las decoraciones son solo de vista.
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import type { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { formatoALaVista, type OpcionesFormato } from "./formato-cm.ts";
import { atajoEnlace, atajosFormato, type NodoEnlazable } from "./ordenes-cm.ts";
import type { NodoEnPestana } from "./pestana.ts";
import { resaltado, type Resaltador } from "./resaltado-cm.ts";
import { tablas } from "./tablas-cm.ts";
import { avisarCambiosDeTexto } from "./vista-previa.ts";
import { enlacesAlPegar, type OpcionesEnlaces } from "./enlaces-pegar-cm.ts";

/**
 * Lo que se añade al estado de un nodo en la vista (se da al abrir, ClientePestana.abrir).
 * `alCambiarTexto`, si se da, se llama con cada cambio del texto y con cada estado nuevo (la vista
 * previa). `formato`, si se da, añade el modo de formato a la vista (formato-cm.ts).
 */
export function extensionesDeVista(
  resaltar: Resaltador,
  alCambiarTexto?: () => void,
  formato?: OpcionesFormato,
  elegirNodo?: () => Promise<NodoEnlazable | null>,
  enlaces?: OpcionesEnlaces,
) {
  return [
    history(),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    EditorView.lineWrapping,
    resaltado(resaltar),
    tablas(),
    ...(formato ? [formatoALaVista(formato), atajosFormato] : []),
    ...(formato && elegirNodo ? [atajoEnlace(elegirNodo)] : []),
    ...(alCambiarTexto ? [avisarCambiosDeTexto(alCambiarTexto)] : []),
    ...(enlaces ? [enlacesAlPegar(enlaces)] : []),
  ];
}

export function crearVista(
  padre: HTMLElement,
  nodo: NodoEnPestana,
  estado: EditorState,
): EditorView {
  const vista = new EditorView({
    state: estado,
    parent: padre,
    // Tras cada cambio del texto (los de la pestaña; los que llegan no dejan nada que mandar),
    // manda lo que falte al SharedWorker.
    dispatchTransactions: (trs, v) => {
      v.update(trs);
      if (trs.some((tr) => tr.docChanged)) nodo.trasCambio();
      // El cursor, a los demás (presencia): solo el de la pestaña con el foco.
      if (v.hasFocus && trs.some((tr) => tr.selection !== undefined || tr.docChanged)) {
        nodo.trasCursor();
      }
    },
  });
  nodo.ligar(vista);
  // Al ganar el foco, aunque el cursor no se haya movido: entretanto pudo mandar otra pestaña.
  vista.contentDOM.addEventListener("focus", () => {
    nodo.trasCursor(true);
  });
  vista.contentDOM.addEventListener("blur", () => {
    nodo.sinFoco();
  });
  return vista;
}
