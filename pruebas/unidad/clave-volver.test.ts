// SPDX-License-Identifier: GPL-3.0-or-later
// Ir y volver de la página de la clave (src/editor/clave-volver.ts; ADR-0017, enmienda del
// 2026-12-04): «volver» viene de la dirección (cualquiera puede escribirla), así que solo lleva a una
// vista de esta misma KB; lo demás, a su índice. Nunca a otro sitio, ni a otra KB, ni a la propia
// página de la clave.
import { describe, expect, it } from "vitest";
import {
  accesoDe,
  CLAVE_NUEVA,
  destinoAlVolver,
  enlaceClaveDesde,
} from "../../src/editor/clave-volver.ts";
import { leerParametros } from "../../src/editor/parametros.ts";

const P = leerParametros("kb-uno", "");
const PE = leerParametros("kb-uno", "?editor=editor-b");
const INDICE = "/_/editor/kb-uno/";

describe("destinoAlVolver: solo a una vista de la misma KB", () => {
  it("una vista de la KB, con clave-nueva=1", () => {
    expect(destinoAlVolver(P, "/_/editor/kb-uno/nodo/n1")).toBe(
      `/_/editor/kb-uno/nodo/n1?${CLAVE_NUEVA}=1`,
    );
    expect(destinoAlVolver(P, INDICE)).toBe(`${INDICE}?${CLAVE_NUEVA}=1`);
  });

  it("conserva el editor de la consulta (las identidades de prueba)", () => {
    expect(destinoAlVolver(PE, "/_/editor/kb-uno/plantas")).toBe(
      `/_/editor/kb-uno/plantas?editor=editor-b&${CLAVE_NUEVA}=1`,
    );
  });

  it.each([
    ["sin volver", null],
    ["otra KB", "/_/editor/kb-dos/nodo/n1"],
    ["la página de la clave", "/_/editor/kb-uno/clave"],
    ["otro sitio", "https://otro.example/_/editor/kb-uno/"],
    ["otro sitio, sin esquema", "//otro.example/_/editor/kb-uno/"],
    ["fuera del editor", "/kb/kb-uno/n1"],
    ["un javascript:", "javascript:alert(1)"],
    ["una ruta con ..", "/_/editor/kb-uno/../../salir"],
    ["vacío", ""],
  ])("%s: al índice de la KB", (_, volver) => {
    expect(destinoAlVolver(P, volver)).toBe(`${INDICE}?${CLAVE_NUEVA}=1`);
  });

  it("siempre una ruta del editor en este origen", () => {
    for (const v of ["/\\otro.example", "/_/editor/kb-uno/nodo/%2F%2Fotro", "\t//otro.example"]) {
      const d = destinoAlVolver(P, v);
      expect(d.startsWith("/_/editor/kb-uno/")).toBe(true);
      expect(new URL(d, "https://editor.example").origin).toBe("https://editor.example");
    }
  });
});

describe("enlaceClaveDesde", () => {
  it("lleva la vista de la que se viene", () => {
    expect(enlaceClaveDesde(P, { vista: "nodo", kb: "kb-uno", nodo: "n1" })).toBe(
      `/_/editor/kb-uno/clave?volver=${encodeURIComponent("/_/editor/kb-uno/nodo/n1")}`,
    );
    expect(enlaceClaveDesde(PE, { vista: "indice", kb: "kb-uno" })).toBe(
      `/_/editor/kb-uno/clave?editor=editor-b&volver=${encodeURIComponent(INDICE)}`,
    );
  });

  it("desde la propia página de la clave, o de otra KB, sin volver", () => {
    expect(enlaceClaveDesde(P, { vista: "clave", kb: "kb-uno" })).toBe("/_/editor/kb-uno/clave");
    expect(enlaceClaveDesde(P, { vista: "indice", kb: "kb-dos" })).toBe("/_/editor/kb-uno/clave");
  });
});

describe("accesoDe", () => {
  it("en línea o sincronizando: dentro", () => {
    expect(accesoDe("en-linea", undefined)).toBe("dentro");
    expect(accesoDe("sincronizando", undefined)).toBe("dentro");
  });

  it("parada por la cuenta sin clave vinculada (motivo, no el texto): sin-vincular", () => {
    expect(accesoDe("bloqueado", "sin-vincular")).toBe("sin-vincular");
  });

  it("parada porque la clave de la sesión se revocó (/ws 4410): sustituida (#73)", () => {
    expect(accesoDe("bloqueado", "clave-sustituida")).toBe("sustituida");
  });

  it("lo demás (otro motivo, conectando, cerrado): nada", () => {
    expect(accesoDe("bloqueado", "retirada")).toBeUndefined();
    expect(accesoDe("bloqueado", undefined)).toBeUndefined();
    expect(accesoDe("conectando", "sin-vincular")).toBeUndefined();
    expect(accesoDe("cerrado", "sin-vincular")).toBeUndefined();
  });
});
