// SPDX-License-Identifier: GPL-3.0-or-later
// Recorrer las páginas de una lista de MAE (next_after). Lo comparten las tres que la recorren: la
// publicada, la de trabajo y la del demonio.

export interface Page<T> {
  nodes: readonly T[];
  /** El cursor de la página siguiente, o null en la última. */
  next_after: string | null;
}

/**
 * Todas las páginas, en el orden en que llegan, hasta `maxPages` (`complete` dice si se llegó a la
 * última). El cursor es opaco: solo se devuelve tal cual se recibió y nunca se compara por orden (el
 * de MAE es el de los bytes, no el de JavaScript). Uno que se repite no avanza: se lanza `stuck`.
 */
export async function walkPages<T>(
  fetchPage: (after: string | undefined) => Promise<Page<T>>,
  stuck: (cursor: string) => Error,
  maxPages = Infinity,
): Promise<{ nodes: T[]; complete: boolean }> {
  const nodes: T[] = [];
  const seen = new Set<string>();
  let after: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const r = await fetchPage(after);
    nodes.push(...r.nodes);
    if (r.next_after === null) return { nodes, complete: true };
    if (seen.has(r.next_after)) throw stuck(r.next_after);
    seen.add(r.next_after);
    after = r.next_after;
  }
  return { nodes, complete: false };
}
