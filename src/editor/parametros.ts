// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que comparten las páginas del editor (el índice y el editor de un nodo): el
// editor, la KB y el puerto del puente salen de la URL, y con ellos el SharedWorker (uno por
// navegador, editor, KB y puente: el nombre lo dice, ADR-0004) y los enlaces entre las páginas.

export interface Parametros {
  editor: string;
  kb: string;
  puerto: string;
  /** El puente de ese editor. */
  url: string;
}

export function leerParametros(busqueda: string): Parametros {
  const p = new URLSearchParams(busqueda);
  const editor = p.get("editor") ?? "editor-a";
  const kb = p.get("kb") ?? "demo";
  const puerto = p.get("puente") ?? "9474";
  return { editor, kb, puerto, url: `ws://127.0.0.1:${puerto}/${editor}` };
}

/** El nombre del SharedWorker: el mismo para las dos páginas, así comparten proveedor y nodos. */
export function nombreTrabajador({ editor, kb, puerto }: Parametros): string {
  return `mae-web/${editor}/${kb}/${puerto}`;
}

function consulta({ editor, kb, puerto }: Parametros, extra: Record<string, string> = {}): string {
  return new URLSearchParams({ editor, kb, puente: puerto, ...extra }).toString();
}

/** El enlace (relativo, en la misma carpeta) al editor de un nodo. */
export function enlaceEditor(p: Parametros, nodo: string): string {
  return `./editor.html?${consulta(p, { nodo })}`;
}

/** El enlace al índice de la KB. */
export function enlaceIndice(p: Parametros): string {
  return `./indice.html?${consulta(p)}`;
}
