// sinComentarios (pruebas/comun/sin-comentarios.ts): lo que quita y lo que deja.
import { describe, expect, it } from "vitest";
import { sinComentarios } from "../comun/sin-comentarios.ts";

describe("sinComentarios", () => {
  it("una llamada comentada (// o /* */) ya no está; la de verdad, sí", () => {
    const f = [
      "  // pendientes.desmontar();",
      "  /* historia.desmontar(); */",
      "  /**",
      "   * politica.desmontar();",
      "   */",
      "  listaMaestra.desmontar(); // la de verdad",
    ].join("\n");
    const s = sinComentarios(f);
    for (const quitada of [
      "pendientes.desmontar()",
      "historia.desmontar()",
      "politica.desmontar()",
    ])
      expect(s).not.toContain(quitada);
    expect(s).toContain("listaMaestra.desmontar();");
    expect(s).not.toContain("la de verdad");
  });

  it("una URL o una cadena con «//» se queda", () => {
    const f = 'const u = "https://x.test/a"; const v = `//b`;';
    expect(sinComentarios(f)).toBe(f);
  });
});
