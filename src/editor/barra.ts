// SPDX-License-Identifier: GPL-3.0-or-later
// La barra de formato (ADR-0014, paso 3): un botón por orden (ordenes-cm.ts), con su atajo de
// título. Se ve solo con el formato a la vista y se desactiva en solo lectura. Un botón no se lleva
// el foco ni la selección del editor: la orden se aplica a lo seleccionado y el foco vuelve al texto.
import type { EditorView } from "@codemirror/view";
import { abrirEnlace, type NodoEnlazable, ORDENES } from "./ordenes-cm.ts";

export interface Barra {
  /** Se ve con el modo puesto; sus botones, desactivados en solo lectura. */
  pintar(activo: boolean, soloLectura: boolean): void;
}

/** Un atajo de CodeMirror («Mod-Shift-8») como lo pide aria-keyshortcuts («Control+Shift+8»). */
export function ariaDeAtajo(atajo: string): string {
  return atajo
    .split("-")
    .map((p) => (p === "Mod" ? "Control" : p.length === 1 ? p.toUpperCase() : p))
    .join("+");
}

export function montarBarra(
  contenedor: HTMLElement,
  vista: () => EditorView | undefined,
  elegirNodo?: () => Promise<NodoEnlazable | null>,
): Barra {
  contenedor.setAttribute("role", "group");
  contenedor.setAttribute("aria-label", "Formato");
  const boton = (
    id: string,
    texto: string,
    atajo: string,
    rotulo: string,
    accion: (v: EditorView) => void,
  ) => {
    const b = document.createElement("button");
    b.type = "button";
    b.id = `orden-${id}`;
    b.textContent = texto;
    b.title = `${texto} (${rotulo})`;
    b.setAttribute("aria-keyshortcuts", ariaDeAtajo(atajo));
    // Sin quitarle el foco ni la selección al editor.
    b.addEventListener("mousedown", (e) => {
      e.preventDefault();
    });
    b.addEventListener("click", () => {
      const v = vista();
      if (!v) return;
      accion(v);
    });
    contenedor.append(b);
    return b;
  };
  const botones = ORDENES.map((o) =>
    boton(o.id, o.texto, o.atajo, o.rotulo, (v) => {
      o.orden(v);
      v.focus();
    }),
  );
  // El enlace a otro nodo: abre el buscador; el foco vuelve al editor al cerrarlo.
  if (elegirNodo)
    botones.push(boton("enlace", "Enlace", "Mod-k", "Ctrl+K", (v) => abrirEnlace(v, elegirNodo)));
  return {
    pintar(activo, soloLectura) {
      contenedor.hidden = !activo;
      for (const b of botones) b.disabled = soloLectura;
    },
  };
}
