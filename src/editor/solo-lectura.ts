// SPDX-License-Identifier: GPL-3.0-or-later
// Una KB de solo lectura (MAE: `kb set-writers --none`; la réplica de un repositorio de
// publicación): nadie escribe en ella, y su copia de trabajo es lo que pasó la puerta del
// repositorio. Quien la lee, la lee por HTTP (/_/kb/query), con su sesión: kb/query.capabilities dice
// si lo es, y kb/query.list y kb/query.get, sin «view», dan la copia de trabajo. La pasarela
// (pasarela.ts, lecturaDeTrabajo) deja pasar esas dos solo si el demonio dice read_only a quien pide.
//
// Lo que se cuida: solo un `read_only: true` exacto, de la misma KB, es «de solo lectura» (cualquier
// otra respuesta, un fallo o una forma rara: no, y la app sigue como siempre); un cuerpo cortado no se
// da como el documento (CuerpoCortado); una respuesta de otro nodo es FormaInvalida; la lista no da
// vueltas. Puro salvo `pedir`: lo prueba pruebas/unidad/solo-lectura.test.ts.
import { readRpcResponse, rpcRequest } from "./rpc.ts";
import { nodoDeRespuesta } from "./ancla.ts";
import { updatedFrom } from "./meta-pagina.ts";
import { CuerpoCortado } from "./publicada.ts";
import { REFUSED_KINDS, type CapsAnswer } from "./auto-key.ts";
import {
  ErrorRevision,
  FormaInvalida,
  RUTA_CONSULTA_REVISION,
  errorDe,
  postRpc,
  unwrapResponse,
  type Pedir,
} from "./revisiones.ts";
import { esIdNodo, esKbId } from "../comun/ids.ts";
import { walkPages } from "../comun/paginas.ts";

const CAPS = "kb/query.capabilities";
const GET = "kb/query.get";
const LIST = "kb/query.list";
/** Cuántos nodos pide cada página de la lista (la pasarela admite de 1 a 1000). */
export const POR_PAGINA = 200;
/** Lo más que se lee de la lista (páginas): POR_PAGINA × esto nodos. */
export const MAX_PAGINAS_LISTA = 50;

/** Un nodo de la lista de trabajo: lo que pintan el índice y el explorador. */
export interface FilaTrabajo {
  node_id: string;
  title: string;
  tags: string[];
  /** Las propiedades de su cajón, las de valor texto (:KIND:, :PART_OF:, :CHILD_ORDER:…). */
  properties: Record<string, string>;
}

/** Una página de la copia de trabajo. */
export interface PaginaTrabajo {
  /** La página: la pedida o, si se pidió el id de un apartado suyo, la que lo tiene (ancla.ts). */
  node_id: string;
  /** El id del apartado pedido, si se pidió uno; si no, null. */
  anchor: string | null;
  title: string;
  /** El cuerpo org, entero (si vino cortado, CuerpoCortado). */
  body: string;
  tags: string[];
  /** Cuándo cambió su contenido por última vez (en la réplica, la fecha del commit), si es una fecha. */
  modified_at: string | null;
  /** Lo que dice «Actualizado» (actualizadoDe): nunca la hora de una importación. */
  actualizado: Actualizado | null;
  /** Sus adjuntos (kb/query.get, attachments), tal cual: los lee adjuntosDe. */
  attachments: unknown;
  /**
   * Dónde está cada página que enlaza (kb/query.get, targets; MAE 0.14.306), tal cual: los lee
   * readForeignTargets (cross-kb-links.ts). Un demonio anterior no los da: undefined.
   */
  targets: unknown;
  /** Las propiedades de su cajón, las de valor texto: las que pide la portada van bajo el título. */
  properties: Record<string, string>;
}

