// SPDX-License-Identifier: GPL-3.0-or-later
// La fila del estado de la revisión (src/editor/fila-revision.ts), con los ejemplos de MAE de
// kb/review.status (pruebas/datos/revisiones/status.json).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { filaRevision } from "../../src/editor/fila-revision.ts";
import {
  condicionDelDocumento,
  FormaInvalida,
  leerRespuesta,
} from "../../src/editor/revisiones.ts";

const datos = JSON.parse(
  readFileSync(new URL("../datos/revisiones/status.json", import.meta.url), "utf8"),
) as { examples: { name: string; response: unknown }[] };

describe("filaRevision", () => {
  it("cada ejemplo de MAE se lee y da su código, su condición y lo que espera", () => {
    expect(datos.examples.length).toBeGreaterThan(0);
    for (const ej of datos.examples) {
      const e = leerRespuesta("kb/review.status", ej.response);
      const f = filaRevision(e);
      expect(f.condicion, ej.name).not.toBe("");
      expect(f.codigo, ej.name).toBe(e.doc_code);
      if (e.in_review !== null) expect(f.espera, ej.name).toMatch(/^Una versión en revisión: /);
      else if (e.approved !== null) expect(f.espera, ej.name).toMatch(/^Aprobada la revisión /);
      else expect(f.espera, ej.name).toBeNull();
    }
  });
  it("en vigor con un borrador nuevo en revisión: «En vigor» no; su condición es la de la copia de trabajo", () => {
    const ej = datos.examples.find((x) => x.name === "in force, with a newer draft in review");
    if (ej === undefined) throw new Error("falta el ejemplo");
    const f = filaRevision(leerRespuesta("kb/review.status", ej.response));
    expect(f.codigo).toBe("PRO-1");
    expect(f.espera).toContain("aprobar");
  });
  it("sin draft (quien solo lee la versión publicada y actúa en una solicitud): se lee, y no se dice «borrador» por él; null no vale", () => {
    const ej = datos.examples.find((x) => x.name === "in force, with a newer draft in review");
    if (ej === undefined) throw new Error("falta el ejemplo");
    const sin = structuredClone(ej.response) as { result: Record<string, unknown> };
    delete sin.result["draft"];
    const e = leerRespuesta("kb/review.status", sin);
    expect(e.draft).toBeUndefined();
    expect(condicionDelDocumento(e)).not.toBe("borrador");
    const nulo = structuredClone(ej.response) as { result: Record<string, unknown> };
    nulo.result["draft"] = null;
    expect(() => leerRespuesta("kb/review.status", nulo)).toThrow(FormaInvalida);
  });
});
