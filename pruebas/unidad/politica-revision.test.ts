// SPDX-License-Identifier: GPL-3.0-or-later
// La política de revisión de una KB para su propietario (src/editor/politica-revision.ts): qué se
// manda al cambiarla (solo lo que cambió, cada lista entera, con su motivo obligatorio y su tope), lo
// que nunca se manda (el segundo factor, la conservación), cuándo la sección no se muestra, y la
// declaración de permisos (sus filas y su CSV, en español), a partir del ejemplo de MAE
// (pruebas/datos/revisiones/set_policy.json).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MAX_MOTIVO_BYTES, nombreCsv, SIN_VALOR } from "../../src/editor/almacen.ts";
import {
  changeText,
  declarationCsv,
  declarationRows,
  draftOf,
  EDITABLE_FIELDS,
  hidesPolicy,
  mayChangePolicy,
  parsePrefixes,
  performerOf,
  policyRequest,
  proposedPolicy,
  type PerformerRow,
  type PolicyDraft,
} from "../../src/editor/politica-revision.ts";
import {
  ErrorRevision,
  FormaInvalida,
  leerRespuesta,
  type Politica,
} from "../../src/editor/revisiones.ts";
import { REVISION_TEXT } from "../../src/editor/textos-revision.ts";
import { ejemplosRpc } from "../comun/datos-revisiones.ts";

type Obj = Record<string, unknown>;

const KB = "0b8c5d0e-3f4a-4c61-9d2e-5a7b8c9d0e1f";
const ES = REVISION_TEXT.es;
const EN = REVISION_TEXT.en;

const EJEMPLOS = ejemplosRpc().filter((e) => e.method === "kb/review.set_policy");
const RESPUESTA = EJEMPLOS.find((e) => "result" in e.response)?.response as Obj;
/** La política del ejemplo de MAE: revisores y aprobadores por grupo, «revisado» requerido. */
const POLITICA: Politica = leerRespuesta("kb/review.set_policy", RESPUESTA).policy;

const conPolitica = (p: Partial<Politica>): Politica => ({ ...POLITICA, ...p });
const conBorrador = (p: Politica, d: Partial<PolicyDraft>): PolicyDraft => ({
  ...draftOf(p),
  ...d,
});
const MOTIVO = "Cambio de responsables.";

describe("leer la política", () => {
  it("con solo kb_id, el demonio contesta la política y event_id null: se lee", () => {
    const result = RESPUESTA["result"] as Obj;
    const r = leerRespuesta("kb/review.set_policy", {
      ...RESPUESTA,
      result: { ...result, event_id: null },
    });
    expect(r.event_id).toBeNull();
    expect(r.policy).toEqual(POLITICA);
  });

  it("sin event_id, o con uno vacío, la respuesta no tiene su forma", () => {
    const result = RESPUESTA["result"] as Obj;
    const sin = Object.fromEntries(Object.entries(result).filter(([k]) => k !== "event_id"));
    expect(() => leerRespuesta("kb/review.set_policy", { ...RESPUESTA, result: sin })).toThrow(
      FormaInvalida,
    );
    expect(() =>
      leerRespuesta("kb/review.set_policy", { ...RESPUESTA, result: { ...result, event_id: "" } }),
    ).toThrow(FormaInvalida);
  });

  it("quien no es el propietario (o no es miembro) no ve la sección; otra negativa sí se muestra", () => {
    const noPropietario = EJEMPLOS.find((e) => e.nombre === "not the owner");
    let negativa: unknown;
    try {
      leerRespuesta("kb/review.set_policy", noPropietario?.response);
    } catch (e) {
      negativa = e;
    }
    expect(negativa).toBeInstanceOf(ErrorRevision);
    expect(hidesPolicy(negativa)).toBe(true);
    expect(hidesPolicy(new ErrorRevision("x", "not_member"))).toBe(true);
    for (const k of ["mfa_required", "invalid_params", "http_403", "http_502", "desconocido"])
      expect(hidesPolicy(new ErrorRevision("x", k)), k).toBe(false);
    expect(hidesPolicy(new Error("role_forbidden"))).toBe(false);
    expect(hidesPolicy(new FormaInvalida("x"))).toBe(false);
  });
});

