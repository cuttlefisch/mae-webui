// SPDX-License-Identifier: GPL-3.0-or-later
// El documento de una página nueva (src/editor/pagina-nueva.ts). En una KB de MAE, contra su ejemplo
// (pruebas/datos/paginas/new_node_document.json): el mismo update, byte a byte, y las mismas claves con
// sus tipos. En una KB org-literal-v1, la página nace completa: lo mismo, más props.ID, schema_v y
// org_header, byte a byte contra el ejemplo de MAE (new_node_exportable.json).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  BODY_FORMAT_ORG_LITERAL_V1,
  SCHEMA_V,
  documentoDePaginaNueva,
  esKbOrgLiteral,
  idDePaginaNueva,
} from "../../src/editor/pagina-nueva.ts";
import { esOrgLiteral } from "../../src/editor/campos.ts";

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

describe("documentoDePaginaNueva, en una KB de MAE", () => {
  const e = ejemplo.example;
  const doc = documentoDePaginaNueva({
    id: e.node_id,
    titulo: e.title,
    cuerpo: e.body,
    etiquetas: e.tags,
    creada: e.created,
    idCliente: e.client_id,
    orgLiteral: false,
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
    expect(esOrgLiteral(doc)).toBe(false);
  });
  it("un id nuevo es un UUID v4", () => {
    expect(idDePaginaNueva()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});

describe("documentoDePaginaNueva, en una KB org-literal-v1 (nace completa)", () => {
  const e = ejemplo.example;
  const pagina = (titulo: string, etiquetas: readonly string[]) =>
    documentoDePaginaNueva({
      id: e.node_id,
      titulo,
      cuerpo: e.body,
      etiquetas,
      creada: e.created,
      idCliente: e.client_id,
      orgLiteral: true,
    });
  const tipo = (v: unknown) =>
    v instanceof Y.Text
      ? "Y.Text"
      : v instanceof Y.Array
        ? "Y.Array"
        : v instanceof Y.Map
          ? "Y.Map"
          : typeof v;

  it("lleva ID en props, igual al id del nodo, schema_v «2» y org_header con su forma", () => {
    const nodo = pagina(e.title, e.tags).getMap("node");
    expect(tipo(nodo.get("props"))).toBe("Y.Map");
    expect((nodo.get("props") as Y.Map<unknown>).toJSON()).toEqual({ ID: e.node_id });
    expect(nodo.get("schema_v")).toBe("2");
    expect(SCHEMA_V).toBe("2");
    const h = nodo.get("org_header");
    expect(tipo(h)).toBe("Y.Map");
    const cabecera = h as Y.Map<unknown>;
    expect(tipo(cabecera.get("property_order"))).toBe("Y.Array");
    expect(cabecera.toJSON()).toEqual({
      property_order: ["ID"],
      has_title_line: true,
      has_filetags_line: true,
    });
  });

  it("lo demás, como en una KB de MAE: las mismas claves, tipos y valores (props aparte)", () => {
    const nodo = pagina(e.title, e.tags).getMap("node");
    for (const [clave, { type, value }] of Object.entries(ejemplo.root_map)) {
      if (clave === "props") continue;
      const v = nodo.get(clave);
      expect(tipo(v), clave).toBe(type);
      expect(v instanceof Y.AbstractType ? (v.toJSON() as unknown) : v, clave).toEqual(value);
    }
    expect([...nodo.keys()].sort()).toEqual(
      [...Object.keys(ejemplo.root_map), "schema_v", "org_header"].sort(),
    );
  });

  it("sin título ni etiquetas, el fichero no lleva #+title: ni #+filetags:", () => {
    const cabecera = pagina("", []).getMap("node").get("org_header") as Y.Map<unknown>;
    expect(cabecera.get("has_title_line")).toBe(false);
    expect(cabecera.get("has_filetags_line")).toBe(false);
    const solo = pagina("Con título", []).getMap("node").get("org_header") as Y.Map<unknown>;
    expect(solo.get("has_title_line")).toBe(true);
    expect(solo.get("has_filetags_line")).toBe(false);
  });

  it("el editor la trata como de org-literal-v1, y su update da lo mismo en otro documento", () => {
    const doc = pagina(e.title, e.tags);
    expect(esOrgLiteral(doc)).toBe(true);
    const otro = new Y.Doc();
    Y.applyUpdate(otro, Y.encodeStateAsUpdate(doc));
    expect(otro.getMap("node").toJSON()).toEqual(doc.getMap("node").toJSON());
    // Todo de quien la crea, en una sola transacción: ninguna operación de otro cliente.
    expect([...Y.decodeStateVector(Y.encodeStateVector(doc)).keys()]).toEqual([e.client_id]);
  });
});

describe("esKbOrgLiteral: el body_format de la colección", () => {
  const coleccion = (body_format?: unknown) => {
    const d = new Y.Doc();
    if (body_format !== undefined) d.getMap("collection").set("body_format", body_format);
    return d;
  };
  it("org-literal-v1 sí; sin clave, vacío u otro valor, no", () => {
    expect(BODY_FORMAT_ORG_LITERAL_V1).toBe("org-literal-v1");
    expect(esKbOrgLiteral(coleccion("org-literal-v1"))).toBe(true);
    expect(esKbOrgLiteral(coleccion())).toBe(false);
    expect(esKbOrgLiteral(coleccion(""))).toBe(false);
    expect(esKbOrgLiteral(coleccion("org-literal-v2"))).toBe(false);
  });
});

describe("documentoDePaginaNueva, contra el ejemplo de MAE de una página que se puede exportar", () => {
  const bytes = readFileSync(new URL("../datos/paginas/new_node_exportable.json", import.meta.url));
  const exportable = JSON.parse(bytes.toString("utf8")) as {
    example: {
      body: string;
      client_id: number;
      created: number;
      node_id: string;
      tags: string[];
      title: string;
    };
    update_base64: string;
    exported_file: { path: string; text: string };
  };
  it("el ejemplo es el copiado (su huella, la de PROCEDENCIA)", () => {
    const procedencia = readFileSync(
      new URL("../datos/paginas/PROCEDENCIA", import.meta.url),
      "utf8",
    );
    expect(procedencia).toContain(`sha256: ${createHash("sha256").update(bytes).digest("hex")}`);
  });
  it("el update es el de MAE, byte a byte", () => {
    const e = exportable.example;
    const doc = documentoDePaginaNueva({
      id: e.node_id,
      titulo: e.title,
      cuerpo: e.body,
      etiquetas: e.tags,
      creada: e.created,
      idCliente: e.client_id,
      orgLiteral: true,
    });
    expect(Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64")).toBe(
      exportable.update_base64,
    );
  });
  it("y el fichero que exporta MAE lleva su :ID:, el del nodo", () => {
    const e = exportable.example;
    expect(exportable.exported_file.path).toBe(`new/${e.node_id}.org`);
    expect(exportable.exported_file.text).toContain(`:ID: ${e.node_id}\n`);
  });
});
