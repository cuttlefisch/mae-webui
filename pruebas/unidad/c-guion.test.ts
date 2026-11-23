// SPDX-License-Identifier: GPL-3.0-or-later
// El guion de tramas de C (pruebas/datos/c-script-v3.json), el de ADR-099 de MAE: que
// sigue diciendo lo mismo. El cliente que lo use se prueba contra él; MAE lo copia a
// sus pruebas, byte a byte (por eso va en inglés y sin nombres: el repositorio de MAE es público).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface Paso {
  client?: Record<string, unknown>;
  daemon?: {
    status?: number;
    json?: Record<string, unknown>;
    frame?: { method?: string; id?: string; params?: Record<string, unknown> };
    close?: { code: number; reason?: string };
  };
}
const g = JSON.parse(
  readFileSync(new URL("../datos/c-script-v3.json", import.meta.url), "utf-8"),
) as { format: string; scenarios: { name: string; steps: Paso[] }[] };
const pasos = g.scenarios.flatMap((e) => e.steps);
const demonio = pasos.flatMap((p) => (p.daemon ? [p.daemon] : []));

describe("el guion de tramas de C", () => {
  it("es c-script-v3, sin supuestos por confirmar", () => {
    expect(g.format).toBe("c-script-v3");
    expect(JSON.stringify(g)).not.toMatch(/"(supuesto|assumed)"/);
  });

  it("cada negativa HTTP lleva error, error_description y kind (el cliente decide por kind)", () => {
    const negativas = demonio.filter((d) => d.status !== undefined && d.status >= 400);
    expect(negativas.map((d) => d.json?.["kind"]).sort()).toEqual([
      "credential_in_url",
      "issuer_not_supported",
      "origin_not_allowed",
      "protocol_unsupported",
      "ticket_invalid",
    ]);
    for (const d of negativas) {
      expect(typeof d.json?.["error"]).toBe("string");
      expect(d.json).toHaveProperty("error_description");
    }
  });

  it("los cierres: 4401 sin renovar, 4403 con otra identidad, 1009 con una trama de más", () => {
    const cierres = demonio.flatMap((d) => (d.close ? [d.close] : []));
    expect(cierres).toEqual(
      expect.arrayContaining([
        { code: 4401, reason: "token_expired" },
        { code: 4403, reason: "principal_changed" },
        { code: 1009 },
      ]),
    );
  });

  it("hello y renew_needed son notificaciones; doc_closed lleva siempre doc y kb_id", () => {
    const tramas = demonio.flatMap((d) => (d.frame ? [d.frame] : []));
    for (const m of ["session/hello", "session/renew_needed", "session/doc_closed"]) {
      const t = tramas.filter((x) => x.method === m);
      expect(t.length, m).toBeGreaterThan(0);
      for (const x of t) expect(x.id, m).toBeUndefined();
    }
    for (const t of tramas.filter((x) => x.method === "session/doc_closed")) {
      expect(typeof t.params?.["doc"]).toBe("string");
      expect(typeof t.params?.["kb_id"]).toBe("string");
      expect(["not_member", "slow_consumer"]).toContain(t.params?.["reason"]);
    }
  });
});

describe("la edición pública del guion (v3)", () => {
  it("en inglés y neutra: sin el nombre del proyecto, de una máquina ni de una empresa", () => {
    const texto = readFileSync(new URL("../datos/c-script-v3.json", import.meta.url), "utf-8");
    expect(texto).not.toMatch(/mae-web|gitlab|\.local\b/i);
    // Ni una letra del español: lo que nombra el despliegue.
    expect(texto).not.toMatch(/[áéíóúñÁÉÍÓÚÑ¿¡]/);
    expect(texto).toMatch(/^[\x20-\x7e\n]*$/);
  });
});
