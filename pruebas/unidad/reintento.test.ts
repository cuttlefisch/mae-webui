// SPDX-License-Identifier: GPL-3.0-or-later
// Qué negativas de MAE se reintentan y cada cuánto (src/editor/reintento.ts), y lo que dice la
// cabecera mientras. El proveedor entero: editor.test.ts.
import { describe, expect, it } from "vitest";
import { statusChip, textoDeConexion } from "../../src/editor/estado-conexion.ts";
import { MENSAJE_REINTENTANDO, MENSAJE_SIN_REINTENTAR } from "../../src/editor/mensajes.ts";
import {
  esPasajero,
  esperaDeReintento,
  MAX_REINTENTOS_GUARDADO,
} from "../../src/editor/reintento.ts";

describe("los tipos de MAE al escribir un nodo", () => {
  it.each([
    "internal",
    "collection_unavailable",
    "activity_record_unavailable",
    "tenant_quota_exceeded",
  ])("%s es pasajero", (tipo) => {
    expect(esPasajero(tipo)).toBe(true);
  });

  it.each([
    "not_member",
    "role_forbidden",
    "transport_forbidden",
    "replication_restricted",
    "published_view_only",
    "kb_not_found",
    "kb_withdrawn",
    "kb_read_only",
    "signature_invalid",
    "signature_required",
    "not_author",
    "epoch_fenced",
    "invalid_params",
    "invalid_field",
    "update_too_large",
    "request_too_large",
    "quota_exceeded",
    "doc_not_found",
    "doc_unavailable",
    "doc_kb_mismatch",
    "in_bin",
    "purged",
    "too_many_open_docs",
    "un_tipo_nuevo",
    undefined,
  ])("%s no lo es", (tipo) => {
    expect(esPasajero(tipo)).toBe(false);
  });
});

describe("la espera entre reintentos", () => {
  it("se dobla desde 2 s hasta 60 s, y se acaba en unos 6 min", () => {
    const esperas = Array.from({ length: MAX_REINTENTOS_GUARDADO }, (_, i) =>
      esperaDeReintento(i + 1, () => 1),
    );
    expect(esperas).toEqual([2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000, 60000, 60000]);
  });

  it("al azar, hasta un 20 % menos", () => {
    expect(esperaDeReintento(1, () => 0)).toBe(1600);
    expect(esperaDeReintento(20, () => 0)).toBe(48000);
  });
});

describe("la cabecera mientras", () => {
  it("lo dice en el idioma de la interfaz", () => {
    expect(
      textoDeConexion("sincronizando", MENSAJE_REINTENTANDO, true, "en", "reintentando"),
    ).toContain("retrying");
    expect(
      textoDeConexion("sincronizando", MENSAJE_SIN_REINTENTAR, true, "en", "sin-guardar"),
    ).toContain("save a copy");
    expect(
      statusChip("sincronizando", MENSAJE_REINTENTANDO, true, "es", "reintentando").label,
    ).toBe("Reintentando…");
    expect(
      statusChip("sincronizando", MENSAJE_SIN_REINTENTAR, true, "en", "sin-guardar").tone,
    ).toBe("danger");
  });
});
