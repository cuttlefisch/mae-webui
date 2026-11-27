// SPDX-License-Identifier: GPL-3.0-or-later
// El buscador de nodos para enlazar (ADR-0014, paso 3: «enlace a otro nodo con un buscador»).
// Un <dialog> modal con un cuadro de búsqueda (combobox) y una lista (listbox): se escribe, se
// mueve con las flechas, Intro o Tab eligen y Escape cancela; también con el ratón. La opción activa
// la anuncia el lector de pantalla (aria-activedescendant).
//
// Los nodos son los del índice de la KB que ya tiene la página (ClientePestana.alIndice): ninguna
// petición al demonio por tecla, y nada que no esté en esa lista. Mientras no ha llegado, se dice;
// si llega (o cambia) con el buscador abierto, se busca otra vez. La búsqueda es la de difuso.ts; lo
// que casó se resalta y, si no fue el título, se enseña también lo que casó (un alias, una etiqueta
// o el ID).
import { buscarNodos, type Campo, type Encontrado } from "./difuso.ts";
import type { NodoEnlazable } from "./ordenes-cm.ts";

/** De dónde saca el buscador los nodos. */
export interface FuenteNodos {
  /** Los nodos de la KB, o null mientras la lista no ha llegado. */
  nodos(): readonly NodoEnlazable[] | null;
  /** Llama a `oyente` cada vez que cambian; devuelve cómo dejar de oír. */
  oir(oyente: () => void): () => void;
}

/** Una fuente que se llena con `poner` (la página, con cada índice que llega). */
export function fuenteDeNodos(): FuenteNodos & { poner(nodos: readonly NodoEnlazable[]): void } {
  let actuales: readonly NodoEnlazable[] | null = null;
  const oyentes = new Set<() => void>();
  return {
    nodos: () => actuales,
    oir(oyente) {
      oyentes.add(oyente);
      return () => {
        oyentes.delete(oyente);
      };
    },
    poner(nodos) {
      actuales = nodos;
      for (const o of oyentes) o();
    },
  };
}

/** Cuántos resultados se enseñan como mucho. */
export const MAXIMO_RESULTADOS = 20;

const DE_DONDE: Record<Exclude<Campo, "titulo">, string> = {
  alias: "alias",
  etiqueta: "etiqueta",
  id: "ID",
};

/** `texto` con los tramos de `resaltar` en <mark>. */
export function conResaltado(
  documento: Document,
  texto: string,
  resaltar: readonly (readonly [number, number])[],
): Node[] {
  const partes: Node[] = [];
  let i = 0;
  for (const [desde, hasta] of resaltar) {
    if (desde > i) partes.push(documento.createTextNode(texto.slice(i, desde)));
    const m = documento.createElement("mark");
    m.textContent = texto.slice(desde, hasta);
    partes.push(m);
    i = hasta;
  }
  if (i < texto.length) partes.push(documento.createTextNode(texto.slice(i)));
  return partes;
}

/** El contenido de una opción: el título (o el ID, sin título) y, si casó otra cosa, cuál. */
function contenidoDeOpcion(documento: Document, e: Encontrado): Node[] {
  const titulo = documento.createElement("span");
  titulo.className = "buscador-nodos-titulo";
  const sinTitulo = e.nodo.titulo === "";
  if (e.campo === "titulo" || (e.campo === "id" && sinTitulo)) {
    titulo.append(...conResaltado(documento, e.texto || e.nodo.id, e.resaltar));
    return [titulo];
  }
  titulo.textContent = sinTitulo ? e.nodo.id : e.nodo.titulo;
  const via = documento.createElement("span");
  via.className = "buscador-nodos-via";
  via.append(`${DE_DONDE[e.campo]}: `, ...conResaltado(documento, e.texto, e.resaltar));
  return [titulo, documento.createTextNode(" "), via];
}

let contador = 0;

/**
 * Abre el buscador sobre los nodos de `fuente` y resuelve con el nodo elegido, o null si se cancela.
 * El diálogo se quita del documento al cerrarse.
 */
