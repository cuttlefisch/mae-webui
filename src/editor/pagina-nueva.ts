// SPDX-License-Identifier: GPL-3.0-or-later
// El documento de una página nueva (ADR-036, enmienda 2, de MAE: crear una página desde el navegador),
// como lo construye MAE (KbNodeDoc; su ejemplo, pruebas/datos/paginas/new_node_document.json): la
// raíz es el Y.Map «node», con todas sus claves creadas de una vez, también las vacías (dos que creen
// un contenedor en la misma clave más tarde perderían lo de uno). title y body son Y.Text; id y created,
// textos (created: segundos Unix, puesto al crear y nunca cambiado). El cuerpo es solo el texto: ni el
// cajón, ni :ID:, ni #+title (son sus propias claves).
//
// En una KB org-literal-v1 (la colección lleva body_format «org-literal-v1»: una KB sembrada de
// ficheros org), la página nace completa, como el ejemplo de MAE de una página que se puede
// exportar (new_node_exportable.json): props lleva ID, igual al id del nodo, y la raíz org_header, la
// forma del fichero (property_order, has_title_line, has_filetags_line); con ellas, schema_v «2», como
// lo pone MAE al escribir props. Sin la propiedad ID, `kb export --new-pages` de MAE niega la página
// (not_reproducible): no se podría llevar al repositorio. org_header se crea aquí, con las demás claves,
// y no más tarde: dos que la creen a la vez perderían la de uno. Las líneas #+title: y #+filetags: van
// solo si hay título o etiquetas (MAE: con false y nada que poner, el fichero no lleva la línea).
// En una KB de MAE (sin body_format), nada de eso: org_header haría de la página una de org-literal-v1
// para el editor (esOrgLiteral, campos.ts), e ID ahí es un campo del nodo, no una propiedad.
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
  /** El identificador de cliente de yrs: idClienteKb(huella de quien la crea, su época, la encarnación de la KB). */
  idCliente: number;
  /** Si la KB es org-literal-v1 (esKbOrgLiteral de su colección): la página nace completa. */
  orgLiteral: boolean;
}

/** El body_format de la colección de una KB sembrada de ficheros org (collection_format.rs de MAE). */
export const BODY_FORMAT_ORG_LITERAL_V1 = "org-literal-v1";

/** Si la KB de esta colección (su Y.Doc) es org-literal-v1. */
export function esKbOrgLiteral(coleccion: Y.Doc): boolean {
  return coleccion.getMap("collection").get("body_format") === BODY_FORMAT_ORG_LITERAL_V1;
}

/** La versión del esquema del nodo que pone MAE al escribir props (NODE_SCHEMA_VERSION), en texto. */
export const SCHEMA_V = "2";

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
    const propiedades = new Y.Map<string>();
    nodo.set("props", propiedades);
    nodo.set("created", String(p.creada));
    if (!p.orgLiteral) return;
    propiedades.set("ID", p.id);
    nodo.set("schema_v", SCHEMA_V);
    const cabecera = new Y.Map<unknown>();
    nodo.set("org_header", cabecera);
    const orden = new Y.Array<string>();
    cabecera.set("property_order", orden);
    orden.push(["ID"]);
    cabecera.set("has_title_line", p.titulo !== "");
    cabecera.set("has_filetags_line", (p.etiquetas ?? []).length > 0);
  });
  return doc;
}

/** Un UUID v4 para una página nueva (con el generador del navegador). */
export function idDePaginaNueva(): string {
  return crypto.randomUUID();
}
