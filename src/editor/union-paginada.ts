// SPDX-License-Identifier: GPL-3.0-or-later
// kb/join por páginas (ADR-022 de MAE, enmienda 1; ADR-0004, «La respuesta que no cabe»): el
// proveedor pide «paged: true» y, mientras una respuesta traiga «next_after», la página siguiente
// con «after». Cada página trae el estado de la colección, el principal y la época; el demonio llena
// cada una hasta el tope de respuesta de la sesión (por C, limits.max_outbound_bytes desde #1011), así
// que una KB de cualquier tamaño se une por C. Un demonio sin páginas no mira «paged» y contesta todo
// en una respuesta, sin «next_after»: es la misma unión de siempre.
//
// Aquí está la lógica, sin el proveedor: qué se pide, qué vale de cada página y cuándo se acaba. Una
// unión solo cuenta como hecha al llegar la última página: un error a medias, la conexión perdida o
// el proveedor terminado la dejan sin hacer, y quien llama la trata como siempre (ADR-0004: cada fallo
// en su alcance).
//
// El proveedor no pide «node_svs» (ADR-022 de MAE): los nodos de kb/join no los usa (trae cada nodo
// abierto con kb/node_fetch), así que lo que diga de cada nodo no cambia nada aquí.
import * as Y from "yjs";
import { deBase64 } from "../comun/base64.ts";
import type { Motivo } from "./mensajes.ts";
import { JOIN_PENDING_TEXT } from "./no-access.ts";
import { PUBLISHED_VIEW_ONLY_TEXT } from "./published-view.ts";

/**
 * Lo que dice que la sesión no puede unirse, y reconectar no lo arregla: no es miembro (pendiente),
 * la respuesta no trae la colección (o no se puede leer), autorizó a otro principal, o las páginas no
 * avanzan o no acaban.
 */
/**
 * La encarnación de la KB cambió entre dos páginas de una misma unión (una restauración a mitad). Es
 * pasajero: una unión nueva, desde la primera página, trae la encarnación de ahora. No es
 * UnionImposible, que termina la sesión.
 */
export class EncarnacionCambiada extends Error {
  override name = "EncarnacionCambiada";
}

export class UnionImposible extends Error {
  override name = "UnionImposible";
  readonly motivo: Motivo | undefined;
  constructor(mensaje: string, motivo?: Motivo) {
    super(mensaje);
    this.motivo = motivo;
  }
}

/**
 * La sesión aún no es miembro de la KB (kb/join «pending»: la solicitud, pendiente). Lo arregla el alta
 * que da el propietario: tras ella, otra sesión puede unirse (ProveedorMae.reanudable).
 */
export class NoEsMiembro extends UnionImposible {
  override name = "NoEsMiembro";
  constructor(mensaje: string) {
    super(mensaje, "pendiente");
  }
}

/** Los parámetros de una página de kb/join: la primera sin `after`. */
export function peticionUnion(kb: string, despues: string | undefined): Record<string, unknown> {
  return { kb_id: kb, paged: true, ...(despues === undefined ? {} : { after: despues }) };
}

const codificador = new TextEncoder();

/**
 * El orden de los identificadores en el demonio (el de los bytes en UTF-8, el de un String de Rust),
 * no el de JavaScript (unidades UTF-16): uno de fuera del plano básico va después de U+FFFF.
 */
export function compararComoMae(a: string, b: string): number {
  const x = codificador.encode(a);
  const y = codificador.encode(b);
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return x.length - y.length;
}

/**
 * Cuántas páginas se piden como mucho en una unión, con `nodos` en la colección de la primera. MAE
 * sirve al menos un nodo por página mientras quedan (kb_membership.rs), así que una colección fija de
 * n nodos da como mucho n páginas (una, si está vacía). Lo de más deja que la KB crezca mientras dura
 * la unión: otros tantos nodos como tenía, y 16 para una KB pequeña. Pasar de ahí no es una KB que
 * crece, sino un demonio que no acaba (una colección que crece con cada página, a propósito o por un
 * fallo): la unión es imposible (ver unirsePorPaginas). El tope sale de la primera página y no cambia
 * después: lo que diga el demonio en las siguientes no lo agranda.
 */
export function paginasMaximas(nodos: number): number {
  return 2 * nodos + 16;
}

/** Cuántos nodos tiene el manifiesto («nodes») del estado (v1, base64) de una colección. */
function nodosDeLaColeccion(estadoColeccion: string): number {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, deBase64(estadoColeccion));
    const nodos = doc.getMap("collection").get("nodes");
    return nodos instanceof Y.Map ? nodos.size : 0;
  } catch (e) {
    throw new UnionImposible(
      `la colección de la KB no se pudo leer: ${e instanceof Error ? e.message : String(e)}`,
    );
  } finally {
    doc.destroy();
  }
}

/** Una página de kb/join, comprobada. */
export interface PaginaUnion {
  /** El estado de la colección (v1, base64). */
  coleccion: string;
  /** El `after` de la página siguiente; undefined en la última. */
  siguiente: string | undefined;
  /**
   * La encarnación de la KB (MAE, desde 0.14.339: un u64 en decimal, "0" si nunca se restauró). Un
   * demonio de antes no la manda: 0n, el identificador de cliente de siempre.
   */
  encarnacion: bigint;
}

const MAX_U64 = (1n << 64n) - 1n;

