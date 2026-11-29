// SPDX-License-Identifier: GPL-3.0-or-later
// El título de una KB a la vista (src/editor/titulo-kb.ts): nunca un identificador.
import { describe, expect, it } from "vitest";
import { usableKbTitle } from "../../src/editor/titulo-kb.ts";

describe("usableKbTitle", () => {
  it("un título que dice algo, tal cual (sin espacios alrededor)", () => {
    expect(usableKbTitle("Recetas de la casa", "recetas")).toBe("Recetas de la casa");
    expect(usableKbTitle("  Inventario ", "inventario")).toBe("Inventario");
  });
  it("vacío, sin título, igual al identificador o con forma de UUID: ninguno", () => {
    const id = "3f2a9c1e-7b4d-4e8a-9f10-2c3d4e5f6a7b";
    expect(usableKbTitle(null, "kb")).toBeUndefined();
    expect(usableKbTitle(undefined, "kb")).toBeUndefined();
    expect(usableKbTitle("   ", "kb")).toBeUndefined();
    expect(usableKbTitle("inventario", "inventario")).toBeUndefined();
    expect(usableKbTitle(id, id)).toBeUndefined();
    expect(usableKbTitle(id.toUpperCase(), "otra")).toBeUndefined();
  });
  it("algo parecido a un UUID pero que no lo es, sí (no se tira un título por su forma)", () => {
    expect(usableKbTitle("Plan 2026-11", "kb")).toBe("Plan 2026-11");
  });
});
