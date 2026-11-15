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
 * (`derive_kb_client_id` en shared/sync/src/kb/mod.rs de MAE): FNV-1a de 64 bits sobre los bytes de
 * la huella y luego sobre la época en little-endian, plegado a 53 bits con XOR (nunca 0 ni 1). La
 * valla de época del demonio rechaza las operaciones nuevas con otro identificador.
 */
export function idClienteKb(huellaMiembro: string, epoca: bigint): number {
  const MASCARA_64 = (1n << 64n) - 1n;
  const PRIMO = 0x100000001b3n;
  let h = 0xcbf29ce484222325n;
  const paso = (b: number): void => {
    h = ((h ^ BigInt(b)) * PRIMO) & MASCARA_64;
  };
  for (const b of new TextEncoder().encode(huellaMiembro)) paso(b);
  if (epoca < 0n || epoca > MASCARA_64) throw new RangeError("la época es un u64");
  for (let i = 0n; i < 8n; i++) paso(Number((epoca >> (8n * i)) & 0xffn));
  const mascara53 = (1n << 53n) - 1n;
  const plegado = (h ^ (h >> 53n)) & mascara53;
  return plegado === 0n || plegado === 1n ? 2 : Number(plegado);
}
