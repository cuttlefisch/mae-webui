// SPDX-License-Identifier: GPL-3.0-or-later
// El enrutador de la carcasa (ADR-0020): un clic en un enlace a otra vista de la misma KB no recarga
// la página, cambia la URL (History API) y pinta esa vista; atrás y adelante, también. Los enlaces son
// <a href> de verdad: lo que el enrutador no toma (con una tecla de modificación o el botón central,
// con target o download, a otro origen, a otra KB o a la página de la clave) lo hace el navegador como
// siempre.

/** Si un clic es de los que el navegador haría a su manera (otra pestaña, descargar…). */
export function clicPropio(e: {
  defaultPrevented: boolean;
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): boolean {
  return e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;
}

export interface OpcionesEnrutador {
  /** Si la URL es de una vista que pinta esta carcasa sin recargar. */
  esDeAqui(url: URL): boolean;
  /** Pinta la vista de la URL (ya puesta en la barra de direcciones). */
  ir(url: URL, como: "clic" | "historia"): void;
}

/** Engancha el enrutador a `documento` y `ventana`; devuelve cómo soltarlo. */
export function enrutar(o: OpcionesEnrutador, ventana: Window = window): () => void {
  const documento = ventana.document;
  const alClic = (e: MouseEvent) => {
    if (clicPropio(e)) return;
    const destino = e.target instanceof Element ? e.target.closest("a[href]") : null;
    if (!(destino instanceof HTMLAnchorElement)) return;
    if (destino.hasAttribute("download")) return;
    const objetivo = destino.getAttribute("target");
    if (objetivo !== null && objetivo !== "" && objetivo !== "_self") return;
    const url = new URL(destino.href);
    if (url.origin !== ventana.location.origin) return;
    // Solo el ancla cambia: lo hace el navegador (saltar dentro de la página).
    const aqui = new URL(ventana.location.href);
    if (url.pathname === aqui.pathname && url.search === aqui.search && url.hash !== "") return;
    if (!o.esDeAqui(url)) return;
    e.preventDefault();
    if (url.href !== aqui.href) ventana.history.pushState(null, "", url.href);
    o.ir(url, "clic");
  };
  const alVolver = () => {
    o.ir(new URL(ventana.location.href), "historia");
  };
  documento.addEventListener("click", alClic);
  ventana.addEventListener("popstate", alVolver);
  return () => {
    documento.removeEventListener("click", alClic);
    ventana.removeEventListener("popstate", alVolver);
  };
}
