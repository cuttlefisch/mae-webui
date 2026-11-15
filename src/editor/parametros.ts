// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que comparten las páginas del editor (el índice y el editor de un nodo): el editor, la KB y el
// transporte salen de la URL, y con ellos el SharedWorker (uno por navegador, editor, KB y transporte:
// el nombre lo dice, ADR-0004) y los enlaces entre las páginas.
//
// El transporte es C (ADR-0004, enmienda del 2026-11-14) salvo con «transporte=puente»: entonces el
// puente de desarrollo, en el puerto de «puente» (9474 si no). Con C, el SharedWorker habla con el
// demonio por el mismo origen que la página (/mae/ws: el servidor de Vite lo pasa al demonio).

export type Transporte = "c" | "puente";

export interface Parametros {
  editor: string;
  kb: string;
  transporte: Transporte;
  /** El puerto del puente (solo cuenta con el puente). */
  puerto: string;
  /**
   * Con el puente, su URL (la de ese editor). Con C, la ruta de /ws en el mismo origen, con el editor y
   * la KB en la consulta: el servidor de Vite la quita antes de pasarla al demonio, y la usa para cortar
   * la conexión de una KB en las pruebas (desarrollo/pasarela-c.ts). Nunca lleva un token ni un ticket.
   */
  url: string;
}

const PUERTO_POR_OMISION = "9474";

/** La ruta de /ws en el servidor de Vite (desarrollo/pasarela-c.ts). */
export const RUTA_C = "/mae/ws";

/**
 * El puerto del puente: solo un número de puerto. Cualquier otra cosa (por ejemplo "1@otro.host", que
 * en la URL del WebSocket cambiaría el host) se ignora: el puerto por omisión, siempre en 127.0.0.1.
 */
function puertoValido(valor: string | null): string {
  if (valor === null || !/^[0-9]{1,5}$/.test(valor)) return PUERTO_POR_OMISION;
  const n = Number(valor);
  return n >= 1 && n <= 65535 ? String(n) : PUERTO_POR_OMISION;
}

export function leerParametros(busqueda: string): Parametros {
  const p = new URLSearchParams(busqueda);
  const editor = p.get("editor") ?? "editor-a";
  const kb = p.get("kb") ?? "demo";
  const puerto = puertoValido(p.get("puente"));
  if (p.get("transporte") === "puente") {
    // El editor es la ruta del puente: codificado, nunca cambia de ruta ni añade consulta.
    const url = `ws://127.0.0.1:${puerto}/${encodeURIComponent(editor)}`;
    return { editor, kb, transporte: "puente", puerto, url };
  }
  return {
    editor,
    kb,
    transporte: "c",
    puerto,
    url: `${RUTA_C}?${new URLSearchParams({ editor, kb }).toString()}`,
  };
}

/**
 * El nombre del SharedWorker: el mismo para las dos páginas, así comparten proveedor y nodos. Cada
 * parte, codificada: "a/b" y "c" no dan lo mismo que "a" y "b/c".
 */
export function nombreTrabajador({ editor, kb, transporte, puerto }: Parametros): string {
  const donde = transporte === "puente" ? puerto : "c";
  return ["mae-web", editor, kb, donde].map(encodeURIComponent).join("/");
}

function consulta(
  { editor, kb, transporte, puerto }: Parametros,
  extra: Record<string, string> = {},
): string {
  const t = transporte === "puente" ? { transporte, puente: puerto } : {};
  return new URLSearchParams({ editor, kb, ...t, ...extra }).toString();
}

/** El enlace (relativo, en la misma carpeta) al editor de un nodo. */
export function enlaceEditor(p: Parametros, nodo: string): string {
  return `./editor.html?${consulta(p, { nodo })}`;
}

/** El enlace al índice de la KB. */
export function enlaceIndice(p: Parametros): string {
  return `./indice.html?${consulta(p)}`;
}