type Obj = Record<string, unknown>;
const esObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
function obj(v: unknown, ruta: string): Obj {
  if (!esObj(v)) throw new FormaInvalida(ruta);
  return v;
}
function texto(o: Obj, k: string, ruta: string, vacio = false): string {
  const v = o[k];
  if (typeof v !== "string" || (!vacio && v === "")) throw new FormaInvalida(`${ruta}.${k}`);
  return v;
}
function etiquetas(o: Obj, ruta: string): string[] {
  const v = o["tags"];
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string"))
    throw new FormaInvalida(`${ruta}.tags`);
  return v as string[];
}
/** Las propiedades: solo las de valor texto (otra forma no se usa, ni rompe la lista). */
function propiedades(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!esObj(v)) return out;
  for (const [k, x] of Object.entries(v)) if (typeof x === "string") out[k] = x;
  return out;
}
/** Una fecha RFC 3339 que se entiende, o null: lo que no lo es no se enseña como fecha. */
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
function fechaONula(v: unknown): string | null {
  return typeof v === "string" && RFC3339.test(v) && !Number.isNaN(Date.parse(v)) ? v : null;
}

/** El resultado de una respuesta JSON-RPC, o su negativa (ErrorRevision con su kind). */
export function resultado(respuesta: unknown, metodo: string): Obj {
  return obj(unwrapResponse(respuesta, metodo), `${metodo}.result`);
}

const comprobarKb = (kb_id: string, metodo: string): void => {
  if (!esKbId(kb_id)) throw new TypeError(`${metodo}: kb_id no vale`);
};

/**
 * Qué se vuelve a pintar cuando llegan las capacidades y cambian algo (app.ts):
 * - «todo», la vista abierta otra vez: al pasar a solo lectura (cambian las lecturas y lo que escribe), y
 *   con otra portada en una vista de lectura (la usa su índice);
 * - «migas», solo las migas (salen de la portada), con otra portada en cualquier otra vista: montarla otra
 *   vez quitaría lo que tiene (lo que se escribe en el editor; en las plantas, de qué KB se llegó);
 * - «nada», si no cambia nada.
 */
export function queRepintar(c: {
  otraPortada: boolean;
  aSoloLectura: boolean;
  vistaDeLectura: boolean;
}): "todo" | "migas" | "nada" {
  if (c.aSoloLectura || (c.otraPortada && c.vistaDeLectura)) return "todo";
  return c.otraPortada ? "migas" : "nada";
}

/** Lo que la app toma de kb/query.capabilities: si es de solo lectura y su portada (home_node). */
export interface Capacidades {
  soloLectura: boolean;
  /** La portada que declara el operador, si quien pide la puede leer (si no, MAE no la nombra). */
  portada: string | null;
  /**
   * `floor_map`: si kb/query.floor_model le serviría a quien pide un modelo de la KB (plantas-enlace.ts).
   * null si no se sabe (una negativa, otra KB, un demonio que no lo dice).
   */
  floorMap: boolean | null;
}

/**
 * Las capacidades de `kb_id` en una respuesta de kb/query.capabilities: solo de un resultado de esa
 * misma KB. De solo lectura, solo con `read_only` exactamente true: todo lo demás (una negativa, otra
 * KB, otra forma, un demonio que aún no lo dice), no. `home_node` solo si es un id; si no está, o es
 * otra cosa, sin portada (la de siempre).
 */
export function leerCapacidades(respuesta: unknown, kb_id: string): Capacidades {
  const nada = { soloLectura: false, portada: null, floorMap: null };
  const response = readRpcResponse(respuesta);
  if (response.status !== "result") return nada;
  const r = response.result;
  if (!esObj(r) || r["kb_id"] !== kb_id) return nada;
  const home = r["home_node"];
  const floorMap = r["floor_map"];
  return {
    soloLectura: r["read_only"] === true,
    portada: esIdNodo(home) ? home : null,
    floorMap: typeof floorMap === "boolean" ? floorMap : null,
  };
}

/**
 * Las capacidades de `kb_id`, solo si la respuesta las dice de verdad: un resultado de esa KB con
 * read_only booleano (MAE lo da siempre, true o false: pruebas/datos/kb-writers). Cualquier otra cosa,
 * null: para quien no puede tomar «no se sabe» por «escribible» (la clave sola, auto-key.ts).
 */
