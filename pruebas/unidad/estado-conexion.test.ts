// SPDX-License-Identifier: GPL-3.0-or-later
// El estado de la conexión y de lo escrito en la cabecera, y el de un nodo que no se puede editar
// (src/editor/estado-conexion.ts): en palabras, nunca el nombre interno del estado; si hay algo sin
// mandar, se dice.
import { describe, expect, it } from "vitest";
import {
  ABRE_TU_CLAVE,
  SE_GUARDARA,
  TEXTO_CONEXION,
  TODO_GUARDADO,
  textoDeConexion,
  textoDeModo,
  textoDePresentes,
  guardadoHace,
  nombreDeCopia,
} from "../../src/editor/estado-conexion.ts";
import { MENSAJE_SIN_CLAVE } from "../../src/editor/proveedor.ts";

describe("textoDeConexion", () => {
  it("cada estado del proveedor, en palabras (ninguno es su nombre interno)", () => {
    for (const [estado, texto] of Object.entries(TEXTO_CONEXION)) {
      expect(texto, estado).not.toBe(estado);
      expect(texto, estado).not.toMatch(/-/);
    }
  });
  it("en línea: todo guardado, o guardando si queda algo sin mandar", () => {
    expect(textoDeConexion("en-linea")).toBe(TODO_GUARDADO);
    expect(textoDeConexion("en-linea", undefined, false)).toBe(TODO_GUARDADO);
    expect(textoDeConexion("en-linea", undefined, true)).toBe("Guardando…");
    expect(textoDeConexion("sincronizando")).toBe("Guardando…");
  });
  it("sin conexión: si hay algo escrito, que se guardará al volver", () => {
    expect(textoDeConexion("sin-conexion", undefined, true)).toBe(SE_GUARDARA);
    expect(textoDeConexion("sin-conexion")).toBe("Sin conexión");
  });
  it("sin la clave para firmar, que se abra", () => {
    expect(textoDeConexion("sincronizando", MENSAJE_SIN_CLAVE, true)).toBe(ABRE_TU_CLAVE);
  });
  it("parado, con su porqué detrás", () => {
    expect(textoDeConexion("bloqueado", "la clave no está vinculada")).toBe(
      "Detenido: la clave no está vinculada",
    );
  });
});

describe("textoDeModo", () => {
  it("retirado, parado por otra cosa, de solo lectura, o nada", () => {
    expect(textoDeModo({ soloLectura: false, parado: { motivo: "retirado", mensaje: "x" } })).toBe(
      "Esta página ya no está en la KB.",
    );
    expect(
      textoDeModo({ soloLectura: false, parado: { motivo: "rechazado", mensaje: "no cabe" } }),
    ).toBe("Esta página está parada: no cabe");
    expect(textoDeModo({ soloLectura: true })).toBe("Solo lectura: puedes leerla, no cambiarla.");
    expect(textoDeModo({ soloLectura: false })).toBeNull();
  });
});

describe("textoDePresentes", () => {
  it("por su nombre, sin repetir (dos pestañas de la misma persona), en orden; sin nadie, nada", () => {
    expect(textoDePresentes(["Usuario 2", "Usuario 1", "Usuario 2", " "])).toBe(
      "En esta página: Usuario 1, Usuario 2",
    );
    expect(textoDePresentes([])).toBe("");
  });
});

describe("guardadoHace", () => {
  it("en palabras: un momento, minutos, horas", () => {
    expect(guardadoHace(0)).toBe("Guardado hace un momento");
    expect(guardadoHace(44_999)).toBe("Guardado hace un momento");
    expect(guardadoHace(45_000)).toBe("Guardado hace 1 min");
    expect(guardadoHace(3 * 60_000)).toBe("Guardado hace 3 min");
    expect(guardadoHace(59 * 60_000)).toBe("Guardado hace 59 min");
    expect(guardadoHace(60 * 60_000)).toBe("Guardado hace 1 h");
    expect(guardadoHace(-5)).toBe("Guardado hace un momento");
  });
});

describe("nombreDeCopia", () => {
  it("el título, sin lo que no cabe en un fichero; sin título (o solo puntos), el id", () => {
    expect(nombreDeCopia("Plan de copias", "n1")).toBe("Plan de copias.org");
    expect(nombreDeCopia('a/b\\c:d*e?"f<g>h|i', "n1")).toBe("abcdefghi.org");
    expect(nombreDeCopia("  ", "n1")).toBe("n1.org");
    expect(nombreDeCopia("..", "n1")).toBe("n1.org");
    expect(nombreDeCopia("x".repeat(200), "n1")).toBe(`${"x".repeat(80)}.org`);
  });
});