export function abrirBuscador(
  padre: HTMLElement,
  fuente: FuenteNodos,
): Promise<NodoEnlazable | null> {
  const n = ++contador;
  const documento = padre.ownerDocument;
  const dialogo = documento.createElement("dialog");
  dialogo.className = "buscador-nodos";
  dialogo.setAttribute("aria-label", "Enlazar a otra página");
  const entrada = documento.createElement("input");
  // Texto, no "search": en un cuadro de búsqueda, Escape lo vacía en vez de cancelar.
  entrada.type = "text";
  entrada.setAttribute("role", "combobox");
  entrada.setAttribute("aria-autocomplete", "list");
  entrada.setAttribute("aria-label", "Buscar una página");
  entrada.autocomplete = "off";
  entrada.spellcheck = false;
  entrada.placeholder = "Buscar una página…";
  const lista = documento.createElement("ul");
  lista.id = `buscador-nodos-${String(n)}`;
  lista.setAttribute("role", "listbox");
  lista.setAttribute("aria-label", "Páginas");
  entrada.setAttribute("aria-controls", lista.id);
  // Lo que no es una opción (la lista que no ha llegado, nada que coincida), también para el lector
  // de pantalla.
  const estado = documento.createElement("p");
  estado.className = "buscador-nodos-estado";
  estado.setAttribute("role", "status");
  dialogo.append(entrada, lista, estado);
  padre.append(dialogo);

  let resultados: Encontrado[] = [];
  let activo = 0;
  const opcion = (i: number) => `${lista.id}-${String(i)}`;
  const marcarActivo = () => {
    lista.querySelectorAll("[role=option]").forEach((li, i) => {
      li.setAttribute("aria-selected", String(i === activo));
    });
    if (resultados.length > 0) {
      entrada.setAttribute("aria-activedescendant", opcion(activo));
      documento.getElementById(opcion(activo))?.scrollIntoView({ block: "nearest" });
    } else entrada.removeAttribute("aria-activedescendant");
  };
  const pintar = () => {
    const nodos = fuente.nodos();
    resultados = nodos ? buscarNodos(nodos, entrada.value, MAXIMO_RESULTADOS) : [];
    activo = Math.min(activo, Math.max(resultados.length - 1, 0));
    lista.replaceChildren(
      ...resultados.map((r, i) => {
        const li = documento.createElement("li");
        li.id = opcion(i);
        li.setAttribute("role", "option");
        li.append(...contenidoDeOpcion(documento, r));
        li.title = r.nodo.id;
        // Sin quitarle el foco al cuadro.
        li.addEventListener("mousedown", (e) => {
          e.preventDefault();
        });
        li.addEventListener("click", () => {
          cerrar(r.nodo);
        });
        return li;
      }),
    );
    entrada.setAttribute("aria-expanded", String(resultados.length > 0));
    estado.textContent =
      nodos === null
        ? "Cargando la lista de páginas…"
        : resultados.length === 0
          ? "Ninguna página coincide."
          : "";
    marcarActivo();
  };

  let resolver: (n: NodoEnlazable | null) => void = () => undefined;
  const resultado = new Promise<NodoEnlazable | null>((r) => {
    resolver = r;
  });
  let elegido: NodoEnlazable | null = null;
  const dejarDeOir = fuente.oir(pintar);
  let acabado = false;
  const acabar = () => {
    if (acabado) return;
    acabado = true;
    dejarDeOir();
    dialogo.remove();
    resolver(elegido);
  };
  // Al cerrarlo nosotros, se acaba en el acto: quien espera (abrirEnlace) vuelve a la selección del
  // editor antes de que llegue otra tecla. El «close» del <dialog> llega en otra tarea (Chromium), y
  // el foco ya está de vuelta en el editor: lo que se escribiera entretanto quedaba detrás del cursor
  // al volver la selección (27/11). El «close», solo si se cierra de otra forma.
  const cerrar = (nodo: NodoEnlazable | null) => {
    elegido = nodo;
    dialogo.close();
    acabar();
  };
  dialogo.addEventListener("close", acabar);
  entrada.addEventListener("input", () => {
    activo = 0;
    pintar();
  });
  entrada.addEventListener("keydown", (e) => {
    // Mientras se compone un carácter (un método de entrada), las teclas son suyas.
    if (e.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (resultados.length === 0) return;
      const paso = e.key === "ArrowDown" ? 1 : -1;
      activo = (activo + paso + resultados.length) % resultados.length;
      marcarActivo();
    } else if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) {
      e.preventDefault();
      const r = resultados[activo];
      if (r) cerrar(r.nodo);
    } else if (e.key === "Tab") {
      // Mayús+Tab: el foco no sale del cuadro (el diálogo es modal).
      e.preventDefault();
    } else if (e.key === "Escape") {
      // Sin dejarlo al <dialog>: así se cierra igual en todos los navegadores.
      e.preventDefault();
      cerrar(null);
    }
  });
  pintar();
  dialogo.showModal();
  entrada.focus();
  return resultado;
}