describe("el cambio: solo lo que cambió, con su motivo", () => {
  it("el borrador sin tocar no manda nada, aunque haya motivo", () => {
    expect(policyRequest(KB, POLITICA, draftOf(POLITICA), MOTIVO)).toEqual({
      ok: false,
      problem: "no_change",
    });
  });

  it("un interruptor: kb_id, el motivo y ese campo, nada más", () => {
    const r = policyRequest(KB, POLITICA, conBorrador(POLITICA, { review_enabled: false }), MOTIVO);
    expect(r).toEqual({
      ok: true,
      params: { kb_id: KB, reason: MOTIVO, review_enabled: false },
      changes: [{ field: "review_enabled", before: true, after: false }],
    });
  });

  it("cambiar el valor de un aprobador (tantos como antes) manda la lista entera nueva, y no la de revisores", () => {
    const d = draftOf(POLITICA);
    d.approvers = [{ kind: "group", value: "otros-aprobadores" }];
    const r = policyRequest(KB, POLITICA, d, MOTIVO);
    expect(r).toEqual({
      ok: true,
      params: { kb_id: KB, reason: MOTIVO, approvers: [{ group: "otros-aprobadores" }] },
      changes: [
        {
          field: "approvers",
          before: [{ group: "quality-approvers" }],
          after: [{ group: "otros-aprobadores" }],
        },
      ],
    });
  });

  it("cambiar el tipo de un aprobador (grupo a miembro, el mismo texto) también es un cambio", () => {
    const d = draftOf(POLITICA);
    d.approvers = [{ kind: "member", value: "quality-approvers" }];
    const r = policyRequest(KB, POLITICA, d, MOTIVO);
    expect(r.ok && r.params.approvers).toEqual([{ member: "quality-approvers" }]);
  });

  it("añadir y quitar filas: la lista entera, en su orden; sin ninguna, la lista vacía", () => {
    const actual = conPolitica({
      approvers: [{ group: "a" }, { member: "SHA256:b" }, { group: "c" }],
    });
    const d = draftOf(actual);
    d.approvers = [d.approvers[0], d.approvers[2], { kind: "member", value: " SHA256:d " }].filter(
      (x): x is PerformerRow => x !== undefined,
    );
    const r = policyRequest(KB, actual, d, MOTIVO);
    expect(r.ok && r.params.approvers).toEqual([
      { group: "a" },
      { group: "c" },
      { member: "SHA256:d" },
    ]);
    const vacia = policyRequest(KB, actual, { ...d, approvers: [] }, MOTIVO);
    expect(vacia.ok && vacia.params.approvers).toEqual([]);
    expect(vacia.ok && Object.keys(vacia.params).sort()).toEqual(["approvers", "kb_id", "reason"]);
  });

  it("los ejecutores: una fila vacía o repetida (tras quitar blancos) no se manda", () => {
    const d = draftOf(POLITICA);
    expect(
      policyRequest(KB, POLITICA, { ...d, reviewers: [{ kind: "group", value: "  " }] }, MOTIVO),
    ).toEqual({ ok: false, problem: "empty_performer" });
    expect(
      policyRequest(
        KB,
        POLITICA,
        {
          ...d,
          approvers: [
            { kind: "group", value: "x" },
            { kind: "group", value: " x" },
          ],
        },
        MOTIVO,
      ),
    ).toEqual({ ok: false, problem: "repeated_performer" });
    // El mismo texto como grupo y como miembro no es repetido: son dos ejecutores.
    const r = policyRequest(
      KB,
      POLITICA,
      {
        ...d,
        approvers: [
          { kind: "group", value: "x" },
          { kind: "member", value: "x" },
        ],
      },
      MOTIVO,
    );
    expect(r.ok).toBe(true);
  });

  it("una etiqueta que ya estaba se conserva: sin tocarla, no hay cambio", () => {
    const actual = conPolitica({ approvers: [{ label: "calidad" }] });
    expect(draftOf(actual).approvers).toEqual([{ kind: "label", value: "calidad" }]);
    expect(performerOf({ kind: "label", value: " calidad " })).toEqual({ label: "calidad" });
    expect(policyRequest(KB, actual, draftOf(actual), MOTIVO)).toEqual({
      ok: false,
      problem: "no_change",
    });
  });

  it("«revisado»: quitarlo deja «aprobado»; ponerlo, delante; el orden de antes no es un cambio", () => {
    const quitar = policyRequest(
      KB,
      POLITICA,
      conBorrador(POLITICA, { reviewed_required: false }),
      MOTIVO,
    );
    expect(quitar.ok && quitar.params.required_acts).toEqual(["approved"]);
    const sin = conPolitica({ required_acts: ["approved"] });
    const poner = policyRequest(KB, sin, conBorrador(sin, { reviewed_required: true }), MOTIVO);
    expect(poner.ok && poner.params.required_acts).toEqual(["reviewed", "approved"]);
    const alReves = conPolitica({ required_acts: ["approved", "reviewed"] });
    expect(policyRequest(KB, alReves, draftOf(alReves), MOTIVO)).toEqual({
      ok: false,
      problem: "no_change",
    });
  });

  it("los prefijos: separados por comas o blancos, tal cual; otro espaciado no es un cambio", () => {
    expect(parsePrefixes(" PRO, IT  REG;X ")).toEqual(["PRO", "IT", "REG", "X"]);
    expect(parsePrefixes("  ")).toEqual([]);
    expect(
      policyRequest(KB, POLITICA, conBorrador(POLITICA, { code_prefixes: "PRO IT,REG" }), MOTIVO),
    ).toEqual({ ok: false, problem: "no_change" });
    const r = policyRequest(KB, POLITICA, conBorrador(POLITICA, { code_prefixes: "pro" }), MOTIVO);
    expect(r.ok && r.params.code_prefixes).toEqual(["pro"]);
  });

  it("el motivo es obligatorio, sin los blancos de los extremos, y hasta 2048 bytes de UTF-8", () => {
    expect(MAX_MOTIVO_BYTES).toBe(2048);
    const d = conBorrador(POLITICA, { in_force_on_approval: true });
    for (const vacio of ["", "   ", "\n\t"])
      expect(policyRequest(KB, POLITICA, d, vacio)).toEqual({ ok: false, problem: "no_reason" });
    const r = policyRequest(KB, POLITICA, d, `  ${MOTIVO}\n`);
    expect(r.ok && r.params.reason).toBe(MOTIVO);
    // «ñ» son dos bytes: 1024 caben justos (con blancos alrededor, que no cuentan); 1025 no.
    const justo = "ñ".repeat(1024);
    const j = policyRequest(KB, POLITICA, d, ` ${justo} `);
    expect(j.ok && j.params.reason).toBe(justo);
    expect(policyRequest(KB, POLITICA, d, "ñ".repeat(1025))).toEqual({
      ok: false,
      problem: "reason_too_long",
    });
    expect(policyRequest(KB, POLITICA, d, "a".repeat(2049))).toEqual({
      ok: false,
      problem: "reason_too_long",
    });
  });

  it("el registro de aprobación cambia con su motivo", () => {
    const r = policyRequest(
      KB,
      POLITICA,
      conBorrador(POLITICA, { approval_record: "act" }),
      MOTIVO,
    );
    expect(r).toEqual({
      ok: true,
      params: { kb_id: KB, reason: MOTIVO, approval_record: "act" },
      changes: [{ field: "approval_record", before: "signed_pdf", after: "act" }],
    });
  });
});