/** La encarnación de una respuesta de kb/join: ausente, 0n; un u64 en decimal; si no, UnionImposible. */
export function encarnacionDe(o: Record<string, unknown>): bigint {
  const v = o["incarnation"];
  if (v === undefined) return 0n;
  if (typeof v !== "string" || !/^(0|[1-9][0-9]{0,19})$/.test(v) || BigInt(v) > MAX_U64) {
    throw new UnionImposible("kb/join: incarnation no es un u64 en decimal");
  }
  return BigInt(v);
}

/**
 * Comprueba una respuesta de kb/join, la de la página pedida con `despues`. Lanza UnionImposible si la
 * sesión no puede seguir: sin la colección (pendiente, o sin ser miembro), sin principal o con otro
 * que `huella` (el identificador de cliente, saldría de otro), o un `next_after` que no avanza.
 * El demonio sirve los nodos en su orden después de `after` y nombra con `next_after` el último que
 * sirvió (kb_membership.rs de MAE): uno que no va después de `despues` (que se repite o vuelve
 * atrás) haría de las páginas un bucle. Que acaben lo asegura además paginasMaximas.
 */
export function leerPaginaUnion(
  r: unknown,
  huella: string,
  despues: string | undefined,
): PaginaUnion {
  const o = (typeof r === "object" && r !== null ? r : {}) as Record<string, unknown>;
  // Solo la versión publicada (MAE, ADR-113 enmienda 5): sin colección ni documentos; lo dice ya.
  if (o["published_view_only"] === true)
    throw new UnionImposible(PUBLISHED_VIEW_ONLY_TEXT, "solo-publicada");
  const coleccion = o["collection_state"];
  if (typeof coleccion !== "string") {
    if (o["status"] === "pending") throw new NoEsMiembro(JOIN_PENDING_TEXT);
    throw new UnionImposible("kb/join sin estado de la colección");
  }
  // kb/join dice con qué principal autorizó (MAE: el mismo que session/hello, desde 0.14.144);
  // si fuera otro, el identificador de cliente no sería el que espera la valla. Si no lo dice
  // (ausente, null o vacío), tampoco se sabe con quién autorizó. En cada página.
  const principal = o["principal"];
  if (typeof principal !== "string" || principal === "") {
    throw new UnionImposible("kb/join no dice con qué principal autorizó");
  }
  if (principal !== huella) {
    throw new UnionImposible("kb/join autorizó a otro principal que el de la sesión");
  }
  const encarnacion = encarnacionDe(o);
  const siguiente = o["next_after"];
  if (siguiente === undefined || siguiente === null)
    return { coleccion, siguiente: undefined, encarnacion };
  if (typeof siguiente !== "string") {
    throw new UnionImposible("kb/join: next_after no es texto ni null");
  }
  if (despues !== undefined && compararComoMae(siguiente, despues) <= 0) {
    throw new UnionImposible(`kb/join no avanza (next_after: ${siguiente}, tras ${despues})`);
  }
  return { coleccion, siguiente, encarnacion };
}

export interface OpcionesUnion {
  kb: string;
  /** El principal de la sesión (session/hello). */
  huella: string;
  /** Pide una página (kb/join con estos parámetros). */
  pedir: (parametros: Record<string, unknown>) => Promise<unknown>;
  /**
   * Aplica el estado de la colección de una página (todas, en orden: son estado vivo), con la
   * encarnación de la KB (la misma en todas las páginas).
   */
  aplicar: (estadoColeccion: string, encarnacion: bigint) => void;
  /** Si se sigue: la misma conexión, y el proveedor ni cerrado ni terminado. */
  sigue: () => boolean;
}

/**
 * Se une a la KB página a página. true al llegar la última; false si deja de seguir a medias (no se
 * piden más páginas). Lo que lance `pedir`, o leerPaginaUnion, sale tal cual: la unión no se hizo.
 * Más páginas que paginasMaximas (con los nodos de la primera) es UnionImposible: la sesión termina,
 * no se reconecta. Reconectar empezaría otra vez por la primera página, y un demonio que no acaba no
 * acabaría tampoco: sería un bucle sin fin, solo que más lento.
 */
export async function unirsePorPaginas(op: OpcionesUnion): Promise<boolean> {
  let despues: string | undefined;
  let tope: number | undefined;
  let encarnacion: bigint | undefined;
  for (let pedidas = 0; ; pedidas++) {
    if (tope !== undefined && pedidas >= tope) {
      throw new UnionImposible(`kb/join no acaba: más de ${String(tope)} páginas`);
    }
    const pagina = leerPaginaUnion(
      await op.pedir(peticionUnion(op.kb, despues)),
      op.huella,
      despues,
    );
    // La colección de la primera página se lee aquí una vez, solo para el tope; después, cada página
    // se aplica (una vez) y nada más.
    tope ??= paginasMaximas(nodosDeLaColeccion(pagina.coleccion));
    // Una restauración a mitad de la unión cambiaría la encarnación entre páginas: lo traído antes es
    // de otra encarnación, y seguir mezclaría las dos. No se aplica esta página; quien llama vuelve a
    // conectar, y la unión empieza otra vez por la primera.
    if (encarnacion !== undefined && pagina.encarnacion !== encarnacion) {
      throw new EncarnacionCambiada("kb/join: la encarnación cambió entre páginas");
    }
    encarnacion = pagina.encarnacion;
    op.aplicar(pagina.coleccion, pagina.encarnacion);
    if (!op.sigue()) return false;
    if (pagina.siguiente === undefined) return true;
    despues = pagina.siguiente;
  }
}