export function strictCapabilities(respuesta: unknown, kb_id: string): Capacidades | null {
  const response = readRpcResponse(respuesta);
  if (response.status !== "result") return null;
  const r = response.result;
  if (!esObj(r) || r["kb_id"] !== kb_id || typeof r["read_only"] !== "boolean") return null;
  return leerCapacidades(respuesta, kb_id);
}

/**
 * Las capacidades de `kb_id` para la clave sola (auto-key.ts, CapsAnswer): si es de solo lectura, con
 * una respuesta cierta (strictCapabilities); «refused» si el demonio no se lo dice a quien pregunta
 * (REFUSED_KINDS, en JSON-RPC o en la negativa HTTP); null con cualquier otra cosa. Nunca lanza.
 */
export async function capabilitiesForAutoKey(
  kb_id: string,
  pedir: Pedir = (u, i) => fetch(u, i),
): Promise<CapsAnswer> {
  if (!esKbId(kb_id)) return null;
  let r: unknown;
  try {
    r = await postRpc(RUTA_CONSULTA_REVISION, CAPS, rpcRequest(CAPS, { kb_id }), pedir);
  } catch (e) {
    return e instanceof ErrorRevision && REFUSED_KINDS.has(e.kind) ? "refused" : null;
  }
  const response = readRpcResponse(r);
  if (response.status === "error") {
    const e = errorDe(CAPS, response.error);
    return REFUSED_KINDS.has(e.kind) ? "refused" : null;
  }
  const c = strictCapabilities(r, kb_id);
  return c === null ? null : { readOnly: c.soloLectura };
}

/** Pregunta al demonio (por la pasarela, con la sesión) las capacidades de `kb_id`. Nunca falla. */
export async function llamarCapacidades(
  kb_id: string,
  pedir: Pedir = (u, i) => fetch(u, i),
): Promise<Capacidades> {
  const nada = { soloLectura: false, portada: null, floorMap: null };
  if (!esKbId(kb_id)) return nada;
  try {
    const r = await postRpc(RUTA_CONSULTA_REVISION, CAPS, rpcRequest(CAPS, { kb_id }), pedir);
    return leerCapacidades(r, kb_id);
  } catch {
    return nada;
  }
}

/** Una página de kb/query.get (la copia de trabajo): la de `node_id`. Cortada, CuerpoCortado. */
export function leerPaginaTrabajo(respuesta: unknown, node_id: string): PaginaTrabajo {
  const r = resultado(respuesta, GET);
  const ruta = `${GET}.result`;
  const nodo = nodoDeRespuesta(r, node_id, ruta);
  if (r["body_truncated"] !== false) {
    if (r["body_truncated"] === true) throw new CuerpoCortado();
    throw new FormaInvalida(`${ruta}.body_truncated`);
  }
  const properties = propiedades(r["properties"]);
  return {
    ...nodo,
    title: texto(r, "title", ruta, true),
    body: texto(r, "body", ruta, true),
    tags: etiquetas(r, ruta),
    modified_at: fechaONula(r["modified_at"]),
    actualizado: actualizadoDe(properties, r),
    attachments: r["attachments"],
    targets: r["targets"],
    properties,
  };
}

/** La fecha de «Actualizado»: un día (la propiedad de la página) o un instante (el de MAE). */
export type Actualizado = { dia: string } | { instante: string };

/**
 * «Actualizado» en la vista de lectura: la fecha de la página en el repositorio de publicación,
 * nunca la de su importación.
 * - La propiedad ACTUALIZADO (o UPDATED) de la página, si es exactamente un día
 *   (meta-pagina.ts, updatedFrom).
 * - Si no, la de MAE (modified_at), solo si sale de la historia del documento: modified_at_basis
 *   «seed» con modified_at_source «git» (en la siembra, `git log -1` del fichero) o «edit» (una
 *   edición después). «received» es la hora en que MAE la recibió, la de la importación; y «seed» sin
 *   fuente (un demonio anterior a esa propiedad) puede serlo: tampoco.
 * - Si no, nada: ni «unknown», ni una base que no se conoce.
 */