// --- La propiedad: lo que se manda es exactamente lo que cambió --------------------------------

const ejecutor = fc.oneof(
  fc.record({ kind: fc.constant("group" as const), value: fc.constantFrom("a", "b", "c", " a") }),
  fc.record({ kind: fc.constant("member" as const), value: fc.constantFrom("SHA256:a", "a") }),
);
const politica: fc.Arbitrary<Politica> = fc
  .record({
    review_enabled: fc.boolean(),
    in_force_on_approval: fc.boolean(),
    required_acts: fc
      .constantFrom(["approved"], ["reviewed", "approved"], ["approved", "reviewed"])
      .map((a) => [...a]),
    reviewers: fc.uniqueArray(ejecutor, { maxLength: 3, selector: (e) => `${e.kind}:${e.value}` }),
    approvers: fc.uniqueArray(ejecutor, { maxLength: 3, selector: (e) => `${e.kind}:${e.value}` }),
    approval_requires_mfa: fc.boolean(),
    approval_requires_rendered_pdf: fc.boolean(),
    approval_record: fc.constantFrom("act" as const, "signed_pdf" as const),
    reauth_max_age_secs: fc.option(fc.integer({ min: 60, max: 3600 })),
    attachment_retention_days: fc.option(fc.integer({ min: 1, max: 9999 })),
    code_prefixes: fc.uniqueArray(fc.constantFrom("PRO", "IT", "REG"), { maxLength: 3 }),
  })
  .map((p) => ({
    ...p,
    reviewers: p.reviewers.map(performerOf),
    approvers: p.approvers.map(performerOf),
  }));
