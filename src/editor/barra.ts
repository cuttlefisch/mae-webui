// SPDX-License-Identifier: GPL-3.0-or-later
// La barra de formato (ADR-0014, paso 3): un botón por orden (ordenes-cm.ts), con su atajo de
// título. Se ve solo con el formato a la vista y se desactiva en solo lectura. Un botón no se lleva
// el foco ni la selección del editor: la orden se aplica a lo seleccionado y el foco vuelve al texto.
import type { EditorView } from "@codemirror/view";
import { ORDENES } from "./ordenes-cm.ts";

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

export function montarBarra(contenedor: HTMLElement, vista: () => EditorView | undefined): Barra {
  contenedor.setAttribute("role", "group");
  contenedor.setAttribute("aria-label", "Formato");
  const botones = ORDENES.map((o) => {
    const b = document.createElement("button");
    b.type = "button";
    b.id = `orden-${o.id}`;
    b.textContent = o.texto;
    b.title = `${o.texto} (${o.rotulo})`;
    b.setAttribute("aria-keyshortcuts", ariaDeAtajo(o.atajo));
    // Sin quitarle el foco ni la selección al editor.
    b.addEventListener("mousedown", (e) => {
      e.preventDefault();
    });
    b.addEventListener("click", () => {
      const v = vista();
      if (!v) return;
      o.orden(v);
      v.focus();
    });
    contenedor.append(b);
    return b;
  });
  return {
    pintar(activo, soloLectura) {
      contenedor.hidden = !activo;
      for (const b of botones) b.disabled = soloLectura;
    },
  };
}
