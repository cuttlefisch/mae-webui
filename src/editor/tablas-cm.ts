// SPDX-License-Identifier: GPL-3.0-or-later
// Las tablas de org en el editor (decisión del 2026-11-28): sus líneas, en letra de ancho fijo y sin
// partirse (se desplazan de lado); y la tabla, alineada en el texto (tablas.ts) cuando quien edita
// termina con una fila, como org-table-align:
// - Tab y Mayús+Tab ya la alinean (ordenes-cm.ts, celdaSiguiente, con el formato a la vista); de
//   ahí salen también qué es una línea de tabla y cómo se alinea (una sola fuente: la de mae-org).
// - Al salir el cursor de una fila de una tabla que quien edita cambió (Intro, una flecha, un clic),
//   la tabla se alinea.
// Solo lo que escribe, pega o suelta quien edita en esta pestaña: un cambio de otro (la coedición)
// nunca alinea nada (cada pestaña alinea lo suyo). Es la única excepción a «la vista no cambia los
// bytes», pedida: las barras en columna también en el texto.
import { isolateHistory } from "@codemirror/commands";
import {
  type EditorState,
  type Extension,
  RangeSetBuilder,
  type Transaction,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import { alinearTabla, esLineaDeTabla } from "./ordenes-cm.ts";

/** Lo que escribe quien edita (y no un cambio de otro, que llega sin estos eventos). */
const DE_QUIEN_EDITA = ["input", "paste", "drop", "move", "delete"] as const;
const deQuienEdita = (tr: Transaction) => DE_QUIEN_EDITA.some((e) => tr.isUserEvent(e));

/** Los límites (en números de línea de CodeMirror, desde 1) de la tabla de la línea `n`, o null. */
function tablaDe(state: EditorState, n: number): { desde: number; hasta: number } | null {
  const doc = state.doc;
  if (n < 1 || n > doc.lines || !esLineaDeTabla(doc.line(n).text)) return null;
  let desde = n;
  while (desde > 1 && esLineaDeTabla(doc.line(desde - 1).text)) desde--;
  let hasta = n;
  while (hasta < doc.lines && esLineaDeTabla(doc.line(hasta + 1).text)) hasta++;
  return { desde, hasta };
}

/** La transacción que alinea la tabla de la línea `n` (solo las líneas que cambian), o null si ya lo está. */
export function alinearEn(
  state: EditorState,
  n: number,
): { changes: { from: number; to: number; insert: string }[] } | null {
  const t = tablaDe(state, n);
  if (t === null) return null;
  const doc = state.doc;
  const antes: string[] = [];
  for (let i = t.desde; i <= t.hasta; i++) antes.push(doc.line(i).text);
  const despues = alinearTabla(antes);
  const changes = despues.flatMap((texto, i) => {
    if (texto === antes[i]) return [];
    const l = doc.line(t.desde + i);
    return [{ from: l.from, to: l.to, insert: texto }];
  });
  return changes.length === 0 ? null : { changes };
}

const lineaDeTabla = Decoration.line({ class: "cm-tabla" });

function decoraciones(view: EditorView): DecorationSet {
  const b = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    for (let p = from; p <= to;) {
      const l = view.state.doc.lineAt(p);
      if (esLineaDeTabla(l.text)) b.add(l.from, l.from, lineaDeTabla);
      p = l.to + 1;
    }
  }
  return b.finish();
}

/** Las tablas en el editor: su aspecto y su alineación (arriba). */
export function tablas(): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      /** Una posición en la fila que quien edita cambió y aún no se alineó. */
      tocada: number | null = null;
      constructor(view: EditorView) {
        this.decorations = decoraciones(view);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged) this.decorations = decoraciones(u.view);
        if (this.tocada !== null && u.docChanged) this.tocada = u.changes.mapPos(this.tocada);
        for (const tr of u.transactions) {
          if (!tr.docChanged || !deQuienEdita(tr) || tr.isUserEvent("input.tabla")) continue;
          const doc = tr.state.doc;
          tr.changes.iterChangedRanges((_a, _b, desde) => {
            const l = doc.lineAt(desde);
            if (esLineaDeTabla(l.text)) this.tocada = l.from;
            // Intro en una fila: la fila tocada es la de antes.
            else if (l.number > 1 && esLineaDeTabla(doc.line(l.number - 1).text))
              this.tocada = doc.line(l.number - 1).from;
          });
        }
        if (this.tocada === null) return;
        const doc = u.state.doc;
        if (this.tocada > doc.length) {
          this.tocada = null;
          return;
        }
        const filaTocada = doc.lineAt(this.tocada).number;
        const filaCursor = doc.lineAt(u.state.selection.main.head).number;
        if (filaCursor === filaTocada) return;
        // El cursor salió de la fila: se alinea su tabla (fuera de la actualización: no se puede
        // despachar dentro).
        this.tocada = null;
        const view = u.view;
        queueMicrotask(() => {
          // En los dos modos (con el formato a la vista o el texto tal cual): siempre alineada.
          if (filaTocada > view.state.doc.lines || view.state.readOnly) return;
          const a = alinearEn(view.state, filaTocada);
          // Un paso propio en el historial: deshacer quita primero la alineación, después lo escrito.
          if (a !== null)
            view.dispatch({
              ...a,
              userEvent: "input.tabla",
              annotations: isolateHistory.of("full"),
            });
        });
      }
    },
    { decorations: (v) => v.decorations },
  );
  return [
    plugin,
    EditorView.baseTheme({
      ".cm-line.cm-tabla": {
        fontFamily: "var(--fuente-fija, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace)",
        whiteSpace: "pre",
        overflowWrap: "normal",
      },
    }),
  ];
}
