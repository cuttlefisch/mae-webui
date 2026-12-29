// SPDX-License-Identifier: GPL-3.0-or-later
// Qué se hace con cada tipo de error de MAE en cada fase (src/editor/clasificar-error.ts). La tabla es
// la especificación: cada tipo, en cada fase.
import { describe, expect, it } from "vitest";
import { clasificar, type Decision, type Phase } from "../../src/editor/clasificar-error.ts";
import { SesionRechazada } from "../../src/editor/conexion.ts";
import { NO_ACCESS_TEXT } from "../../src/editor/no-access.ts";
import { PUBLISHED_VIEW_ONLY_TEXT } from "../../src/editor/published-view.ts";
import { KB_WITHDRAWN_TEXT } from "../../src/editor/retirada.ts";

const PHASES = ["connect", "join", "open", "refetch", "rejoin", "doc_closed", "save"] as const;

const retry: Decision = { action: "retry" };
const reconnect: Decision = { action: "reconnect" };
const check: Decision = { action: "check" };
const published: Decision = {
  action: "terminate",
  text: PUBLISHED_VIEW_ONLY_TEXT,
  motivo: "solo-publicada",
};
const withdrawn: Decision = { action: "terminate", text: KB_WITHDRAWN_TEXT, motivo: "retirada" };
const stop = (cause: "tope" | "kb-solo-lectura" | "documentos"): Decision => ({
  action: "stop-node",
  cause,
});
const refused: Decision = { action: "terminate", text: "boom" };

/** Lo de un tipo que no dice nada en ninguna fase. */
const OTHER: Record<Phase, Decision> = {
  connect: reconnect,
  join: reconnect,
  open: retry,
  refetch: retry,
  rejoin: reconnect,
  doc_closed: retry,
  save: check,
};

const TABLE: Record<string, Partial<Record<Phase, Decision>>> = {
  published_view_only: {
    join: published,
    open: published,
    refetch: published,
    rejoin: published,
    doc_closed: published,
  },
  kb_withdrawn: { join: withdrawn, open: withdrawn, refetch: withdrawn, rejoin: withdrawn },
  not_member: { join: { action: "resumable", text: NO_ACCESS_TEXT, motivo: "sin-acceso" } },
  too_many_open_docs: {
    join: { action: "terminate", text: "MAE no deja abrir la KB en esta sesión: boom" },
    open: stop("documentos"),
  },
  quota_exceeded: { save: stop("tope") },
  kb_read_only: { save: stop("kb-solo-lectura") },
  internal: { save: retry },
  collection_unavailable: { save: retry },
  activity_record_unavailable: { save: retry },
  tenant_quota_exceeded: { save: retry },
  identity_not_bound: {},
  group_required: {},
  issuer_not_supported: {},
  slow_consumer: {},
  something_new: {},
};

const mae = (tipo: string | undefined) => Object.assign(new Error("boom"), { tipo });

describe("clasificar: cada tipo de MAE en cada fase", () => {
  for (const kind of [...Object.keys(TABLE), undefined])
    for (const phase of PHASES)
      it(`${String(kind)} / ${phase}`, () => {
        const expected = (kind === undefined ? undefined : TABLE[kind]?.[phase]) ?? OTHER[phase];
        expect(clasificar(mae(kind), phase)).toStrictEqual(expected);
      });

  it("una negativa de la conexión (SesionRechazada): solo sin clave vinculada es reanudable", () => {
    expect(clasificar(new SesionRechazada("identity_not_bound", "boom"), "connect")).toStrictEqual({
      action: "resumable",
      text: "boom",
      motivo: "sin-vincular",
    });
    for (const kind of ["group_required", "issuer_not_supported", "something_new"])
      expect(clasificar(new SesionRechazada(kind, "boom"), "connect")).toStrictEqual(refused);
  });

  it("not_member al unirse con texto sin mandar: se reconecta, para no perderlo", () => {
    expect(clasificar(mae("not_member"), "join", { unsent: true })).toStrictEqual(reconnect);
  });
});
