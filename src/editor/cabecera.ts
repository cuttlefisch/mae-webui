// SPDX-License-Identifier: GPL-3.0-or-later
// La cabecera del nodo encima del cuerpo (ADR-0016): hoy, el título. Liga un <input> con el
// controlador de la pestaña (pestana.ts): lo que se escribe sale como cambio del título, y lo que
// llega de otros se pinta sin mover el cursor de quien escribe (se lleva por encima del cambio).
// Mientras se compone un carácter (un método de entrada), el campo no se pinta: se pinta al terminar
// (lo que se va escribiendo sí sale, como cualquier cambio).
// Al terminar, lo compuesto se recoge primero: hay navegadores que dan el último «input» después de
// «compositionend» (Firefox con Playwright), y pintar antes lo borraría.
import { diferencia } from "./campos.ts";
import type { NodoEnPestana } from "./pestana.ts";

/** Lo que la cabecera usa de un <input> (las pruebas le dan uno de mentira). */
export interface CampoTexto {
  value: string;
  readOnly: boolean;
  selectionStart: number | null;
  selectionEnd: number | null;
  setSelectionRange(desde: number, hasta: number): void;
  addEventListener(
    tipo: "input" | "compositionstart" | "compositionend" | "blur",
    f: () => void,
  ): void;
  setAttribute(nombre: string, valor: string): void;
}

export interface Cabecera {
  /** Pinta lo que haya cambiado (el título, el modo). */
  pintar(): void;
}

/** `enfocado`: si el campo tiene el foco (para llevar el cursor por encima de lo que llega). */
export function montarCabecera(
  titulo: CampoTexto,
  nodo: NodoEnPestana,
  enfocado: () => boolean,
): Cabecera {
  // Lo que el campo enseña desde lo último que se pintó o se escribió: la base de lo que se escriba.
  let mostrado = nodo.titulo;
  let componiendo = false;
  titulo.value = mostrado;
  const pintar = () => {
    const soloLectura = nodo.modo.soloLectura || nodo.modo.parado !== undefined;
    titulo.readOnly = soloLectura;
    titulo.setAttribute("aria-readonly", String(soloLectura));
    if (componiendo) return;
    const t = nodo.titulo;
    if (t === titulo.value) {
      mostrado = t;
      return;
    }
    const cambio = diferencia(titulo.value, t);
    const desde = titulo.selectionStart;
    const hasta = titulo.selectionEnd;
    titulo.value = t;
    mostrado = t;
    if (enfocado() && desde !== null && hasta !== null) {
      titulo.setSelectionRange(cambio.mapPos(desde, 1), cambio.mapPos(hasta, 1));
    }
  };
  const recoger = () => {
    if (titulo.value === mostrado) return;
    nodo.editarTitulo(mostrado, titulo.value);
    mostrado = titulo.value;
  };
  titulo.addEventListener("input", () => {
    recoger();
    pintar();
  });
  titulo.addEventListener("compositionstart", () => {
    componiendo = true;
  });
  titulo.addEventListener("compositionend", () => {
    componiendo = false;
    recoger();
    pintar();
  });
  // Un navegador que no da «compositionend» (se pierde el foco a media composición) no deja el
  // campo sin pintar para siempre.
  titulo.addEventListener("blur", () => {
    if (!componiendo) return;
    componiendo = false;
    recoger();
    pintar();
  });
  nodo.alCambiarTitulo = pintar;
  pintar();
  return { pintar };
}
