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
  comprobarSembrados,
  type PedirKb,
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

  // Los de derive_kb_client_id_at de MAE (mae_sync; un ejemplo de usar y
  // tirar): la encarnación entra solo si no es 0.
  const FP = "SHA256:" + "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  it("con la encarnación, coincide con derive_kb_client_id_at de MAE", () => {
    expect(idClienteKb(FP, 0n, 0n)).toBe(2945948540816589);
    expect(idClienteKb(FP, 7n, 1n)).toBe(1297252870832001);
    expect(idClienteKb(FP, (1n << 64n) - 1n, 12345678901234567890n)).toBe(5600278688974789);
  });

  it("la encarnación 0 es el identificador de siempre; otra lo cambia; es un u64", () => {
    for (const [h, e] of vectores)
      expect(idClienteKb(h, BigInt(e), 0n)).toBe(idClienteKb(h, BigInt(e)));
    expect(idClienteKb(FP, 7n)).toBe(7355973165344850);
    expect(idClienteKb(FP, 7n, 1n)).not.toBe(idClienteKb(FP, 7n));
    expect(idClienteKb(FP, 7n, 1n)).not.toBe(idClienteKb(FP, 7n, 2n));
    expect(() => idClienteKb(FP, 0n, -1n)).toThrow(RangeError);
    expect(() => idClienteKb(FP, 0n, 1n << 64n)).toThrow(RangeError);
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

describe("comprobarSembrados: tras kb/share, cada nodo está", () => {
  /** Un demonio de mentira: kb/node_fetch de los nodos de `hay`; los demás, una negativa. */
  const demonio = (hay: readonly string[]) => {
    const pedidos: string[] = [];
    const pedir: PedirKb = (m, p) => {
      const id = (p as { node_id: string }).node_id;
      pedidos.push(`${m} ${id}`);
      return hay.includes(id)
        ? Promise.resolve({ state: "" })
        : Promise.reject(new Error("node not found"));
    };
    return { pedir, pedidos };
  };

  it("todos, y sin refused_nodes (MAE 0.14.346): se mira cada uno, y pasa", async () => {
    const d = demonio(["n1", "n2"]);
    await comprobarSembrados(d.pedir, "kb", ["n1", "n2"], { kb_id: "kb" });
    expect(d.pedidos).toEqual(["kb/node_fetch n1", "kb/node_fetch n2"]);
  });

  it("uno que el demonio saltó sin decirlo: un error que lo nombra", async () => {
    const d = demonio(["n1"]);
    await expect(comprobarSembrados(d.pedir, "kb", ["n1", "n2"], { kb_id: "kb" })).rejects.toThrow(
      /no dejó 1 de 2 nodos: n2/,
    );
  });

  it("refused_nodes con alguno: un error, sin mirar más; vacío, se mira igual", async () => {
    const d = demonio(["n1", "n2"]);
    await expect(
      comprobarSembrados(d.pedir, "kb", ["n1", "n2"], { refused_nodes: [{ id: "n2" }] }),
    ).rejects.toThrow(/rechazó 1 nodos/);
    expect(d.pedidos).toEqual([]);
    await comprobarSembrados(d.pedir, "kb", ["n1", "n2"], { refused_nodes: [] });
    expect(d.pedidos).toHaveLength(2);
  });
});
