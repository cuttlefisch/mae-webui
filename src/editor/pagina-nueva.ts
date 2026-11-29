// SPDX-License-Identifier: GPL-3.0-or-later
// El documento de una página nueva (ADR-036, enmienda 2, de MAE: crear una página desde el navegador),
// como lo construye MAE (KbNodeDoc; su ejemplo, pruebas/datos/paginas/new_node_document.json): la
// raíz es el Y.Map «node», con todas sus claves creadas de una vez, también las vacías (dos que creen
// un contenedor en la misma clave más tarde perderían lo de uno). title y body son Y.Text; id y created,
// textos (created: segundos Unix, puesto al crear y nunca cambiado). El cuerpo es solo el texto: ni el
// cajón, ni :ID:, ni #+title (son sus propias claves). Sin schema_v (llega con el primer campo v2).
//
// El orden de las claves es el de MAE: así el update es el mismo, byte a byte, que el suyo (la prueba
// lo compara con el del ejemplo).
import * as Y from "yjs";

export interface PaginaNueva {
  /** Un UUID v4: lo crea el cliente. */
  id: string;
  titulo: string;
  cuerpo?: string;
  etiquetas?: readonly string[];
  /** Segundos Unix. */
  creada: number;
  /** El identificador de cliente de yrs: idClienteKb(huella de quien la crea, su época). */
  idCliente: number;
}

/** El Y.Doc de una página nueva. */
export function documentoDePaginaNueva(p: PaginaNueva): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = p.idCliente;
  doc.transact(() => {
    const nodo = doc.getMap("node");
    nodo.set("id", p.id);
    const titulo = new Y.Text();
    nodo.set("title", titulo);
    titulo.insert(0, p.titulo);
    const cuerpo = new Y.Text();
    nodo.set("body", cuerpo);
    cuerpo.insert(0, p.cuerpo ?? "");
    const etiquetas = new Y.Array<string>();
    nodo.set("tags", etiquetas);
    etiquetas.push([...(p.etiquetas ?? [])]);
    nodo.set("links", new Y.Array());
    nodo.set("meta", new Y.Map());
    nodo.set("aliases", new Y.Array());
    nodo.set("props", new Y.Map());
    nodo.set("created", String(p.creada));
  });
  return doc;
}

/** Un UUID v4 para una página nueva (con el generador del navegador). */
export function idDePaginaNueva(): string {
  return crypto.randomUUID();
}
