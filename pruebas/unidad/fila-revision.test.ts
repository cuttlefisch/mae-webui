// SPDX-License-Identifier: GPL-3.0-or-later
// La fila del estado de la revisión (src/editor/fila-revision.ts), con los ejemplos de MAE de
// kb/review.status (pruebas/datos/revisiones/status.json).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  canRequestReview,
  filaRevision,
  requestRefusal,
  waitText,
} from "../../src/editor/fila-revision.ts";
import { REVISION_TEXT } from "../../src/editor/textos-revision.ts";
import {
  CAMPO_REVISAR,
  condicionDelDocumento,
  FormaInvalida,
  leerRespuesta,
  textoDeEjecutor,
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

describe("pedir la revisión desde la página", () => {
  const ejemplo = (nombre: string) => {
    const ej = datos.examples.find((x) => x.name === nombre);
    if (ej === undefined) throw new Error(`falta el ejemplo «${nombre}»`);
    return ej.response as { result: Record<string, unknown> };
  };
  const leer = (r: unknown) => leerRespuesta("kb/review.status", r);
  const conRevision = ejemplo("in force, with a newer draft in review");

  it("solo un borrador que se sabe, sin nada en revisión ni aprobado esperando", () => {
    // El de MAE, pero sin la versión en revisión y con la copia de trabajo cambiada: se puede pedir.
    const borrador = structuredClone(conRevision);
    borrador.result["in_review"] = null;
    borrador.result["draft"] = true;
    expect(canRequestReview(leer(borrador))).toBe(true);
    // Con una versión en revisión, no; aprobada esperando su PDF, tampoco.
    expect(canRequestReview(leer(conRevision))).toBe(false);
    expect(
      canRequestReview(
        leer(
          ejemplo(
            "approved under signed_pdf, waiting for its signed PDF before entry into force (O19)",
          ),
        ),
      ),
    ).toBe(false);
    // Sin cambios desde su revisión (draft false), no; sin draft (quien solo lee la versión
    // publicada), no.
    const igual = structuredClone(borrador);
    igual.result["draft"] = false;
    expect(canRequestReview(leer(igual))).toBe(false);
    const sinDraft = structuredClone(borrador);
    delete sinDraft.result["draft"];
    expect(canRequestReview(leer(sinDraft))).toBe(false);
  });

  it("la fila, en el idioma de la interfaz", () => {
    const f = filaRevision(leer(conRevision), REVISION_TEXT.en);
    expect(f.linea).toBe(`Review: PRO-1 · ${f.condicion}`);
    expect(f.espera).toMatch(/^A version in review: approve: /);
  });

  it("las negativas de MAE: las que se conocen, con su texto; otra, el genérico y su kind", () => {
    const t = REVISION_TEXT.en;
    expect(requestRefusal("stale_version", t)).toEqual({
      texto: t.request.refusals["stale_version"],
      codigo: "",
    });
    expect(requestRefusal("quota_exceeded", t)).toEqual({
      texto: t.request.refusedAs,
      codigo: "quota_exceeded",
    });
  });

  it("el catálogo: las mismas claves en los dos idiomas, y ningún texto vacío", () => {
    const claves = (o: object, pre = ""): string[] =>
      Object.entries(o).flatMap(([k, v]) =>
        v && typeof v === "object" ? claves(v as object, `${pre}${k}.`) : [`${pre}${k}`],
      );
    expect(claves(REVISION_TEXT.en).sort()).toEqual(claves(REVISION_TEXT.es).sort());
    // Ninguna cadena vacía, en ninguna parte del catálogo (la página de las revisiones incluida).
    const cadenas = (o: object, pre = ""): [string, string][] =>
      Object.entries(o).flatMap(([k, v]): [string, string][] =>
        typeof v === "string"
          ? [[`${pre}${k}`, v]]
          : v && typeof v === "object"
            ? cadenas(v as object, `${pre}${k}.`)
            : [],
      );
    for (const lang of ["en", "es"] as const) {
      const todas = cadenas(REVISION_TEXT[lang]);
      expect(todas.length).toBeGreaterThan(150);
      for (const [k, v] of todas) expect(v.trim(), `${lang} ${k}`).not.toBe("");
    }
  });
});

describe("revisar: ha cambiado una nota de la que depende", () => {
  const ej = datos.examples.find((x) => x.name === "in force, with a newer draft in review");
  const con = (valor: unknown) => {
    const r = structuredClone(ej?.response) as { result: Record<string, unknown> };
    r.result[CAMPO_REVISAR] = valor;
    return leerRespuesta("kb/review.status", r);
  };

  it("los ejemplos de MAE, sin el campo: nada leído y la fila sin la línea", () => {
    for (const x of datos.examples) {
      const e = leerRespuesta("kb/review.status", x.response);
      expect(e[CAMPO_REVISAR], x.name).toBeUndefined();
      expect(filaRevision(e).revisar, x.name).toBeNull();
    }
  });

  it("con 0 no hay línea", () => {
    expect(con(0)[CAMPO_REVISAR]).toBe(0);
    expect(filaRevision(con(0)).revisar).toBeNull();
  });

  it("con 3, la línea en los dos idiomas; lo demás de la fila, igual", () => {
    const e = con(3);
    expect(filaRevision(e, REVISION_TEXT.es).revisar).toBe(
      "Revisar: ha cambiado una nota de la que depende (3)",
    );
    expect(filaRevision(e, REVISION_TEXT.en).revisar).toBe(
      "Check: a note it depends on has changed (3)",
    );
    expect({ ...filaRevision(e), revisar: null }).toEqual(filaRevision(con(0)));
  });

  it("presente y mal formado (texto, negativo, decimal, null): FormaInvalida", () => {
    for (const valor of ["3", -1, 1.5, null, Number.MAX_SAFE_INTEGER + 1])
      expect(() => con(valor), String(valor)).toThrow(FormaInvalida);
  });
});

// MAE no guarda la clave de un miembro como su etiqueta: la deja
// vacía. Una etiqueta vacía no es un nombre: se dice el grupo o el miembro.
describe("quién tiene que actuar, con la etiqueta vacía", () => {
  it("textoDeEjecutor: el primero que no está vacío de etiqueta, grupo y miembro", () => {
    expect(textoDeEjecutor({ label: "Calidad", group: "g", member: "m" })).toBe("Calidad");
    expect(textoDeEjecutor({ label: "", group: "aprobadores" })).toBe("aprobadores");
    expect(textoDeEjecutor({ label: "", member: "ab12cd" })).toBe("ab12cd");
    expect(textoDeEjecutor({ label: "", group: "", member: "ab12cd" })).toBe("ab12cd");
    expect(textoDeEjecutor({ label: "" })).toBe("");
    expect(textoDeEjecutor({})).toBe("");
  });
  it("lo que espera la revisión nombra al miembro, no un hueco", () => {
    const t = REVISION_TEXT.en;
    const texto = waitText(
      {
        capacity: "approve",
        performer: { label: "", member: "ab12cd" },
        performers: [
          { label: "", member: "ab12cd" },
          { label: "", group: "aprobadores" },
        ],
      },
      t,
    );
    expect(texto).toBe(`${t.capacities["approve"] ?? "approve"}: ab12cd${t.or}aprobadores`);
  });
});
