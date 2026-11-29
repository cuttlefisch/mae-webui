// SPDX-License-Identifier: GPL-3.0-or-later
// La barra de formato (ADR-0014, paso 3): un botón por orden (ordenes-cm.ts), con su atajo de
// título. Se ve solo editando (vista-nodo.ts) y con el formato a la vista, y se desactiva en solo
// lectura. Un botón no se lleva el foco ni la selección del editor: la orden se aplica a lo
// seleccionado y el foco vuelve al texto.
import type { EditorView } from "@codemirror/view";
import { crearIcono } from "../componentes/iconos.ts";
import { uiLanguage } from "./idioma.ts";
import { abrirEnlace, type NodoEnlazable, ORDENES } from "./ordenes-cm.ts";
import { PAGE_TEXT } from "./textos-pagina.ts";

export interface Barra {
  /** Se ve con el modo puesto; sus botones, desactivados en solo lectura. */
  pintar(activo: boolean, soloLectura: boolean): void;
}

/**
 * Si la barra no cabe (en el teléfono, se desplaza de lado): marca por qué borde sigue
 * (data-sigue-derecha, data-sigue-izquierda), y estilos.css lo funde, para que un botón cortado se lea
 * como «hay más», no como roto. Una vez por barra.
 */
function watchOverflow(bar: HTMLElement, content: HTMLElement): void {
  if (bar.dataset["vigilada"] === "1") return;
  bar.dataset["vigilada"] = "1";
  const paint = () => {
    const rest = bar.scrollWidth - bar.clientWidth - bar.scrollLeft;
    bar.dataset["sigueDerecha"] = String(rest > 1);
    bar.dataset["sigueIzquierda"] = String(bar.scrollLeft > 1);
  };
  bar.addEventListener("scroll", paint, { passive: true });
  // La barra no cambia de tamaño cuando se llena o se enseña el formato: su contenido sí.
  const observer = new ResizeObserver(paint);
  observer.observe(bar);
  observer.observe(content);
  paint();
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
  contenedor.setAttribute("aria-label", PAGE_TEXT[uiLanguage()].formattingGroup);
  // Lo que se desplaza es la barra entera (.barra, con el formato y la vista), no este grupo.
  watchOverflow(contenedor.closest<HTMLElement>(".barra") ?? contenedor, contenedor);
  // Los botones por grupos y con su icono (del spike de UX); el nombre, en aria-label y title, y a la
  // vista solo en pantallas anchas (estilos.css, .rotulo).
  const GRUPOS: Record<string, string> = {
    parrafo: "bloque",
    "titulo-1": "bloque",
    "titulo-2": "bloque",
    "titulo-3": "bloque",
    negrita: "enfasis",
    cursiva: "enfasis",
    lista: "listas",
    casilla: "listas",
    tabla: "listas",
    enlace: "enlaces",
  };
  const grupos = new Map<string, HTMLElement>();
  const grupoDe = (id: string) => {
    const nombre = GRUPOS[id] ?? "otros";
    let g = grupos.get(nombre);
    if (!g) {
      g = document.createElement("div");
      g.className = "grupo";
      g.setAttribute("role", "group");
      contenedor.append(g);
      grupos.set(nombre, g);
    }
    return g;
  };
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
    b.append(crearIcono(id));
    const r = document.createElement("span");
    r.className = "rotulo";
    r.textContent = texto;
    b.append(r);
    b.setAttribute("aria-label", texto);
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
    grupoDe(id).append(b);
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