const borrador: fc.Arbitrary<PolicyDraft> = fc.record({
  review_enabled: fc.boolean(),
  reviewed_required: fc.boolean(),
  in_force_on_approval: fc.boolean(),
  approval_requires_rendered_pdf: fc.boolean(),
  approval_record: fc.constantFrom("act" as const, "signed_pdf" as const),
  code_prefixes: fc.constantFrom("", "PRO", "PRO, IT", "IT PRO", "REG"),
  reviewers: fc.array(ejecutor, { maxLength: 3 }),
  approvers: fc.array(ejecutor, { maxLength: 3 }),
});
/** El borrador de `p`, o uno cualquiera: así salen también los que no cambian nada o casi. */
const casos = politica.chain((p) =>
  fc.tuple(fc.constant(p), fc.oneof(fc.constant(draftOf(p)), borrador)),
);

describe("la propiedad del cambio", () => {
  it("se mandan kb_id, el motivo y cada campo que cambió (y solo esos), con su valor propuesto", () => {
    fc.assert(
      fc.property(casos, ([actual, d]) => {
        const propuesta = proposedPolicy(actual, d);
        const r = policyRequest(KB, actual, d, MOTIVO);
        if (!propuesta.ok) {
          expect(r).toEqual({ ok: false, problem: propuesta.problem });
          return;
        }
        if (!r.ok) {
          expect(r.problem).toBe("no_change");
          // Sin cambios: la propuesta es la de ahora en todo lo que se edita.
          for (const f of EDITABLE_FIELDS)
            if (f === "required_acts")
              expect([...propuesta.policy[f]].sort()).toEqual([...actual[f]].sort());
            else expect(propuesta.policy[f], f).toEqual(actual[f]);
          return;
        }
        const { kb_id, reason, ...campos } = r.params;
        expect(kb_id).toBe(KB);
        expect(reason).toBe(MOTIVO);
        // Nunca lo que no se edita aquí.
        for (const k of [
          "approval_requires_mfa",
          "attachment_retention_days",
          "reauth_max_age_secs",
        ])
          expect(campos).not.toHaveProperty(k);
        expect(Object.keys(campos).sort()).toEqual(r.changes.map((c) => c.field).sort());
        for (const f of EDITABLE_FIELDS) {
          if (f in campos) {
            expect(campos[f], f).toEqual(propuesta.policy[f]);
            expect(campos[f], f).not.toEqual(actual[f]);
          } else if (f === "required_acts") {
            expect([...propuesta.policy[f]].sort()).toEqual([...actual[f]].sort());
          } else {
            expect(propuesta.policy[f], f).toEqual(actual[f]);
          }
        }
        // Lo que no se edita queda como estaba en la propuesta.
        expect(propuesta.policy.approval_requires_mfa).toBe(actual.approval_requires_mfa);
        expect(propuesta.policy.reauth_max_age_secs).toBe(actual.reauth_max_age_secs);
        expect(propuesta.policy.attachment_retention_days).toBe(actual.attachment_retention_days);
      }),
    );
  });

  it("cada fila del borrador, sin vacías ni repetidas, llega a la lista propuesta, en su orden", () => {
    fc.assert(
      fc.property(casos, ([actual, d]) => {
        const p = proposedPolicy(actual, d);
        if (!p.ok) return;
        expect(p.policy.approvers).toEqual(d.approvers.map(performerOf));
        expect(p.policy.reviewers).toEqual(d.reviewers.map(performerOf));
      }),
    );
  });
});

