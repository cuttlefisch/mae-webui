// SPDX-License-Identifier: GPL-3.0-or-later
// Documentos Yjs de una KB nativa de MAE, con la forma que les da MAE (shared/sync/src/kb/ en MAE,
// commit fijado en desarrollo/fijado.env): la colección (`Y.Map "collection"`) y cada nodo
// (`Y.Map "node"`, con `title` y `body` como `Y.Text`). Los cambios viajan en codificación v1 y en
// base64 estándar: es lo único que el demonio acepta.
import * as Y from "yjs";
import { aBase64, deBase64 } from "../comun/base64.ts";

export interface NodoSemilla {
  id: string;
  titulo: string;
  cuerpo: string;
  etiquetas?: readonly string[];
  alias?: readonly string[];
  /** Segundos Unix, como texto (MAE lo guarda así). */
  creado: string;
}

/** Un documento Yjs nuevo; con `idCliente`, sus operaciones salen con ese autor. */
function docNuevo(idCliente?: number): Y.Doc {
  const doc = new Y.Doc();
  if (idCliente !== undefined) doc.clientID = idCliente;
  return doc;
}

/** La colección tal como la crea `KbCollectionDoc::new`, con el manifiesto de nodos lleno. */
export function docColeccion(
  nombre: string,
  creador: string,
  nodos: readonly { id: string; titulo: string }[],
  idCliente?: number,
): Y.Doc {
  const doc = docNuevo(idCliente);
  doc.transact(() => {
    const raiz = doc.getMap("collection");
    raiz.set("name", nombre);
    raiz.set("creator", creador);
    const manifiesto = new Y.Map<string>();
    raiz.set("nodes", manifiesto);
    for (const n of nodos) manifiesto.set(n.id, n.titulo);
    const miembros = new Y.Array<string>();
    raiz.set("members", miembros);
    miembros.push([creador]);
    // "leases", sembrado ya: crearlo después, a la vez en dos sitios, pierde datos (MAE, ADR-033).
    raiz.set("leases", new Y.Map());
  });
  return doc;
}

/** Un nodo tal como lo crea `KbNodeDoc::new`. */
export function docNodo(n: NodoSemilla, idCliente?: number): Y.Doc {
  const doc = docNuevo(idCliente);
  doc.transact(() => {
    const raiz = doc.getMap("node");
    raiz.set("id", n.id);
    raiz.set("title", new Y.Text(n.titulo));
    raiz.set("body", new Y.Text(n.cuerpo));
    const etiquetas = new Y.Array<string>();
    raiz.set("tags", etiquetas);
    etiquetas.push([...(n.etiquetas ?? [])]);
    raiz.set("links", new Y.Array());
    raiz.set("meta", new Y.Map());
    const alias = new Y.Array<string>();
    raiz.set("aliases", alias);
    alias.push([...(n.alias ?? [])]);
    raiz.set("props", new Y.Map());
    raiz.set("created", n.creado);
  });
  return doc;
}

/** El estado entero de un documento, en v1 y base64: lo que llevan `kb/share` y `kb/node_update`. */
export function estadoBase64(doc: Y.Doc): string {
  return aBase64(Y.encodeStateAsUpdate(doc));
}

/** El cambio contrario: aplica a `doc` un estado o un cambio en base64. */
export function aplicarBase64(doc: Y.Doc, b64: string): void {
  Y.applyUpdate(doc, deBase64(b64));
}

/** El cuerpo de un nodo como texto. */
export function cuerpoDe(doc: Y.Doc): string {
  const cuerpo = doc.getMap("node").get("body");
  if (!(cuerpo instanceof Y.Text)) throw new Error("el nodo no tiene body como Y.Text");
  return cuerpo.toJSON();
}

/**
 * El identificador de cliente Yjs que MAE exige para editar una KB en modo `key`
 * (`derive_kb_client_id_at` en shared/sync/src/kb/mod.rs de MAE): FNV-1a de 64 bits sobre los bytes de
 * la huella, luego sobre la época en little-endian y, si la encarnación de la KB no es 0, sobre ella
 * también en little-endian; plegado a 53 bits con XOR (nunca 0 ni 1). La encarnación la da kb/join y
 * cambia cuando el demonio restaura la KB: 0 es «nunca restaurada» y no cambia nada (el de siempre).
 * La valla de época del demonio rechaza las operaciones nuevas con otro identificador.
 */
export function idClienteKb(huellaMiembro: string, epoca: bigint, encarnacion = 0n): number {
  const MASCARA_64 = (1n << 64n) - 1n;
  const PRIMO = 0x100000001b3n;
  let h = 0xcbf29ce484222325n;
  const paso = (b: number): void => {
    h = ((h ^ BigInt(b)) * PRIMO) & MASCARA_64;
  };
  for (const b of new TextEncoder().encode(huellaMiembro)) paso(b);
  if (epoca < 0n || epoca > MASCARA_64) throw new RangeError("la época es un u64");
  for (let i = 0n; i < 8n; i++) paso(Number((epoca >> (8n * i)) & 0xffn));
  if (encarnacion < 0n || encarnacion > MASCARA_64)
    throw new RangeError("la encarnación es un u64");
  if (encarnacion !== 0n)
    for (let i = 0n; i < 8n; i++) paso(Number((encarnacion >> (8n * i)) & 0xffn));
  const mascara53 = (1n << 53n) - 1n;
  const plegado = (h ^ (h >> 53n)) & mascara53;
  return plegado === 0n || plegado === 1n ? 2 : Number(plegado);
}

/** Lo que pide comprobarSembrados: el `pedir` de una conexión (ConexionDemonio). */
export type PedirKb = (metodo: string, params?: unknown) => Promise<unknown>;

/**
 * Tras kb/share: que cada nodo que se mandó está, y que el demonio no dice que rechazó ninguno. MAE
 * 0.14.346 salta un nodo que rechaza sin decirlo (lo apunta en su registro y sigue); desde #1304 lo dice
 * en `refused_nodes`. Sin el campo no se sabe (nunca «ninguno rechazado»): se mira cada nodo con
 * kb/node_fetch. Lanza un error con los que faltan; así ninguna prueba corre sobre una KB a medias.
 */
export async function comprobarSembrados(
  pedir: PedirKb,
  kb: string,
  enviados: readonly string[],
  respuesta: unknown,
): Promise<void> {
  const rechazados =
    typeof respuesta === "object" && respuesta !== null && "refused_nodes" in respuesta
      ? respuesta.refused_nodes
      : undefined;
  if (Array.isArray(rechazados) && rechazados.length > 0)
    throw new Error(
      `kb/share rechazó ${String(rechazados.length)} nodos: ${JSON.stringify(rechazados).slice(0, 300)}`,
    );
  const faltan: string[] = [];
  for (const id of enviados) {
    try {
      await pedir("kb/node_fetch", { kb_id: kb, node_id: id });
    } catch {
      faltan.push(id);
    }
  }
  if (faltan.length > 0)
    throw new Error(
      `kb/share no dejó ${String(faltan.length)} de ${String(enviados.length)} nodos: ${faltan.slice(0, 10).join(", ")}`,
    );
}
