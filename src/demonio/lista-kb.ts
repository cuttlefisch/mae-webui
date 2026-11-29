// SPDX-License-Identifier: GPL-3.0-or-later
// Toda la lista de nodos de una KB por =kb/query.list= (MAE 0.14.139, #869), página a página y en el
// orden del demonio (el de los bytes del identificador: nunca se reordena). Lo que llega se comprueba
// antes de usarlo, y una lista que no avanza es un error, no un bucle sin fin.
//
// El título que vale es el del documento del nodo, el que da esta lista; el de la colección (kbc:) es
// solo una pista de cuando se creó el nodo, y se queda viejo al renombrarlo (MAE).

/** Un nodo de la lista. Uno que el demonio no puede leer ahora viene sin versión (y su título, si
 * trae alguno, no vale). */
export interface NodoListado {
  id: string;
  version?: string;
  title?: unknown;
  unavailable?: boolean;
  /** Sus alias y sus etiquetas, si vienen (no en una KB E2E, que da solo id y versión): solo los
   * textos, para buscar (el buscador del enlace). */
  aliases?: string[];
  tags?: string[];
  /** Su tipo (:KIND:, «procedure», «term»…), si viene: el explorador agrupa por él. */
  kind?: string;
}

/** Los textos de una lista que viene del demonio; lo que no sea texto se deja fuera. Si no es una
 * lista, undefined (como si no viniera). */
function textos(v: unknown): string[] | undefined {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined;
}

export type Pedir = (metodo: string, parametros: Record<string, unknown>) => Promise<unknown>;

/** Cuántos nodos por página se piden (el demonio lo limita además a su máximo). */
export const POR_PAGINA = 200;

function objeto(v: unknown, que: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    throw new Error(`${que}: no es un objeto`);
  }
  return v as Record<string, unknown>;
}

/** Una página de la lista. */
export interface PaginaLista {
  nodes: NodoListado[];
  next_after: string | null;
}

/** Una página de la lista, comprobada. */
export async function listarPagina(
  pedir: Pedir,
  kb: string,
  after: string | undefined,
): Promise<PaginaLista> {
  const r = objeto(
    await pedir("kb/query.list", {
      kb_id: kb,
      limit: POR_PAGINA,
      ...(after === undefined ? {} : { after }),
    }),
    "kb/query.list",
  );
  if (!Array.isArray(r["nodes"])) throw new Error("kb/query.list: sin nodes");
  const nodes: NodoListado[] = r["nodes"].map((n: unknown) => {
    const o = objeto(n, "kb/query.list: un nodo");
    if (typeof o["id"] !== "string") throw new Error("kb/query.list: un nodo sin id");
    const unavailable = o["unavailable"] === true;
    if (!unavailable && typeof o["version"] !== "string") {
      throw new Error(`kb/query.list: ${o["id"]} sin versión`);
    }
    const aliases = textos(o["aliases"]);
    const tags = textos(o["tags"]);
    return {
      id: o["id"],
      ...(typeof o["version"] === "string" ? { version: o["version"] } : {}),
      title: o["title"],
      ...(unavailable ? { unavailable } : {}),
      ...(aliases ? { aliases } : {}),
      ...(tags ? { tags } : {}),
      ...(typeof o["kind"] === "string" && o["kind"] !== "" ? { kind: o["kind"] } : {}),
    };
  });
  const siguiente = r["next_after"];
  if (siguiente !== null && typeof siguiente !== "string") {
    throw new Error("kb/query.list: next_after no es texto ni null");
  }
  return { nodes, next_after: siguiente };
}

/** Toda la lista. */
export function listarKb(pedir: Pedir, kb: string): Promise<NodoListado[]> {
  return listarPaginas((after) => listarPagina(pedir, kb, after));
}

/**
 * Todas las páginas, en el orden del demonio (nunca se reordena: el orden es el de los bytes del
 * identificador, no el de JavaScript). Si la lista no avanza (un `next_after` que se repite), es un
 * error y no un bucle sin fin.
 */
export async function listarPaginas(
  traerPagina: (after: string | undefined) => Promise<PaginaLista>,
): Promise<NodoListado[]> {
  const todos: NodoListado[] = [];
  const vistos = new Set<string>();
  let after: string | undefined;
  for (;;) {
    const pagina = await traerPagina(after);
    todos.push(...pagina.nodes);
    if (pagina.next_after === null) return todos;
    if (vistos.has(pagina.next_after) || pagina.next_after === after) {
      throw new Error(`la lista del demonio no avanza (next_after: ${pagina.next_after})`);
    }
    vistos.add(pagina.next_after);
    after = pagina.next_after;
  }
}

/** El título de un nodo de la lista, con el criterio de siempre: sin espacios; vacío, el id. */
export function tituloDe(n: NodoListado): string {
  return typeof n.title === "string" && n.title.trim() !== "" ? n.title.trim() : n.id;
}

/**
 * Los títulos de los nodos de una lista, con las reglas de la composición (las mismas en la vista previa y en el
 * almacén de lectura): el del documento; uno que el demonio no puede leer ahora se queda con el que
 * tenía (el que llegue con él, si llega, es el de la colección y no vale: MAE), y si no
 * tenía, su identificador.
 */
export function titulosDeLista(
  lista: readonly NodoListado[],
  anteriores: ReadonlyMap<string, string> | undefined,
): Map<string, string> {
  return new Map(
    lista.map((n) => [n.id, n.unavailable ? (anteriores?.get(n.id) ?? n.id) : tituloDe(n)]),
  );
}
