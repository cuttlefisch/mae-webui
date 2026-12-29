// SPDX-License-Identifier: GPL-3.0-or-later
// La vista publicada de una KB con revisión de documentos (MAE ADR-113 D5 y enmienda 5): lo que lee
// quien solo lee. kb/query.list y kb/query.get con view «published» dan, de cada nodo, su revisión en
// vigor, de su fuente congelada (el mismo texto byte a byte que se aprobó); un nodo sin ella (nunca
// aprobado, o derogado) no está en esta vista y contesta node_not_in_kb. Una revisión anterior se lee
// por su id (kb/query.get con revision). Todo por /_/kb/query (pasarela.ts deja pasar solo esto).
//
// Lo que se cuida: un cuerpo cortado (body_truncated) no se da como el documento (CuerpoCortado); una
// respuesta de otro nodo, o de otra revisión que la pedida, es FormaInvalida; la forma se comprueba
// entera antes de usar nada.
import { rpcRequest } from "./rpc.ts";
import {
  ESTADOS,
  FormaInvalida,
  RUTA_CONSULTA_REVISION,
  postRpc,
  unwrapResponse,
  type EstadoRevision,
  type Pedir,
} from "./revisiones.ts";
import { nodoDeRespuesta } from "./ancla.ts";
import { esKbId } from "../comun/ids.ts";
import { walkPages } from "../comun/paginas.ts";

export const VISTA_PUBLICADA = "published";
const GET = "kb/query.get";
const LIST = "kb/query.list";
/** Cuántos nodos pide cada página de la lista (con títulos largos y etiquetas, muy por debajo de los
 * 256 KiB de la pasarela para una lista). */
export const POR_PAGINA = 100;
/** Lo más que se lee de la lista (páginas): POR_PAGINA × esto nodos. */
export const MAX_PAGINAS_LISTA = 50;

/** La revisión de lo publicado: lo que el lector enseña de ella. */
export interface RevisionPublicada {
  revision_id: string;
  /** null mientras no tiene código. */
  doc_code: string | null;
  rev: number | null;
  state: EstadoRevision;
  approved_at: string | null;
  in_force_at: string | null;
}

/** Una página de la vista publicada (o una revisión por su id): su texto tal cual y su revisión. */
export interface PaginaPublicada {
  /** La página: la pedida o, si se pidió el id de un apartado suyo, la que lo tiene (ancla.ts). */
  node_id: string;
  /** El id del apartado pedido, si se pidió uno (nunca con una revisión por su id); si no, null. */
  anchor: string | null;
  title: string;
  /** El cuerpo org, entero (si vino cortado, CuerpoCortado). */
  body: string;
  tags: string[];
  revision: RevisionPublicada;
  /** Los adjuntos de esa versión (kb/query.get, attachments), tal cual: los lee adjuntosDe. */
  attachments: unknown;
  /**
   * Dónde está cada página que enlaza la versión en vigor (kb/query.get, targets; MAE 0.14.306),
   * tal cual: los lee cross-kb-links.ts. Con una revisión pedida por su id, MAE no los da.
   */
  targets: unknown;
  /** Las propiedades de esa versión (las de valor texto, como en la lista); sin ellas, vacías. */
  properties: Record<string, string>;
}

/** Un nodo de la lista publicada. */
export interface FilaPublicada {
  node_id: string;
  title: string;
  tags: string[];
  revision: RevisionPublicada;
  /**
   * Las propiedades del cajón del texto aprobado (MAE, review/published.rs: las del nodo verificado),
   * las de valor texto: :KIND:, :PART_OF: (las carpetas, carpetas.ts)… Sin ellas, vacías.
   */
  properties: Record<string, string>;
}

/** El cuerpo vino cortado (más que el tope del demonio): no se enseña a medias. */
export class CuerpoCortado extends Error {
  constructor() {
    super("el cuerpo del documento vino cortado");
    this.name = "CuerpoCortado";
  }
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
function textoONulo(o: Obj, k: string, ruta: string): string | null {
  return o[k] === null || o[k] === undefined ? null : texto(o, k, ruta);
}
function enteroONulo(o: Obj, k: string, ruta: string): number | null {
  const v = o[k];
  if (v === null || v === undefined) return null;
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0)
    throw new FormaInvalida(`${ruta}.${k}`);
  return v;
}
function etiquetas(o: Obj, ruta: string): string[] {
  const v = o["tags"];
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string"))
    throw new FormaInvalida(`${ruta}.tags`);
  return v as string[];
}

/** La revisión publicada de `v` (como la resume kb/query.list {view: published}); si no, FormaInvalida. */
export function revisionPublicada(v: unknown, ruta: string): RevisionPublicada {
  const o = obj(v, ruta);
  const state = o["state"];
  if (typeof state !== "string" || !(ESTADOS as readonly string[]).includes(state))
    throw new FormaInvalida(`${ruta}.state`);
  return {
    revision_id: texto(o, "revision_id", ruta),
    doc_code: textoONulo(o, "doc_code", ruta),
    rev: enteroONulo(o, "rev", ruta),
    state: state as EstadoRevision,
    approved_at: textoONulo(o, "approved_at", ruta),
    in_force_at: textoONulo(o, "in_force_at", ruta),
  };
}

/** El resultado de una respuesta JSON-RPC, o su negativa (ErrorRevision con su kind). */
function resultado(respuesta: unknown, metodo: string): Obj {
  return obj(unwrapResponse(respuesta, metodo), `${metodo}.result`);
}

/**
 * Una página de kb/query.get (la vista publicada, o una revisión por su id): la de `node_id` y, si se
 * pidió una revisión, la de `revision_id`. Cortada, CuerpoCortado.
 */
