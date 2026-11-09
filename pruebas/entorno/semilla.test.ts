// SPDX-License-Identifier: GPL-3.0-or-later
// La KB que siembra desarrollo/semilla.ts (scripts/entorno.sh arrancar y pruebas).
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { aplicarBase64, cuerpoDe } from "../../src/demonio/kb.ts";
import { abrirComo, huellaEditor, KB_DEMO } from "../../desarrollo/entorno.ts";
import { documentoSintetico } from "../comun/sinteticos.ts";

describe("la KB sembrada", () => {
  it("tiene 12 nodos de editor-a, con los documentos sintéticos; editor-b es editor y el lector, viewer", async () => {
    const b = await abrirComo("editor-b");
    try {
      const r = (await b.pedir("kb/join", { kb_id: KB_DEMO })) as {
        nodes: { id: string; state: string }[];
        collection_state: string;
      };
      const col = new Y.Doc();
      aplicarBase64(col, r.collection_state);
      const raiz = col.getMap("collection");
      expect(raiz.get("owner")).toBe(huellaEditor("editor-a"));
      const roles = (raiz.get("member_roles") as Y.Map<unknown>).toJSON() as Record<
        string,
        { role: string; epoch: string }
      >;
      // Volver a sembrar (scripts/entorno.sh arrancar otra vez) no cambia la época de editor-b.
      expect(roles[huellaEditor("editor-b")]).toMatchObject({ role: "editor", epoch: "0" });
      expect(roles[huellaEditor("editor-c")]).toBeUndefined();
      // El lector del almacén de lectura, solo lector.
      expect(roles[huellaEditor("lector")]?.role).toBe("viewer");
      const manifiesto = (raiz.get("nodes") as Y.Map<string>).toJSON();
      expect(Object.keys(manifiesto).sort()).toEqual(
        Array.from({ length: 12 }, (_, i) => `n${String(i + 1).padStart(2, "0")}`),
      );
      const n03 = r.nodes.find((n) => n.id === "n03");
      const doc = new Y.Doc();
      aplicarBase64(doc, n03?.state ?? "");
      // El cuerpo es el sintético 3 tal cual, salvo lo que se editó desde la siembra (nada en n03).
      expect(cuerpoDe(doc)).toBe(documentoSintetico(3).texto.toWellFormed());
    } finally {
      b.cerrar();
    }
  });
});

describe("repetir la siembra", () => {
  it("devuelve el rol a editor-b si una siembra anterior se cortó antes de darlo", async () => {
    const { execFileSync } = await import("node:child_process");
    const { randomBytes } = await import("node:crypto");
    const kb = `siembra-${randomBytes(4).toString("hex")}`;
    const sembrar = () =>
      execFileSync(
        process.execPath,
        [new URL("../../desarrollo/semilla.ts", import.meta.url).pathname],
        // Con plazo: una llamada síncrona colgada pararía el bucle de eventos, y con él el plazo
        // de vitest.
        { env: { ...process.env, MAE_WEB_KB_DEMO: kb }, timeout: 30_000 },
      );
    sembrar();
    const a = await abrirComo("editor-a");
    try {
      // Como si la primera siembra se hubiera cortado entre compartir y dar el rol.
      await a.pedir("kb/remove_member", { kb_id: kb, member: huellaEditor("editor-b") });
      sembrar();
      const r = (await a.pedir("kb/join", { kb_id: kb })) as { collection_state: string };
      const col = new Y.Doc();
      aplicarBase64(col, r.collection_state);
      const roles = (
        col.getMap("collection").get("member_roles") as Y.Map<unknown>
      ).toJSON() as Record<string, { role: string }>;
      expect(roles[huellaEditor("editor-b")]?.role).toBe("editor");
    } finally {
      a.cerrar();
    }
  });
});
