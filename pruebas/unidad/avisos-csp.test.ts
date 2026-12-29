// SPDX-License-Identifier: GPL-3.0-or-later
// Qué línea de la consola es un aviso de la CSP (pruebas/comun/avisos-csp.ts).
import { describe, expect, it } from "vitest";
import { esAvisoDeCsp } from "../comun/avisos-csp.ts";

describe("un aviso de la CSP en la consola", () => {
  it("los de cada navegador, y los de Trusted Types", () => {
    for (const t of [
      "Refused to load the script 'https://x.example/a.js' because it violates the following Content Security Policy directive: \"script-src 'self'\".",
      "Content-Security-Policy: The page's settings blocked the loading of a resource (connect-src) at https://x.example/ because it violates the following directive: \"connect-src 'self'\"",
      "Content Security Policy: Ignoring unknown option foo",
      "Refused to create a TrustedTypePolicy named 'x' because it violates the following Content Security Policy directive",
      "This document requires 'TrustedHTML' assignment.",
      "This document requires 'TrustedScriptURL' assignment.",
    ])
      expect(esAvisoDeCsp(t), t).toBe(true);
  });
  it("«csp» dentro de un texto al azar no lo es (el state de OAuth en un registro del proveedor)", () => {
    expect(
      esAvisoDeCsp(
        "[DEBUG]  (api): GET /api/v3/flows/executor/mae-web-entrar/?query=response_type%3Dcode%26state%3D7v57bwcHXPt293B-XRXSqwkOs2bFMKQncsp1d0LrH_o",
      ),
    ).toBe(false);
    expect(esAvisoDeCsp("nonce=xCSPq y CSP sola")).toBe(false);
  });
  it("el del favicon que Firefox pide solo no cuenta", () => {
    expect(
      esAvisoDeCsp(
        "Content-Security-Policy: The page's settings blocked the loading of a resource (img-src) at https://127.0.0.1/favicon.ico",
      ),
    ).toBe(false);
  });
});