// --- La declaración de permisos y la confirmación ------------------------------------------------

describe("la declaración de permisos", () => {
  it("sus filas: la KB, quién revisa, quién aprueba y cada opción (el segundo factor también)", () => {
    expect(declarationRows(KB, POLITICA, ES)).toEqual([
      ["Opción", "Base de conocimiento", KB],
      ["Revisa", "Grupo", "quality-reviewers"],
      ["Aprueba", "Grupo", "quality-approvers"],
      // draft_readers vacío (el ejemplo de MAE): la fila que lo dice.
      ["Lee borradores", SIN_VALOR, SIN_VALOR],
      ["Opción", "Revisión activada", "Sí"],
      ["Opción", "Actos requeridos", "revisado, aprobado"],
      ["Opción", "En vigor al aprobarse", "No"],
      ["Opción", "Registro de aprobación", "PDF firmado"],
      ["Opción", "La aprobación pide el PDF de la revisión", "No"],
      ["Opción", "La aprobación pide segundo factor", "Sí"],
      ["Opción", "Antigüedad máxima de la autenticación", "300 s"],
      ["Opción", "Conservación de los adjuntos", "3650 días"],
      ["Opción", "Prefijos de código", "PRO, IT, REG"],
      // La clasificación apagada (MAE 0.14.343 la da siempre, con classification_key null).
      ["Opción", "Propiedad de la clasificación", SIN_VALOR],
      ["Opción", "La clasificación es obligatoria", "No"],
      ["Opción", "Actos que añade rebajar la clasificación", SIN_VALOR],
      ["Opción", "Nodo del vocabulario", SIN_VALOR],
    ]);
  });

  it("sin revisores, una fila que lo dice; sin plazos, el del demonio y SIN_VALOR", () => {
    const filas = declarationRows(
      KB,
      conPolitica({
        reviewers: [],
        approvers: [{ member: "SHA256:x" }, { group: "g" }],
        reauth_max_age_secs: null,
        attachment_retention_days: null,
        code_prefixes: [],
      }),
      ES,
    );
    expect(filas.filter((f) => f[0] === "Revisa")).toEqual([["Revisa", SIN_VALOR, SIN_VALOR]]);
    expect(filas.filter((f) => f[0] === "Aprueba")).toEqual([
      ["Aprueba", "Miembro", "SHA256:x"],
      ["Aprueba", "Grupo", "g"],
    ]);
    expect(filas).toContainEqual([
      "Opción",
      "Antigüedad máxima de la autenticación",
      "la del demonio",
    ]);
    expect(filas).toContainEqual(["Opción", "Conservación de los adjuntos", SIN_VALOR]);
    expect(filas).toContainEqual(["Opción", "Prefijos de código", SIN_VALOR]);
  });

  it("la clasificación (MAE #1325), tras las demás opciones y solo si el demonio la da: qué actos pide rebajarla", () => {
    const conClasificacion = declarationRows(
      KB,
      conPolitica({
        required_acts: ["approved"],
        classification_key: "classification",
        classification_required: true,
        classification_lowering_acts: ["reviewed"],
        vocabulary_node: null,
      }),
      ES,
    );
    expect(conClasificacion.slice(-4)).toEqual([
      ["Opción", "Propiedad de la clasificación", "classification"],
      ["Opción", "La clasificación es obligatoria", "Sí"],
      ["Opción", "Actos que añade rebajar la clasificación", "revisado"],
      ["Opción", "Nodo del vocabulario", SIN_VALOR],
    ]);
    expect(
      declarationRows(KB, conPolitica({ classification_lowering_acts: [] }), ES).filter(
        (f) => f[1] === "Actos que añade rebajar la clasificación",
      ),
    ).toEqual([["Opción", "Actos que añade rebajar la clasificación", SIN_VALOR]]);
    // Un demonio de antes (0.14.340): sin los cuatro campos, ninguna fila de la clasificación.
    const deClasificacion = (k: string) => /classification|vocabulary/.test(k);
    expect(Object.keys(POLITICA).filter(deClasificacion)).toHaveLength(4);
    const antes = Object.fromEntries(
      Object.entries(POLITICA).filter(([k]) => !deClasificacion(k)),
    ) as Politica;
    const etiquetas = declarationRows(KB, antes, ES).map((f) => f[1]);
    expect(etiquetas.filter((e) => /clasificación|vocabulario/.test(e ?? ""))).toEqual([]);
  });

  it("el CSV: cabecera en español, CRLF, y un grupo que parece una fórmula va como texto", () => {
    const texto = declarationCsv(
      KB,
      conPolitica({ approvers: [{ group: "=HYPERLINK(1)" }, { group: "a,b" }] }),
      ES,
    );
    const lineas = texto.split("\r\n");
    expect(lineas[0]).toBe("Apartado,Concepto,Valor");
    expect(lineas).toContain("Aprueba,Grupo,'=HYPERLINK(1)");
    expect(lineas).toContain('Aprueba,Grupo,"a,b"');
    expect(texto.endsWith("\r\n")).toBe(true);
    expect(nombreCsv("declaracion-permisos", KB)).toBe(`declaracion-permisos-${KB}.csv`);
  });

  it("la confirmación: cada cambio, antes → después, en el idioma de la interfaz", () => {
    const d = draftOf(POLITICA);
    d.approvers = [{ kind: "member", value: "SHA256:x" }];
    d.review_enabled = false;
    const r = policyRequest(KB, POLITICA, d, MOTIVO);
    if (!r.ok) throw new Error(r.problem);
    expect(r.changes.map((c) => changeText(c, EN))).toEqual([
      "Review enabled: Yes → No",
      "Approvers: Group: quality-approvers → Member: SHA256:x",
    ]);
    expect(r.changes.map((c) => changeText(c, ES))).toEqual([
      "Revisión activada: Sí → No",
      "Aprobadores: Grupo: quality-approvers → Miembro: SHA256:x",
    ]);
    const vacia = policyRequest(KB, POLITICA, { ...draftOf(POLITICA), reviewers: [] }, MOTIVO);
    if (!vacia.ok) throw new Error(vacia.problem);
    expect(vacia.changes.map((c) => changeText(c, ES))).toEqual([
      `Revisores: Grupo: quality-reviewers → ${SIN_VALOR}`,
    ]);
  });
});