export function actualizadoDe(
  properties: Record<string, string>,
  r: Record<string, unknown>,
): Actualizado | null {
  const propia = updatedFrom(
    Object.entries(properties).map(([clave, valor]) => ({ clave, valor, deMae: false })),
  );
  if (propia !== null) return { dia: propia };
  const m = fechaONula(r["modified_at"]);
  if (m === null) return null;
  const base = r["modified_at_basis"];
  const fuente = r["modified_at_source"];
  if (base === "edit") return { instante: m };
  if (base === "seed" && fuente === "git") return { instante: m };
  return null;
}

/** Una página de kb/query.list (la copia de trabajo): sus nodos y desde dónde sigue (o null). */
export function leerListaTrabajo(respuesta: unknown): {
  nodes: FilaTrabajo[];
  next_after: string | null;
} {
  const r = resultado(respuesta, LIST);
  const ruta = `${LIST}.result`;
  const v = r["nodes"];
  if (!Array.isArray(v)) throw new FormaInvalida(`${ruta}.nodes`);
  const nodes: FilaTrabajo[] = [];
  v.forEach((x, i) => {
    const rn = `${ruta}.nodes[${String(i)}]`;
    const n = obj(x, rn);
    // Uno que el demonio no puede leer ahora no se enseña (su título, si trae alguno, no vale).
    if (n["unavailable"] === true) return;
    nodes.push({
      node_id: texto(n, "id", rn),
      title: texto(n, "title", rn, true),
      tags: etiquetas(n, rn),
      properties: propiedades(n["properties"]),
    });
  });
  const siguiente = r["next_after"];
  if (siguiente !== null && siguiente !== undefined && typeof siguiente !== "string")
    throw new FormaInvalida(`${ruta}.next_after`);
  return { nodes, next_after: typeof siguiente === "string" ? siguiente : null };
}

/** La página `node_id` de la copia de trabajo de `kb_id`. */
export async function llamarPaginaTrabajo(
  kb_id: string,
  node_id: string,
  pedir: Pedir = (u, i) => fetch(u, i),
): Promise<PaginaTrabajo> {
  comprobarKb(kb_id, GET);
  if (node_id === "") throw new TypeError(`${GET}: falta node_id`);
  const r = await postRpc(RUTA_CONSULTA_REVISION, GET, rpcRequest(GET, { kb_id, node_id }), pedir);
  return leerPaginaTrabajo(r, node_id);
}

/**
 * Toda la lista de trabajo de `kb_id`, página a página (hasta MAX_PAGINAS_LISTA), en el orden del
 * demonio: sus nodos y si quedó entera. Una página que no avanza es un error, no un bucle.
 */
export async function llamarListaTrabajo(
  kb_id: string,
  pedir: Pedir = (u, i) => fetch(u, i),
): Promise<{ nodes: FilaTrabajo[]; entera: boolean }> {
  comprobarKb(kb_id, LIST);
  // El orden es el del demonio; el cursor no se interpreta (walkPages).
  const r = await walkPages(
    async (after) => {
      const params: Obj = { kb_id, limit: POR_PAGINA };
      if (after !== undefined) params["after"] = after;
      return leerListaTrabajo(
        await postRpc(RUTA_CONSULTA_REVISION, LIST, rpcRequest(LIST, params), pedir),
      );
    },
    () => new FormaInvalida(`${LIST}.result.next_after`),
    MAX_PAGINAS_LISTA,
  );
  return { nodes: r.nodes, entera: r.complete };
}

/** El orden del índice: por título, como se lee (y por id, para que sea estable). */
export function ordenTrabajo(a: FilaTrabajo, b: FilaTrabajo): number {
  return a.title.localeCompare(b.title, "es") || (a.node_id < b.node_id ? -1 : 1);
}
