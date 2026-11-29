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
  statusChip,
} from "../../src/editor/estado-conexion.ts";
import { HEADER_TEXT } from "../../src/editor/textos-cabecera.ts";
import { MENSAJE_SIN_CLAVE } from "../../src/editor/proveedor.ts";

describe("textoDeConexion", () => {
  it("cada estado del proveedor, en palabras (ninguno es su nombre interno), en los dos idiomas", () => {
    for (const idioma of ["en", "es"] as const)
      for (const [estado, texto] of Object.entries(HEADER_TEXT[idioma].connection)) {
        expect(texto, estado).not.toBe(estado);
        expect(texto, estado).not.toMatch(/-/);
      }
  });
  it("las constantes son las del idioma de la página (sin elección, el inglés)", () => {
    expect(TODO_GUARDADO).toBe("All saved");
    expect(TEXTO_CONEXION).toBe(HEADER_TEXT.en.connection);
    expect(textoDeConexion("en-linea")).toBe(TODO_GUARDADO);
  });
  it("en línea: todo guardado, o guardando si queda algo sin mandar", () => {
    expect(textoDeConexion("en-linea", undefined, false, "en")).toBe("All saved");
    expect(textoDeConexion("en-linea", undefined, true, "en")).toBe("Saving…");
    expect(textoDeConexion("sincronizando", undefined, undefined, "en")).toBe("Saving…");
    expect(textoDeConexion("en-linea", undefined, false, "es")).toBe("Todo guardado");
    expect(textoDeConexion("en-linea", undefined, true, "es")).toBe("Guardando…");
  });
  it("sin conexión: si hay algo escrito, que se guardará al volver", () => {
    expect(textoDeConexion("sin-conexion", undefined, true)).toBe(SE_GUARDARA);
    expect(textoDeConexion("sin-conexion", undefined, undefined, "en")).toBe("Offline");
    expect(textoDeConexion("sin-conexion", undefined, true, "es")).toBe(
      "Sin conexión · lo escrito se guardará al volver",
    );
  });
  it("sin la clave para firmar, que se abra", () => {
    expect(textoDeConexion("sincronizando", MENSAJE_SIN_CLAVE, true)).toBe(ABRE_TU_CLAVE);
    expect(textoDeConexion("sincronizando", MENSAJE_SIN_CLAVE, true, "es")).toBe(
      "Abre tu clave para guardar",
    );
  });
  it("parado, con su porqué detrás", () => {
    expect(textoDeConexion("bloqueado", "la clave no está vinculada", undefined, "es")).toBe(
      "Detenido: la clave no está vinculada",
    );
    expect(textoDeConexion("bloqueado", "x", undefined, "en")).toBe("Stopped: x");
  });
});

describe("statusChip", () => {
  it("todo guardado: sin ficha (callada); la frase sigue siendo la de #estado", () => {
    const f = statusChip("en-linea", undefined, false, "en");
    expect(f.show).toBe(false);
    expect(f.label).toBe(textoDeConexion("en-linea", undefined, false, "en"));
  });
  it("guardando (en línea con algo sin mandar, o sincronizando): de marca y con retraso, para no parpadear con cada tecla", () => {
    for (const [estado, pendiente] of [
      ["en-linea", true],
      ["sincronizando", false],
      ["sincronizando", true],
    ] as const) {
      const f = statusChip(estado, undefined, pendiente, "en");
      expect(f, `${estado} ${String(pendiente)}`).toEqual({
        show: true,
        tone: "brand",
        label: "Saving…",
        delayed: true,
      });
    }
  });
  it("lo que pide atención sale enseguida: sin conexión (aviso), sin clave (aviso), parado o cerrado (fallo), conectando (neutro)", () => {
    const sin = statusChip("sin-conexion", undefined, false, "en");
    expect([sin.show, sin.tone, sin.label, sin.delayed]).toEqual([
      true,
      "warning",
      "Offline",
      false,
    ]);
    expect(statusChip("sin-conexion", undefined, true, "en").label).toBe("Offline · pending");
    expect(statusChip("en-linea", MENSAJE_SIN_CLAVE, true, "en")).toMatchObject({
      show: true,
      tone: "warning",
      label: "Key needed",
      delayed: false,
    });
    expect(statusChip("bloqueado", "por qué", undefined, "en")).toMatchObject({
      show: true,
      tone: "danger",
      label: "Stopped",
    });
    expect(statusChip("cerrado", undefined, undefined, "es")).toMatchObject({
      tone: "danger",
      label: "Cerrado",
    });
    expect(statusChip("conectando", undefined, undefined, "en")).toMatchObject({
      show: true,
      tone: "neutral",
      label: "Connecting…",
      delayed: false,
    });
  });
  it("en línea pero con un detalle (los títulos no llegan): aviso, no callada", () => {
    expect(statusChip("en-linea", "los títulos no llegan", false, "en")).toMatchObject({
      show: true,
      tone: "warning",
      label: "Connected",
      delayed: false,
    });
  });
  it("la ficha dice pocas palabras: ninguna etiqueta pasa de 24 caracteres (cabe en el teléfono)", () => {
    for (const idioma of ["en", "es"] as const)
      for (const estado of [...Object.keys(HEADER_TEXT[idioma].connection), "otro"])
        for (const pendiente of [false, true])
          for (const detalle of [undefined, "un porqué largo de verdad", MENSAJE_SIN_CLAVE])
            expect(
              statusChip(estado, detalle, pendiente, idioma).label.length,
              `${idioma} ${estado}`,
            ).toBeLessThanOrEqual(24);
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
    expect(guardadoHace(0, "es")).toBe("Guardado hace un momento");
    expect(guardadoHace(44_999, "es")).toBe("Guardado hace un momento");
    expect(guardadoHace(45_000, "es")).toBe("Guardado hace 1 min");
    expect(guardadoHace(3 * 60_000, "es")).toBe("Guardado hace 3 min");
    expect(guardadoHace(59 * 60_000, "es")).toBe("Guardado hace 59 min");
    expect(guardadoHace(60 * 60_000, "es")).toBe("Guardado hace 1 h");
    expect(guardadoHace(-5, "es")).toBe("Guardado hace un momento");
    expect(guardadoHace(0, "en")).toBe("Saved just now");
    expect(guardadoHace(3 * 60_000, "en")).toBe("Saved 3 min ago");
    expect(guardadoHace(2 * 60 * 60_000, "en")).toBe("Saved 2 h ago");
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