describe("mayChangePolicy: «Cambiar» solo si el demonio dice que sí y la KB es de una persona", () => {
  it.each([
    [true, "person", true],
    [true, "daemon", false],
    [false, "person", false],
    [false, "daemon", false],
  ] as const)("may_set_policy %s, owner_kind %s: %s", (puede, tipo, quiere) => {
    expect(
      mayChangePolicy({
        owner_kind: tipo,
        you: { owner: true, may_set_policy: puede, capacities: [] },
        policy: POLITICA,
      }),
    ).toBe(quiere);
  });

  it("quien no es el propietario, nunca (aunque el demonio dijera que sí)", () => {
    expect(
      mayChangePolicy({
        owner_kind: "person",
        you: { owner: false, may_set_policy: true, capacities: [] },
        policy: POLITICA,
      }),
    ).toBe(false);
  });

  // Enmascarada, el formulario devolvería {label} en lugar del grupo: nunca se cambia desde ahí.
  it.each([
    ["reviewers", { group: null, label: "Calidad" }],
    ["approvers", { member: null }],
    ["draft_readers", { group: null, member: null }],
  ] as const)("con una entrada enmascarada en %s, nunca", (campo, entrada) => {
    expect(
      mayChangePolicy({
        owner_kind: "person",
        you: { owner: true, may_set_policy: true, capacities: [] },
        policy: conPolitica({ [campo]: [...(POLITICA[campo] ?? []), entrada] }),
      }),
    ).toBe(false);
  });

  it("con lectores de borradores sin enmascarar, sí", () => {
    expect(
      mayChangePolicy({
        owner_kind: "person",
        you: { owner: true, may_set_policy: true, capacities: [] },
        policy: conPolitica({ draft_readers: [{ group: "lectores" }, { member: "usuario1" }] }),
      }),
    ).toBe(true);
  });
});
