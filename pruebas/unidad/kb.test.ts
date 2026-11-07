// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  aplicarBase64,
  cuerpoDe,
  docColeccion,
  docNodo,
  estadoBase64,
  idClienteKb,
} from "../../src/demonio/kb.ts";

const { vectores } = JSON.parse(
  readFileSync(new URL("../datos/id-cliente-kb.json", import.meta.url), "utf8"),
) as { vectores: [string, string, number][] };

describe("identificador de cliente de MAE", () => {
  it("coincide con derive_kb_client_id de MAE en todos los vectores", () => {
    expect(vectores.length).toBeGreaterThanOrEqual(24);
    for (const [h, e, id] of vectores) expect(idClienteKb(h, BigInt(e)), `${h} ${e}`).toBe(id);
  });

  it("siempre cabe en 53 bits, nunca es 0 ni 1, y la época lo cambia", () => {
    for (const [h, e] of vectores) {
      const id = idClienteKb(h, BigInt(e));
      expect(Number.isSafeInteger(id) && id > 1).toBe(true);
    }
    expect(idClienteKb("SHA256:x", 0n)).not.toBe(idClienteKb("SHA256:x", 1n));
    expect(() => idClienteKb("SHA256:x", -1n)).toThrow(RangeError);
    expect(() => idClienteKb("SHA256:x", 1n << 64n)).toThrow(RangeError);
  });
});

describe("documentos de una KB nativa", () => {
  it("un nodo tiene la forma de KbNodeDoc::new", () => {
    const doc = docNodo({
      id: "n1",
      titulo: "Título",
      cuerpo: "* A\n𝄞\n",
      etiquetas: ["x"],
      creado: "7",
    });
    const raiz = doc.getMap("node");
    expect([...raiz.keys()].sort()).toEqual(
      ["aliases", "body", "created", "id", "links", "meta", "props", "tags", "title"].sort(),
    );
    expect(raiz.get("id")).toBe("n1");
    expect(raiz.get("title")).toBeInstanceOf(Y.Text);
    expect(String(raiz.get("title"))).toBe("Título");
    expect(cuerpoDe(doc)).toBe("* A\n𝄞\n");
    expect((raiz.get("tags") as Y.Array<string>).toArray()).toEqual(["x"]);
    for (const k of ["links", "aliases"]) expect(raiz.get(k)).toBeInstanceOf(Y.Array);
    for (const k of ["meta", "props"]) expect(raiz.get(k)).toBeInstanceOf(Y.Map);
    expect(raiz.get("created")).toBe("7");
  });

  it("la colección tiene la forma de KbCollectionDoc::new, con el manifiesto", () => {
    const doc = docColeccion("Demo", "editor-a", [
      { id: "n1", titulo: "Uno" },
      { id: "n2", titulo: "Dos" },
    ]);
    const raiz = doc.getMap("collection");
    expect([...raiz.keys()].sort()).toEqual(["creator", "leases", "members", "name", "nodes"]);
    expect(raiz.get("name")).toBe("Demo");
    expect((raiz.get("nodes") as Y.Map<string>).toJSON()).toEqual({ n1: "Uno", n2: "Dos" });
    expect((raiz.get("members") as Y.Array<string>).toArray()).toEqual(["editor-a"]);
    expect(raiz.get("leases")).toBeInstanceOf(Y.Map);
  });

  it("con idCliente, todas las operaciones son de ese autor; sin él, de otro", () => {
    const id = idClienteKb("SHA256:x", 0n);
    const autores = (d: Y.Doc) => [...Y.decodeStateVector(Y.encodeStateVector(d)).keys()];
    expect(autores(docNodo({ id: "n", titulo: "t", cuerpo: "c", creado: "0" }, id))).toEqual([id]);
    expect(autores(docColeccion("D", "a", [{ id: "n", titulo: "t" }], id))).toEqual([id]);
    expect(autores(docNodo({ id: "n", titulo: "t", cuerpo: "c", creado: "0" }))).not.toEqual([id]);
  });

  it("el mismo nodo con el mismo autor, aplicado dos veces, no duplica texto (semilla repetible)", () => {
    const id = idClienteKb("SHA256:x", 0n);
    const n = { id: "n", titulo: "t", cuerpo: "cuerpo", creado: "0" };
    const destino = new Y.Doc();
    aplicarBase64(destino, estadoBase64(docNodo(n, id)));
    aplicarBase64(destino, estadoBase64(docNodo(n, id)));
    expect(cuerpoDe(destino)).toBe("cuerpo");
  });

  it("el estado viaja en v1 y base64 y se reconstruye igual", () => {
    const doc = docNodo({ id: "n", titulo: "t", cuerpo: "ñ\r\n€", creado: "0" });
    const b64 = estadoBase64(doc);
    expect(b64).toMatch(/^[A-Za-z0-9+/]+=*$/);
    const copia = new Y.Doc();
    aplicarBase64(copia, b64);
    expect(cuerpoDe(copia)).toBe("ñ\r\n€");
    expect(() => cuerpoDe(new Y.Doc())).toThrow(/body/);
  });
});