export function leerPaginaPublicada(
  respuesta: unknown,
  node_id: string,
  revision_id: string | null = null,
): PaginaPublicada {
  const r = resultado(respuesta, GET);
  const ruta = `${GET}.result`;
  const nodo = nodoDeRespuesta(r, node_id, ruta);
  // Una revisión por su id es de una página: un apartado no tiene revisiones suyas.
  if (revision_id !== null && nodo.anchor !== null) throw new FormaInvalida(`${ruta}.anchor`);
  if (r["body_truncated"] !== false) {
    if (r["body_truncated"] === true) throw new CuerpoCortado();
    throw new FormaInvalida(`${ruta}.body_truncated`);
  }
  const revision = revisionPublicada(r["revision"], `${ruta}.revision`);
  if (revision_id !== null && revision.revision_id !== revision_id)
    throw new FormaInvalida(`${ruta}.revision.revision_id`);
  // La vista publicada es la revisión en vigor: otra cosa no se enseña como si lo fuera.
  if (revision_id === null && revision.state !== "in_force")
    throw new FormaInvalida(`${ruta}.revision.state`);
  return {
    ...nodo,
    title: texto(r, "title", ruta, true),
    body: texto(r, "body", ruta, true),
    tags: etiquetas(r, ruta),
    revision,
    attachments: r["attachments"],
    targets: r["targets"],
    properties: propiedades(r["properties"]),
  };
}

/** Las propiedades de una fila: solo las de valor texto (otra forma no se usa, ni rompe la lista). */
function propiedades(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!esObj(v)) return out;
  for (const [k, x] of Object.entries(v)) if (typeof x === "string") out[k] = x;
  return out;
}

/** Una página de kb/query.list con view «published»: sus nodos y desde dónde sigue (o null). */
export function leerListaPublicada(respuesta: unknown): {
  nodes: FilaPublicada[];
  next_after: string | null;
} {
  const r = resultado(respuesta, LIST);
  const ruta = `${LIST}.result`;
  if (r["view"] !== VISTA_PUBLICADA) throw new FormaInvalida(`${ruta}.view`);
  const v = r["nodes"];
  if (!Array.isArray(v)) throw new FormaInvalida(`${ruta}.nodes`);
  const nodes = v.map((x, i) => {
    const rn = `${ruta}.nodes[${String(i)}]`;
    const n = obj(x, rn);
    return {
      node_id: texto(n, "id", rn),
      title: texto(n, "title", rn, true),
      tags: etiquetas(n, rn),
      revision: revisionPublicada(n["revision"], `${rn}.revision`),
      properties: propiedades(n["properties"]),
    };
  });
  // La lista publicada es de documentos en vigor: una fila que no lo está no se da por buena.
  nodes.forEach((n, i) => {
    if (n.revision.state !== "in_force")
      throw new FormaInvalida(`${ruta}.nodes[${String(i)}].revision.state`);
  });
  return { nodes, next_after: textoONulo(r, "next_after", ruta) };
}

const comprobarKb = (kb_id: string, metodo: string): void => {
  if (!esKbId(kb_id)) throw new TypeError(`${metodo}: kb_id no vale`);
};

/**
 * La página `node_id` de la vista publicada de `kb_id`, o su revisión `revision_id` si se da (la que
 * sea: una sustituida o derogada se lee así, nunca por omisión).
 */
export async function llamarPaginaPublicada(
  kb_id: string,
  node_id: string,
  revision_id: string | null = null,
  pedir: Pedir = (u, i) => fetch(u, i),
): Promise<PaginaPublicada> {
  comprobarKb(kb_id, GET);
  if (node_id === "") throw new TypeError(`${GET}: falta node_id`);
  if (revision_id === "") throw new TypeError(`${GET}: revision vacía`);
  const params =
    revision_id === null
      ? { kb_id, node_id, view: VISTA_PUBLICADA }
      : { kb_id, node_id, revision: revision_id };
  const r = await postRpc(RUTA_CONSULTA_REVISION, GET, rpcRequest(GET, params), pedir);
  return leerPaginaPublicada(r, node_id, revision_id);
}

/**
 * Toda la lista publicada de `kb_id`, página a página (hasta MAX_PAGINAS_LISTA): sus nodos y si quedó
 * entera.
 */
export async function llamarListaPublicada(
  kb_id: string,
  pedir: Pedir = (u, i) => fetch(u, i),
): Promise<{ nodes: FilaPublicada[]; entera: boolean }> {
  comprobarKb(kb_id, LIST);
  const r = await walkPages(
    async (after) => {
      const params: Obj = { kb_id, view: VISTA_PUBLICADA, limit: POR_PAGINA };
      if (after !== undefined) params["after"] = after;
      return leerListaPublicada(
        await postRpc(RUTA_CONSULTA_REVISION, LIST, rpcRequest(LIST, params), pedir),
      );
    },
    () => new FormaInvalida(`${LIST}.result.next_after`),
    MAX_PAGINAS_LISTA,
  );
  return { nodes: r.nodes, entera: r.complete };
}

/** El orden de la lista: por código (los que no tienen, al final), y por título. */
export function ordenPublicado(a: FilaPublicada, b: FilaPublicada): number {
  const ca = a.revision.doc_code;
  const cb = b.revision.doc_code;
  if (ca !== cb) {
    if (ca === null) return 1;
    if (cb === null) return -1;
    return ca.localeCompare(cb, "es", { numeric: true });
  }
  return a.title.localeCompare(b.title, "es");
}
