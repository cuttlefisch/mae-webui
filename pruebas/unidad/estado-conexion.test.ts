// SPDX-License-Identifier: GPL-3.0-or-later
// El estado de la conexión en la cabecera (src/editor/estado-conexion.ts): en palabras, nunca el nombre
// interno del estado.
import { describe, expect, it } from "vitest";
import { TEXTO_CONEXION, textoDeConexion } from "../../src/editor/estado-conexion.ts";

describe("textoDeConexion", () => {
  it("cada estado del proveedor, en palabras (ninguno es su nombre interno)", () => {
    for (const [estado, texto] of Object.entries(TEXTO_CONEXION)) {
      expect(texto, estado).not.toBe(estado);
      expect(texto, estado).not.toMatch(/-/);
      expect(textoDeConexion(estado)).toBe(texto);
    }
  });
  it("con su detalle, detrás", () => {
    expect(textoDeConexion("bloqueado", "la clave no está vinculada")).toBe(
      "Detenido: la clave no está vinculada",
    );
    expect(textoDeConexion("en-linea", "")).toBe("Conectado");
  });
});
