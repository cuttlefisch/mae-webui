// SPDX-License-Identifier: GPL-3.0-or-later
// El documento de una página nueva (src/editor/pagina-nueva.ts), contra el ejemplo de MAE
// (pruebas/datos/paginas/new_node_document.json): el mismo update, byte a byte, y las mismas claves con
// sus tipos.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { documentoDePaginaNueva, idDePaginaNueva } from "../../src/editor/pagina-nueva.ts";

const ejemplo = JSON.parse(
  readFileSync(new URL("../datos/paginas/new_node_document.json", import.meta.url), "utf8"),
) as {
  example: {
    body: string;
    client_id: number;
    created: number;
    node_id: string;
    tags: string[];
    title: string;
  };
  root_map: Record<string, { type: string; value: unknown }>;
  update_base64: string;
};

describe("documentoDePaginaNueva", () => {
  const e = ejemplo.example;
  const doc = documentoDePaginaNueva({
    id: e.node_id,
    titulo: e.title,
    cuerpo: e.body,
    etiquetas: e.tags,
    creada: e.created,
    idCliente: e.client_id,
  });
  it("el update es el de MAE, byte a byte", () => {
    const nuestro = Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");
    expect(nuestro).toBe(ejemplo.update_base64);
  });
  it("cada clave de la raíz, con su tipo y su valor (sin schema_v)", () => {
    const nodo = doc.getMap("node");
    const tipo = (v: unknown) =>
      v instanceof Y.Text
        ? "Y.Text"
        : v instanceof Y.Array
          ? "Y.Array"
          : v instanceof Y.Map
            ? "Y.Map"
            : typeof v;
    for (const [clave, { type, value }] of Object.entries(ejemplo.root_map)) {
      const v = nodo.get(clave);
      expect(tipo(v), clave).toBe(type);
      const valor = v instanceof Y.AbstractType ? (v.toJSON() as unknown) : v;
      expect(valor, clave).toEqual(value);
    }
    expect([...nodo.keys()].sort()).toEqual(Object.keys(ejemplo.root_map).sort());
    expect(nodo.has("schema_v")).toBe(false);
  });
  it("un id nuevo es un UUID v4", () => {
    expect(idDePaginaNueva()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});
