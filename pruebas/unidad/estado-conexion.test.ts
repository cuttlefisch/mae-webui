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
  ESTADO_SOLO_LECTURA,
  textoDeConexion,
  textoDeModo,
  textoDePresentes,
  guardadoHace,
  nombreDeCopia,
  statusChip,
  detalleEnIdioma,
} from "../../src/editor/estado-conexion.ts";
import { NO_ACCESS } from "../../src/editor/no-access.ts";
import { PUBLISHED_VIEW_ONLY_TEXT, PUBLISHED_VIEW_TEXT } from "../../src/editor/published-view.ts";
import { KB_WITHDRAWN_TEXT, WITHDRAWN_TEXT } from "../../src/editor/retirada.ts";
import { PAGE_TEXT } from "../../src/editor/textos-pagina.ts";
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
    expect(textoDeConexion("sincronizando", MENSAJE_SIN_CLAVE, true, undefined, "sin-clave")).toBe(
      ABRE_TU_CLAVE,
    );
    expect(textoDeConexion("sincronizando", MENSAJE_SIN_CLAVE, true, "es", "sin-clave")).toBe(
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
    expect(statusChip("en-linea", MENSAJE_SIN_CLAVE, true, "en", "sin-clave")).toMatchObject({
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
              statusChip(
                estado,
                detalle,
                pendiente,
                idioma,
                detalle === MENSAJE_SIN_CLAVE ? "sin-clave" : undefined,
              ).label.length,
              `${idioma} ${estado}`,
            ).toBeLessThanOrEqual(24);
  });
});

describe("una KB de solo lectura", () => {
  it("dice «Solo lectura», en ficha neutra, sea cual sea el detalle de la sesión del editor", () => {
    for (const idioma of ["en", "es"] as const)
      for (const detalle of [
        undefined,
        "Tu cuenta no está vinculada a una clave de MAE",
        MENSAJE_SIN_CLAVE,
      ]) {
        expect(textoDeConexion(ESTADO_SOLO_LECTURA, detalle, true, idioma)).toBe(
          HEADER_TEXT[idioma].readOnly,
        );
        expect(statusChip(ESTADO_SOLO_LECTURA, detalle, true, idioma)).toEqual({
          show: true,
          tone: "neutral",
          label: HEADER_TEXT[idioma].readOnly,
          delayed: false,
        });
      }
  });
});

describe("textoDeModo", () => {
  const retirado = { soloLectura: false, parado: { motivo: "retirado" as const, mensaje: "x" } };
  const rechazado = {
    soloLectura: false,
    parado: { motivo: "rechazado" as const, mensaje: "no cabe" },
  };
  const kbSoloLectura = {
    soloLectura: false,
    parado: { motivo: "kb-solo-lectura" as const, mensaje: "KB 'kb1' is read-only" },
  };
  it("la KB pasó a solo lectura: su texto, en cada idioma, no el de MAE", () => {
    expect(textoDeModo(kbSoloLectura, "es")).toBe(PAGE_TEXT.es.kbNowReadOnly);
    expect(textoDeModo(kbSoloLectura, "en")).toBe(PAGE_TEXT.en.kbNowReadOnly);
    expect(PAGE_TEXT.es.kbNowReadOnly).toMatch(/solo lectura/);
    expect(PAGE_TEXT.en.kbNowReadOnly).toMatch(/read-only/);
    expect(textoDeModo(kbSoloLectura, "en")).not.toMatch(/kb1/);
  });
  const restaurado = { soloLectura: false, parado: { motivo: "restaurado", mensaje: "x" } };
  it("si MAE volvió a una copia anterior, dice qué hacer con lo que se ve, en los dos idiomas", () => {
    expect(textoDeModo(restaurado, "es")).toBe(PAGE_TEXT.es.pageRestored);
    expect(textoDeModo(restaurado, "en")).toBe(PAGE_TEXT.en.pageRestored);
    expect(PAGE_TEXT.es.pageRestored).toMatch(/ya no está guardado.*Copia.*vuelve a abrir/);
    expect(PAGE_TEXT.en.pageRestored).toMatch(/no longer saved.*Copy.*open the page again/);
  });
  it("en español, lo de siempre: retirado, parado por otra cosa, de solo lectura, o nada", () => {
    expect(textoDeModo(retirado, "es")).toBe("Esta página ya no está en la KB.");
    expect(textoDeModo(rechazado, "es")).toBe("Esta página está parada: no cabe");
    expect(textoDeModo({ soloLectura: true }, "es")).toBe(
      "Solo lectura: puedes leerla, no cambiarla.",
    );
    expect(textoDeModo({ soloLectura: false }, "es")).toBeNull();
  });
  it("en inglés (el de omisión), del catálogo de la página", () => {
    expect(textoDeModo(retirado, "en")).toBe(PAGE_TEXT.en.pageRemoved);
    expect(textoDeModo(rechazado, "en")).toBe("This page has stopped: no cabe");
    expect(textoDeModo({ soloLectura: true }, "en")).toBe(PAGE_TEXT.en.readOnly);
    expect(textoDeModo({ soloLectura: true })).toBe(PAGE_TEXT.en.readOnly);
    expect(textoDeModo({ soloLectura: false }, "en")).toBeNull();
  });
});

