// SPDX-License-Identifier: GPL-3.0-or-later
// El enlace de confirmar que se es quien está dentro (src/editor/step-up.ts): solo ante las negativas
// que se arreglan confirmando, y de vuelta a la misma página, que el servidor comprueba
// (src/servicio/bff/volver.ts). Lo de confirmar en el servidor: oidc.test.ts y bff-sesion.test.ts.
import { describe, expect, it } from "vitest";
import { STEP_UP_KINDS, stepUpHref } from "../../src/editor/step-up.ts";
import { REVISION_TEXT } from "../../src/editor/textos-revision.ts";

describe("stepUpHref", () => {
  it("reauthentication_required y mfa_required: a /_/entrar?confirmar=1, de vuelta a la página", () => {
    for (const kind of ["reauthentication_required", "mfa_required"]) {
      const u = new URL(stepUpHref(kind, "/kb/calidad/n/abc") ?? "", "https://x");
      expect(u.pathname).toBe("/_/entrar");
      expect(u.searchParams.get("confirmar")).toBe("1");
      expect(u.searchParams.get("a")).toBe("/kb/calidad/n/abc");
      expect([...u.searchParams.keys()].sort()).toEqual(["a", "confirmar"]);
    }
  });

  it("ninguna otra negativa: ni agent_forbidden (confirmar no la arregla) ni second_factor_unconfigured", () => {
    for (const kind of [
      "agent_forbidden",
      "second_factor_unconfigured",
      "not_approver",
      "author_cannot_approve",
      "network",
      "",
    ]) {
      expect(stepUpHref(kind, "/")).toBeNull();
    }
    expect([...STEP_UP_KINDS].sort()).toEqual(["mfa_required", "reauthentication_required"]);
  });

  it("una ruta con lo que rompería la consulta va codificada: no añade parámetros", () => {
    const u = new URL(stepUpHref("mfa_required", "/a?b=1&confirmar=0#x") ?? "", "https://x");
    expect(u.searchParams.getAll("confirmar")).toEqual(["1"]);
    expect(u.searchParams.get("a")).toBe("/a?b=1&confirmar=0#x");
  });

  it("el texto del enlace, en los dos idiomas", () => {
    expect(REVISION_TEXT.es.page.confirmIdentity).toBe("Confirmar que eres tú");
    expect(REVISION_TEXT.en.page.confirmIdentity).toBe("Confirm it's you");
  });
});

describe("la vuelta, como la comprueba el servidor", () => {
  it("una ruta del lector vale de vuelta", async () => {
    const { volverA } = await import("../../src/servicio/bff/volver.ts");
    const u = new URL(stepUpHref("reauthentication_required", "/kb/calidad/") ?? "", "https://x");
    expect(volverA(u.searchParams.get("a") ?? "")).toBe("/kb/calidad/");
  });
});
