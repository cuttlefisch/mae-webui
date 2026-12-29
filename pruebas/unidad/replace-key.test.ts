// SPDX-License-Identifier: GPL-3.0-or-later
// Cuándo se ofrece «Sustituir mi clave» (src/editor/replace-key.ts): solo con otra clave en la cuenta
// y sabiendo cuál (el demonio la dice: GET /identity/binding); y qué negativas llevan a confirmar.
import { describe, expect, it } from "vitest";
import {
  isAccountConflict,
  type ReplaceState,
  shouldAskCurrent,
  shouldOfferReplace,
  stepUpKind,
} from "../../src/editor/replace-key.ts";
import { ErrorDelDemonio } from "../../src/editor/sesion.ts";

const H = "SHA256:" + "A".repeat(42) + "E";
const base: ReplaceState = {
  phase: "en-otro",
  conflict: false,
  current: undefined,
  asked: false,
  able: true,
};

describe("shouldAskCurrent", () => {
  it("con otra clave en la cuenta (fase en-otro, o binding_conflict al vincular): se pregunta, una vez", () => {
    expect(shouldAskCurrent(base)).toBe(true);
    expect(shouldAskCurrent({ ...base, phase: "sin-clave", conflict: true })).toBe(true);
    expect(shouldAskCurrent({ ...base, asked: true })).toBe(false);
  });

  it("sin otra clave (sin clave, lista, cargando, esperando) o sin poder sustituir: no", () => {
    for (const phase of ["sin-clave", "lista", "cargando", "esperando"])
      expect(shouldAskCurrent({ ...base, phase })).toBe(false);
    expect(shouldAskCurrent({ ...base, able: false })).toBe(false);
  });
});

describe("shouldOfferReplace", () => {
  it("con otra clave y sabiendo cuál: sí", () => {
    expect(shouldOfferReplace({ ...base, current: H })).toBe(true);
    expect(shouldOfferReplace({ ...base, phase: "sin-clave", conflict: true, current: H })).toBe(
      true,
    );
  });

  it("sin saber cuál (un demonio sin GET /identity/binding): no, la página sigue como antes", () => {
    expect(shouldOfferReplace(base)).toBe(false);
  });

  it("sin otra clave, o sin poder: no", () => {
    for (const phase of ["sin-clave", "lista", "cargando", "esperando"])
      expect(shouldOfferReplace({ ...base, phase, current: H })).toBe(false);
    expect(shouldOfferReplace({ ...base, current: H, able: false })).toBe(false);
  });
});

describe("las negativas", () => {
  it("stepUpKind: reauthentication_required y mfa_required, de MAE; nada más", () => {
    expect(
      stepUpKind(new ErrorDelDemonio("/identity/unbind", 403, "reauthentication_required")),
    ).toBe("reauthentication_required");
    expect(stepUpKind(new ErrorDelDemonio("/identity/bind", 403, "mfa_required"))).toBe(
      "mfa_required",
    );
    for (const e of [
      new ErrorDelDemonio("/identity/bind", 403, "agent_forbidden"),
      new ErrorDelDemonio("/identity/bind", 409, "binding_conflict", "subject"),
      new ErrorDelDemonio("/identity/bind", 403),
      new Error("reauthentication_required"),
      "mfa_required",
    ]) {
      expect(stepUpKind(e)).toBeUndefined();
    }
  });

  it("isAccountConflict: binding_conflict de la cuenta (subject), no de la clave (fingerprint)", () => {
    expect(
      isAccountConflict(new ErrorDelDemonio("/bind", 409, "binding_conflict", "subject")),
    ).toBe(true);
    expect(
      isAccountConflict(new ErrorDelDemonio("/bind", 409, "binding_conflict", "fingerprint")),
    ).toBe(false);
    expect(isAccountConflict(new ErrorDelDemonio("/bind", 409, "binding_conflict"))).toBe(false);
  });
});

describe("confirmar desde la página de la clave", () => {
  it("la vuelta a /_/editor/<kb>/clave la admite el servidor que sirve el editor", async () => {
    const { volverA } = await import("../../src/servicio/bff/volver.ts");
    const { rutaDelEditor } = await import("../../src/servicio/bff/estaticos.ts");
    const { stepUpHref } = await import("../../src/editor/step-up.ts");
    const u = new URL(stepUpHref("mfa_required", "/_/editor/calidad/clave") ?? "", "https://x");
    expect(volverA(u.searchParams.get("a") ?? "", { editor: rutaDelEditor })).toBe(
      "/_/editor/calidad/clave",
    );
  });
});
