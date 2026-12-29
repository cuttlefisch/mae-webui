// SPDX-License-Identifier: GPL-3.0-or-later
// mae-org en Node (src/lector/mae-org-node.ts): la misma comprobación de huella que en el navegador.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HuellaIncorrecta } from "../../src/comun/huella-wasm.ts";
import { cargarMaeOrgNode } from "../../src/lector/mae-org-node.ts";

const WASM = new URL("../../vendor/mae-org/mae_org_wasm.wasm", import.meta.url);

describe("cargarMaeOrgNode", () => {
  it("el WASM fijado carga; uno con un byte cambiado, HuellaIncorrecta y no se instancia", async () => {
    await expect(cargarMaeOrgNode()).resolves.toBeDefined();
    const otro = new Uint8Array(readFileSync(WASM));
    otro[otro.length - 1] = (otro[otro.length - 1] ?? 0) ^ 1;
    await expect(cargarMaeOrgNode(() => otro)).rejects.toBeInstanceOf(HuellaIncorrecta);
  });
});
