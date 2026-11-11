// SPDX-License-Identifier: GPL-3.0-or-later
// El buscador de nodos para enlazar (ADR-0014, paso 3: «enlace a otro nodo con un buscador»).
// Un <dialog> modal con un cuadro de búsqueda (combobox) y una lista (listbox): se escribe, se
// mueve con las flechas, Intro elige y Escape cancela; también con el ratón. Los nodos son los del
// índice de la KB que ya tiene la página (ClientePestana.alIndice).
//
// La búsqueda no distingue mayúsculas ni acentos, pide todas las palabras escritas (en el título o
// en el ID), y pone primero los títulos que empiezan por lo escrito.
import type { NodoEnlazable } from "./ordenes-cm.ts";

/** Sin mayúsculas ni marcas diacríticas: «Página» y «pagina» son lo mismo para buscar. */
export function normalizar(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Los nodos que casan con `consulta`, los mejores primero, hasta `maximo`. */
export function filtrarNodos(
  nodos: readonly NodoEnlazable[],
  consulta: string,
  maximo = 20,
): NodoEnlazable[] {
  const palabras = normalizar(consulta).split(/\s+/).filter(Boolean);
  const q = palabras.join(" ");
  const casan = nodos.filter((n) => {
    const t = `${normalizar(n.titulo)} ${normalizar(n.id)}`;
    return palabras.every((p) => t.includes(p));
  });
  const empieza = (n: NodoEnlazable) => (q !== "" && normalizar(n.titulo).startsWith(q) ? 0 : 1);
  return casan
    .sort((a, b) => empieza(a) - empieza(b) || a.titulo.localeCompare(b.titulo, "es"))
    .slice(0, maximo);
}

let contador = 0;

/**
 * Abre el buscador sobre `nodos()` y resuelve con el nodo elegido, o null si se cancela. El
 * diálogo se quita del documento al cerrarse.
 */
export function abrirBuscador(
  padre: HTMLElement,
  nodos: () => readonly NodoEnlazable[],
): Promise<NodoEnlazable | null> {
  const n = ++contador;
  const dialogo = document.createElement("dialog");
  dialogo.className = "buscador-nodos";
  dialogo.setAttribute("aria-label", "Enlazar a otra página");
  const entrada = document.createElement("input");
  entrada.type = "search";
  entrada.setAttribute("role", "combobox");
  entrada.setAttribute("aria-expanded", "true");
  entrada.setAttribute("aria-autocomplete", "list");
  entrada.setAttribute("aria-label", "Buscar una página");
  entrada.placeholder = "Buscar una página…";
  const lista = document.createElement("ul");
  lista.id = `buscador-nodos-${String(n)}`;
  lista.setAttribute("role", "listbox");
  lista.setAttribute("aria-label", "Páginas");
  entrada.setAttribute("aria-controls", lista.id);
  dialogo.append(entrada, lista);
  padre.append(dialogo);

  let resultados: NodoEnlazable[] = [];
  let activo = 0;
  const pintar = () => {
    resultados = filtrarNodos(nodos(), entrada.value);
    activo = Math.min(activo, Math.max(resultados.length - 1, 0));
    lista.replaceChildren(
      ...resultados.map((r, i) => {
        const li = document.createElement("li");
        li.id = `${lista.id}-${String(i)}`;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", String(i === activo));
        li.textContent = r.titulo || r.id;
        li.title = r.id;
        // Sin quitarle el foco al cuadro.
        li.addEventListener("mousedown", (e) => {
          e.preventDefault();
        });
        li.addEventListener("click", () => {
          cerrar(r);
        });
        return li;
      }),
    );
    if (resultados.length > 0)
      entrada.setAttribute("aria-activedescendant", `${lista.id}-${String(activo)}`);
    else entrada.removeAttribute("aria-activedescendant");
  };

  let resolver: (n: NodoEnlazable | null) => void = () => undefined;
  const resultado = new Promise<NodoEnlazable | null>((r) => {
    resolver = r;
  });
  let elegido: NodoEnlazable | null = null;
  const cerrar = (nodo: NodoEnlazable | null) => {
    elegido = nodo;
    dialogo.close();
  };
  dialogo.addEventListener("close", () => {
    dialogo.remove();
    resolver(elegido);
  });
  entrada.addEventListener("input", () => {
    activo = 0;
    pintar();
  });
  entrada.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (resultados.length === 0) return;
      const paso = e.key === "ArrowDown" ? 1 : -1;
      activo = (activo + paso + resultados.length) % resultados.length;
      pintar();
    } else if (e.key === "Enter") {
      e.preventDefault();
      const r = resultados[activo];
      if (r) cerrar(r);
    }
    // Escape: el propio <dialog> se cancela y se cierra (sin elegir nada).
  });
  pintar();
  dialogo.showModal();
  entrada.focus();
  return resultado;
}