describe("textoDePresentes", () => {
  it("por su nombre, sin repetir (dos pestañas de la misma persona), en orden; sin nadie, nada", () => {
    expect(textoDePresentes(["Usuario 2", "Usuario 1", "Usuario 2", " "], "es")).toBe(
      "En esta página: Usuario 1, Usuario 2",
    );
    expect(textoDePresentes(["Usuario 2", "Usuario 1"], "en")).toBe(
      "On this page: Usuario 1, Usuario 2",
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

// Los textos fijos de la sesión (solo la versión publicada, KB retirada), en el idioma de la
// interfaz: se eligen por el `motivo`, no por la frase que venga.
describe("detalleEnIdioma", () => {
  const casos = [
    ["solo-publicada", PUBLISHED_VIEW_TEXT.es.text, PUBLISHED_VIEW_TEXT.en.text],
    ["retirada", WITHDRAWN_TEXT.es.status, WITHDRAWN_TEXT.en.status],
    ["sin-acceso", NO_ACCESS.es.text, NO_ACCESS.en.text],
    ["pendiente", NO_ACCESS.es.pending, NO_ACCESS.en.pending],
  ] as const;

  it.each(casos)("%s: su frase, diga lo que diga el detalle", (motivo, es, en) => {
    expect(detalleEnIdioma("otra redacción", "es", motivo)).toBe(es);
    expect(detalleEnIdioma("otra redacción", "en", motivo)).toBe(en);
    expect(textoDeConexion("bloqueado", "otra redacción", false, "en", motivo)).toContain(en);
  });

  it("sin motivo, la misma frase no se reconoce", () => {
    expect(detalleEnIdioma(PUBLISHED_VIEW_ONLY_TEXT, "en")).toBe(PUBLISHED_VIEW_ONLY_TEXT);
    expect(detalleEnIdioma(KB_WITHDRAWN_TEXT, "en")).toBe(KB_WITHDRAWN_TEXT);
  });

  it.each([
    ["sin-clave", "openKey", "keyNeeded"],
    ["reintentando", "retrying", "retryingChip"],
    ["sin-guardar", "notSaved", "notSavedChip"],
  ] as const)("%s: el estado y la ficha, por el motivo", (motivo, frase, ficha) => {
    const t = HEADER_TEXT.en;
    expect(textoDeConexion("sincronizando", "otra redacción", true, "en", motivo)).toBe(t[frase]);
    expect(statusChip("sincronizando", "otra redacción", true, "en", motivo).label).toBe(t[ficha]);
  });

  it("la página parada porque la sesión terminó: la frase de su motivo", () => {
    const parado = {
      motivo: "detenido",
      mensaje: "otra redacción",
      motivoSesion: "retirada",
    } as const;
    expect(textoDeModo({ soloLectura: false, parado }, "en")).toBe(
      PAGE_TEXT.en.pageStopped(WITHDRAWN_TEXT.en.status),
    );
  });

  it("los textos en inglés no son los españoles, y ninguno está vacío", () => {
    for (const k of ["heading", "text", "read"] as const) {
      expect(PUBLISHED_VIEW_TEXT.en[k]).not.toBe(PUBLISHED_VIEW_TEXT.es[k]);
      expect(PUBLISHED_VIEW_TEXT.en[k].trim()).not.toBe("");
    }
    expect(WITHDRAWN_TEXT.en.status).not.toBe(WITHDRAWN_TEXT.es.status);
  });

  it("cualquier otro detalle, tal cual", () => {
    expect(detalleEnIdioma("otra cosa", "en")).toBe("otra cosa");
    expect(detalleEnIdioma("", "es")).toBe("");
  });
});
