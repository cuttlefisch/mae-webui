// SPDX-License-Identifier: GPL-3.0-or-later
// Los enlaces al pegar y al soltar en el editor (enlaces-pegar.ts tiene las cuentas):
// - a: al arrastrar, una marca sigue al puntero donde caería (dropCursor de CodeMirror), y lo soltado
//   cae ahí;
// - b: lo pegado va al cursor o en lugar de la selección (lo de CodeMirror);
// - c: mover un enlace dentro de la página es una sola transacción (lo de CodeMirror: «move.drop»), que
//   un solo deshacer devuelve;
// - d: nada cae dentro de los [[…]] de otro enlace, en un cajón ni en una línea de ancla: se niega y se
//   dice por qué;
// - e y f: una dirección de una página (o de un encabezado) de este sitio y esta KB se pega o se suelta
//   como [[…]] en la forma del repositorio, con un texto que quien edita ya puede leer;
// - g: lo que cae al principio de un cajón oculto va detrás de su :END: (formato-cm.ts, detrasDelCajon).
import { EditorState, type Extension } from "@codemirror/state";
import { dropCursor, EditorView } from "@codemirror/view";
import {
  destinoDeDireccion,
  destinoOrg,
  sitioProhibido,
  TEXTO_SITIO_PROHIBIDO,
  textoPorOmision,
} from "./enlaces-pegar.ts";
import { descripcionDeEnlace } from "./ordenes-cm.ts";

export interface OpcionesEnlaces {
  /** El origen de las direcciones del sitio (el de la página). */
  origen: string;
  kb: string;
  /** El id de la página que se edita. */
  actual: () => string;
  /** El título de una página del índice de quien edita (lo que ya puede leer), o undefined. */
  titulo: (pagina: string) => string | undefined;
  /** Para decir por qué algo no cae donde se soltó o se pegó. */
  avisar: (texto: string) => void;
}

/** El enlace de org que sale de pegar o soltar `direccion` sobre `seleccion`, o null si no es del sitio. */
export function enlaceDePegado(
  direccion: string,
  seleccion: string,
  doc: string,
  o: OpcionesEnlaces,
): string | null {
  const d = destinoDeDireccion(direccion, o.origen, o.kb);
  if (d === null) return null;
  const texto = textoPorOmision(d, {
    seleccion,
    actual: o.actual(),
    doc,
    titulo: o.titulo,
    direccion,
  });
  return `[[${destinoOrg(d, o.actual())}][${descripcionDeEnlace(texto)}]]`;
}

/** Lo que trae un arrastre o un pegado: la dirección (text/uri-list) o el texto. */
function textoDe(dt: DataTransfer | null): string {
  if (!dt) return "";
  const uris = dt.getData("text/uri-list");
  const primera = uris.split(/\r?\n/).find((l) => l.trim() !== "" && !l.startsWith("#"));
  return primera ?? dt.getData("text/plain");
}

export function enlacesAlPegar(o: OpcionesEnlaces): Extension {
  const negar = (view: EditorView, pos: number): boolean => {
    const porQue = sitioProhibido(view.state.doc.toString(), pos);
    if (porQue === null) return false;
    o.avisar(TEXTO_SITIO_PROHIBIDO[porQue]);
    return true;
  };
  return [
    dropCursor(),
    EditorView.domEventHandlers({
      paste(e, view) {
        // En los dos modos (con el formato a la vista o el texto tal cual); solo no si no se puede escribir.
        if (view.state.readOnly) return false;
        const sel = view.state.selection.main;
        const enlace = enlaceDePegado(
          textoDe(e.clipboardData),
          view.state.sliceDoc(sel.from, sel.to),
          view.state.doc.toString(),
          o,
        );
        if (enlace === null) return false;
        e.preventDefault();
        if (negar(view, sel.from)) return true;
        view.dispatch({
          changes: { from: sel.from, to: sel.to, insert: enlace },
          selection: { anchor: sel.from + enlace.length },
          userEvent: "input.paste",
          scrollIntoView: true,
        });
        return true;
      },
      drop(e, view) {
        // En los dos modos (con el formato a la vista o el texto tal cual); solo no si no se puede escribir.
        if (view.state.readOnly) return false;
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
        if (pos === null) return false;
        const enlace = enlaceDePegado(textoDe(e.dataTransfer), "", view.state.doc.toString(), o);
        if (enlace === null) {
          // Un arrastre de dentro (mover texto): CodeMirror lo hace; aquí solo la regla d.
          if (negar(view, pos)) {
            e.preventDefault();
            return true;
          }
          return false;
        }
        e.preventDefault();
        if (negar(view, pos)) return true;
        view.dispatch({
          changes: { from: pos, insert: enlace },
          selection: { anchor: pos + enlace.length },
          userEvent: "input.drop",
          scrollIntoView: true,
        });
        view.focus();
        return true;
      },
    }),
    // La regla d también para lo que inserte otro camino (un pegado de texto que lleva un enlace).
    EditorState.transactionFilter.of((tr) => {
      if (!tr.docChanged || !(tr.isUserEvent("input.paste") || tr.isUserEvent("move.drop")))
        return tr;
      const hallado: { porQue: ReturnType<typeof sitioProhibido> } = { porQue: null };
      const antes = tr.startState.doc.toString();
      tr.changes.iterChanges((desde, _hasta, _a, _b, texto) => {
        if (hallado.porQue === null && /\[\[/.test(texto.toString()))
          hallado.porQue = sitioProhibido(antes, desde);
      });
      if (hallado.porQue === null) return tr;
      o.avisar(TEXTO_SITIO_PROHIBIDO[hallado.porQue]);
      return [];
    }),
  ];
}
