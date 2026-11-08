// SPDX-License-Identifier: GPL-3.0-or-later
// Los cursores de los demás en CodeMirror (presencia): un campo del estado con el de cada uno
// (por su sesión del demonio), que se mueve con lo que se escribe, y su dibujo: la selección marcada
// y un cursor con el nombre. Solo de vista: nunca cambian el texto.
import { type EditorState, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";

/** El cursor de otro, en posiciones del texto de esta pestaña. */
export interface CursorRemoto {
  quien: number;
  nombre: string;
  anchor: number;
  head: number;
}

export const ponerPresencia = StateEffect.define<CursorRemoto>();
export const quitarPresencia = StateEffect.define<number>();

/** Cuántos colores hay (estilos.css: .cm-presencia-0 … -5). */
const COLORES = 6;

class Cursor extends WidgetType {
  readonly nombre: string;
  readonly color: number;
  constructor(nombre: string, color: number) {
    super();
    this.nombre = nombre;
    this.color = color;
  }
  override eq(otro: Cursor): boolean {
    return otro.nombre === this.nombre && otro.color === this.color;
  }
  toDOM(): HTMLElement {
    const el = document.createElement("span");
    el.className = `cm-presencia-cursor cm-presencia-${String(this.color)}`;
    el.dataset["nombre"] = this.nombre;
    el.setAttribute("aria-label", `cursor de ${this.nombre}`);
    return el;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

function decorar(cursores: ReadonlyMap<number, CursorRemoto>): DecorationSet {
  const rangos = [];
  for (const c of cursores.values()) {
    const color = c.quien % COLORES;
    const desde = Math.min(c.anchor, c.head);
    const hasta = Math.max(c.anchor, c.head);
    if (desde < hasta) {
      rangos.push(
        Decoration.mark({ class: `cm-presencia-seleccion cm-presencia-${String(color)}` }).range(
          desde,
          hasta,
        ),
      );
    }
    rangos.push(Decoration.widget({ widget: new Cursor(c.nombre, color), side: 1 }).range(c.head));
  }
  return Decoration.set(rangos, true);
}

export const presencias = StateField.define<ReadonlyMap<number, CursorRemoto>>({
  create: () => new Map(),
  update(valor, tr) {
    let m = valor;
    if (tr.docChanged) {
      m = new Map(
        [...m].map(([k, c]) => [
          k,
          { ...c, anchor: tr.changes.mapPos(c.anchor), head: tr.changes.mapPos(c.head) },
        ]),
      );
    }
    for (const e of tr.effects) {
      if (e.is(ponerPresencia)) {
        const largo = tr.state.doc.length;
        const dentro = (p: number) => Math.max(0, Math.min(largo, p));
        if (m === valor) m = new Map(m);
        (m as Map<number, CursorRemoto>).set(e.value.quien, {
          ...e.value,
          anchor: dentro(e.value.anchor),
          head: dentro(e.value.head),
        });
      } else if (e.is(quitarPresencia) && m.has(e.value)) {
        if (m === valor) m = new Map(m);
        (m as Map<number, CursorRemoto>).delete(e.value);
      }
    }
    return m;
  },
  provide: (campo) => EditorView.decorations.from(campo, decorar),
});

/** Los cursores de los demás que enseña un estado (para la vista y las pruebas). */
export function cursoresDe(estado: EditorState): readonly CursorRemoto[] {
  return [...(estado.field(presencias, false)?.values() ?? [])];
}
