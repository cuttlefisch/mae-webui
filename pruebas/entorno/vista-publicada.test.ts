// SPDX-License-Identifier: GPL-3.0-or-later
// La vista publicada de una KB sin revisión, contra el demonio de verdad: MAE contesta view
// "published" con la copia de trabajo (el texto vivo, sin revision; la lista, sin view), a quien es
// miembro y a quien solo lee. La pasarela no la deja volver (respuestaPermitida): por /_/kb/query no
// sale el texto vivo. Lo que sí es la vista publicada (una KB con revisión) lo prueban los ejemplos de
// MAE en las pruebas de unidad.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { abrirComo, huellaEditor } from "../../desarrollo/entorno.ts";
import type { ConexionDemonio } from "../../src/demonio/conexion.ts";
import {
  docColeccion,
  docNodo,
  estadoBase64,
  idClienteKb,
  comprobarSembrados,
} from "../../src/demonio/kb.ts";
import { respuestaPermitida } from "../../src/servicio/bff/pasarela.ts";

const kb = `sin-revision-${randomBytes(4).toString("hex")}`;
const CUERPO = "* Borrador\nTexto vivo, sin aprobar.\n";
const NODOS = [{ id: "n1", titulo: "Borrador", cuerpo: CUERPO, creado: "0" }];
const abiertas: ConexionDemonio[] = [];
const como = async (q: Parameters<typeof abrirComo>[0]) => {
  const c = await abrirComo(q);
  abiertas.push(c);
  return c;
};

beforeAll(async () => {
  const a = await como("editor-a");
  const id = idClienteKb(huellaEditor("editor-a"), 0n);
  const compartida = await a.pedir("kb/share", {
    kb_id: kb,
    name: kb,
    creator: "editor-a",
    collection_state: estadoBase64(docColeccion(kb, "editor-a", NODOS, id)),
    nodes: NODOS.map((n) => ({ id: n.id, state: estadoBase64(docNodo(n, id)) })),
  });
  await comprobarSembrados(
    (m, p) => a.pedir(m, p),
    kb,
    NODOS.map((n) => n.id),
    compartida,
  );
  await a.pedir("kb/add_member", {
    kb_id: kb,
    member: huellaEditor("lector"),
    role: "viewer",
    label: "lector",
  });
});

afterAll(() => {
  for (const c of abiertas) c.cerrar();
});

/** Lo que la pasarela recibiría del demonio: el sobre JSON-RPC con el resultado. */
const sobre = (result: unknown) => ({ jsonrpc: "2.0", id: 1, result });

describe("la vista publicada de una KB sin revisión, contra el demonio", () => {
  for (const quien of ["editor-a", "lector"] as const) {
    it(`${quien}: MAE contesta con la copia de trabajo, y la pasarela no la deja volver`, async () => {
      const c = await como(quien);
      const get = {
        method: "kb/query.get",
        params: { kb_id: kb, node_id: "n1", view: "published" },
      };
      const r = (await c.pedir(get.method, get.params)) as Record<string, unknown>;
      // El texto vivo, sin revision.
      expect(r["body"]).toBe(CUERPO);
      expect(Object.hasOwn(r, "revision")).toBe(false);
      expect(respuestaPermitida(get, sobre(r))).toBe(false);

      const list = { method: "kb/query.list", params: { kb_id: kb, view: "published" } };
      const l = (await c.pedir(list.method, list.params)) as Record<string, unknown>;
      expect((l["nodes"] as { id: string }[]).map((n) => n.id)).toEqual(["n1"]);
      expect(l["view"]).toBeUndefined();
      expect(respuestaPermitida(list, sobre(l))).toBe(false);
    });
  }
});
