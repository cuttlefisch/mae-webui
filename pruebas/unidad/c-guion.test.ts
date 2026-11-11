// SPDX-License-Identifier: GPL-3.0-or-later
// El guion de tramas de C (pruebas/datos/c-guion-v1.json), el de ADR-099 de MAE: que
// sigue diciendo lo mismo. El cliente que lo use se prueba contra él; MAE lo copia a
// sus pruebas.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface Paso {
  cliente?: Record<string, unknown>;
  demonio?: {
    estado?: number;
    json?: Record<string, unknown>;
    trama?: { method?: string; id?: string; params?: Record<string, unknown> };
    cierre?: { codigo: number; motivo?: string };
  };
}
const g = JSON.parse(
  readFileSync(new URL("../datos/c-guion-v1.json", import.meta.url), "utf-8"),
) as { formato: string; escenarios: { nombre: string; pasos: Paso[] }[] };
const pasos = g.escenarios.flatMap((e) => e.pasos);
const demonio = pasos.flatMap((p) => (p.demonio ? [p.demonio] : []));

describe("el guion de tramas de C", () => {
  it("es c-guion-v1, sin supuestos por confirmar", () => {
    expect(g.formato).toBe("c-guion-v1");
    expect(JSON.stringify(g)).not.toContain('"supuesto"');
  });

  it("cada negativa HTTP lleva error, error_description y kind (el cliente decide por kind)", () => {
    const negativas = demonio.filter((d) => d.estado !== undefined && d.estado >= 400);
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
    const cierres = demonio.flatMap((d) => (d.cierre ? [d.cierre] : []));
    expect(cierres).toEqual(
      expect.arrayContaining([
        { codigo: 4401, motivo: "token_expired" },
        { codigo: 4403, motivo: "principal_changed" },
        { codigo: 1009 },
      ]),
    );
  });

  it("hello y renew_needed son notificaciones; doc_closed lleva siempre doc y kb_id", () => {
    const tramas = demonio.flatMap((d) => (d.trama ? [d.trama] : []));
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
