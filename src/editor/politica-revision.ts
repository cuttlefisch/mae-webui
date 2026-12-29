// SPDX-License-Identifier: GPL-3.0-or-later
// La política de revisión de una KB, para su propietario (la sección «Política de revisión» de la
// página de las revisiones, politica-vista.ts). Sin DOM: lo que se edita (el borrador), lo que cambia
// respecto de la política leída y los parámetros de kb/review.set_policy que lo piden, y la
// declaración de permisos (quién revisa, quién aprueba y las opciones) en filas, para la tabla, el CSV
// y la impresión.
//
// Lo que se manda es solo lo que cambió, con su motivo (obligatorio). El demonio decide: una lista de
// ejecutores que la interfaz da por buena puede negarse (un miembro que no es persona, más de los que
// admite…), y la negativa se muestra con su kind. approval_requires_mfa no se cambia desde aquí (aún
// no; y el demonio lo niega sin segundo factor configurado), y
// attachment_retention_days tampoco (el demonio de ahora no lo admite): solo se muestran.
import { bytesUtf8, csv, MAX_MOTIVO_BYTES, motivoValido, SIN_VALOR } from "./almacen.ts";
import {
  ErrorRevision,
  type Ejecutor,
  type EntradaPolitica,
  type ParametrosRevision,
  type Politica,
  type RegistroAprobacion,
  type ResultadosRevision,
} from "./revisiones.ts";
import { CAMPOS_POLITICA_EDITABLES } from "../comun/parametros-revision.ts";
import type { RevisionText } from "./textos-revision.ts";

// --- Los ejecutores ------------------------------------------------------------------------------

/** Qué nombra un ejecutor: un grupo, un miembro (su huella) o una etiqueta. */
export type PerformerKind = "group" | "member" | "label";

/**
 * Lo que se ofrece en una fila nueva: grupo o miembro, lo que admite el demonio fijado. Una etiqueta
 * que ya estuviera en la política se muestra y se conserva, pero no se ofrece.
 */
export const NEW_ROW_KINDS: readonly PerformerKind[] = ["group", "member"];

/** Una fila de una lista de ejecutores, como se edita: qué nombra y su valor, tal cual se escribió. */
export interface PerformerRow {
  kind: PerformerKind;
  value: string;
}

/**
 * Qué nombra `e` y su valor (el demonio da exactamente uno; si hubiera más, el grupo primero). Un grupo
 * o un miembro que MAE no dice (nulo: quien mira no es el propietario) se muestra por su etiqueta.
 */
export function performerRow(e: EntradaPolitica): PerformerRow {
  if (typeof e.group === "string") return { kind: "group", value: e.group };
  if (typeof e.member === "string") return { kind: "member", value: e.member };
  return { kind: "label", value: e.label ?? "" };
}

/** El ejecutor de una fila, con su valor sin los blancos de los extremos. */
export function performerOf(r: PerformerRow): Ejecutor {
  return { [r.kind]: r.value.trim() };
}

/** La clave de un ejecutor: dos con la misma son el mismo. */
const performerKey = (e: EntradaPolitica): string => {
  const r = performerRow(e);
  return `${r.kind}\u0000${r.value}`;
};

/** Si dos listas de ejecutores son la misma: los mismos, en el mismo orden (el demonio las compara así). */
function samePerformers(a: readonly EntradaPolitica[], b: readonly EntradaPolitica[]): boolean {
  return a.length === b.length && a.every((e, i) => performerKey(e) === performerKey(b[i] ?? {}));
}

// --- El borrador ---------------------------------------------------------------------------------

/** Lo que el propietario puede cambiar desde aquí, como está en el formulario. */
export interface PolicyDraft {
  review_enabled: boolean;
  /** Si «revisado» es uno de los actos requeridos («aprobado» lo es siempre). */
  reviewed_required: boolean;
  in_force_on_approval: boolean;
  approval_requires_rendered_pdf: boolean;
  approval_record: RegistroAprobacion;
  /** Los prefijos de código, tal cual se escribieron (separados por comas o blancos). */
  code_prefixes: string;
  reviewers: PerformerRow[];
  approvers: PerformerRow[];
}

/** El borrador de la política `p`: el formulario empieza así. */
export function draftOf(p: Politica): PolicyDraft {
  return {
    review_enabled: p.review_enabled,
    reviewed_required: p.required_acts.includes("reviewed"),
    in_force_on_approval: p.in_force_on_approval,
    approval_requires_rendered_pdf: p.approval_requires_rendered_pdf,
    approval_record: p.approval_record,
    code_prefixes: p.code_prefixes.join(", "),
    reviewers: p.reviewers.map(performerRow),
    approvers: p.approvers.map(performerRow),
  };
}

/** Los prefijos de un texto: separados por comas, puntos y coma o blancos; sin vacíos. Sin cambiarlos. */
export function parsePrefixes(texto: string): string[] {
  return texto.split(/[\s,;]+/).filter((p) => p !== "");
}

// --- Lo que cambia -------------------------------------------------------------------------------

/** Los campos que se cambian desde la app: los mismos que deja pasar el servidor (src/comun). */
export const EDITABLE_FIELDS = CAMPOS_POLITICA_EDITABLES;
export type EditableField = (typeof EDITABLE_FIELDS)[number];

/** Un cambio: el campo, su valor de antes y el nuevo. */
export type PolicyChange = {
  [K in EditableField]: { field: K; before: Politica[K]; after: Politica[K] };
}[EditableField];

/** Por qué no se puede pedir el cambio, antes de preguntar al demonio. */
export type PolicyProblem =
  "no_change" | "empty_performer" | "repeated_performer" | "no_reason" | "reason_too_long";

/** Si un campo tiene el mismo valor en `a` y en `b`. Los actos requeridos, como conjunto. */
function sameField(field: EditableField, a: Politica, b: Politica): boolean {
  switch (field) {
    case "reviewers":
    case "approvers":
      return samePerformers(a[field], b[field]);
    case "required_acts":
      return (
        a.required_acts.length === b.required_acts.length &&
        a.required_acts.every((x) => b.required_acts.includes(x))
      );
    case "code_prefixes":
      return (
        a.code_prefixes.length === b.code_prefixes.length &&
        a.code_prefixes.every((x, i) => x === b.code_prefixes[i])
      );
    default:
      return a[field] === b[field];
  }
}

/** Los cambios de `current` a `proposed`, en el orden de EDITABLE_FIELDS: solo los que difieren. */
export function policyChanges(current: Politica, proposed: Politica): PolicyChange[] {
  return EDITABLE_FIELDS.filter((f) => !sameField(f, current, proposed)).map(
    (f) => ({ field: f, before: current[f], after: proposed[f] }) as PolicyChange,
  );
}

/** Una lista de filas como ejecutores: un problema si alguna está vacía o repetida. */
function performerList(rows: readonly PerformerRow[]): Ejecutor[] | PolicyProblem {
  const list = rows.map(performerOf);
  const seen = new Set<string>();
  for (const e of list) {
    if (performerRow(e).value === "") return "empty_performer";
    const k = performerKey(e);
    if (seen.has(k)) return "repeated_performer";
    seen.add(k);
  }
  return list;
}

/**
 * La política que quedaría con el borrador `draft` sobre `current`: lo que no se edita aquí, como en
 * `current`. Los actos requeridos solo cambian si cambia «revisado»: los demás, como estaban.
 */
export function proposedPolicy(
  current: Politica,
  draft: PolicyDraft,
): { ok: true; policy: Politica } | { ok: false; problem: PolicyProblem } {
  const reviewers = performerList(draft.reviewers);
  if (typeof reviewers === "string") return { ok: false, problem: reviewers };
  const approvers = performerList(draft.approvers);
  if (typeof approvers === "string") return { ok: false, problem: approvers };
  const others = current.required_acts.filter((a) => a !== "reviewed");
  const required_acts =
    draft.reviewed_required === current.required_acts.includes("reviewed")
      ? current.required_acts
      : draft.reviewed_required
        ? ["reviewed", ...others]
        : others;
  return {
    ok: true,
    policy: {
      ...current,
      review_enabled: draft.review_enabled,
      required_acts,
      in_force_on_approval: draft.in_force_on_approval,
      approval_requires_rendered_pdf: draft.approval_requires_rendered_pdf,
      approval_record: draft.approval_record,
      code_prefixes: parsePrefixes(draft.code_prefixes),
      reviewers,
      approvers,
    },
  };
}

/** El cambio pedido: los parámetros de kb/review.set_policy y los cambios que lleva (para confirmar). */
export type PolicyRequest =
  | { ok: true; params: ParametrosRevision["kb/review.set_policy"]; changes: PolicyChange[] }
  | { ok: false; problem: PolicyProblem };

/**
 * Lo que se manda para pasar de `current` (la política leída) al borrador `draft`: `kb_id`, el motivo
 * (obligatorio, sin los blancos de los extremos y hasta MAX_MOTIVO_BYTES bytes de UTF-8, el tope del
 * demonio) y solo los campos que cambian, cada uno con su valor entero (una lista, entera). Sin
 * cambios, «no_change»: no se manda nada.
 */
export function policyRequest(
  kb_id: string,
  current: Politica,
  draft: PolicyDraft,
  reason: string,
): PolicyRequest {
  const p = proposedPolicy(current, draft);
  if (!p.ok) return p;
  const changes = policyChanges(current, p.policy);
  if (changes.length === 0) return { ok: false, problem: "no_change" };
  const motivo = motivoValido(reason);
  if (motivo === null) return { ok: false, problem: "no_reason" };
  if (bytesUtf8(motivo) > MAX_MOTIVO_BYTES) return { ok: false, problem: "reason_too_long" };
  const params: ParametrosRevision["kb/review.set_policy"] = { kb_id, reason: motivo };
  for (const c of changes) Object.assign(params, { [c.field]: c.after });
  return { ok: true, params, changes };
}

// --- Quién puede verla ---------------------------------------------------------------------------

/**
 * Las negativas que dicen que quien mira no es el propietario (o no es miembro): la sección no se
 * muestra, sin error. Cualquier otra se muestra como las demás de la página.
 */
export const HIDDEN_KINDS: ReadonlySet<string> = new Set(["role_forbidden", "not_member"]);

/** Si la entrada viene enmascarada (ni grupo ni miembro: lo que ve quien no es el propietario). */
function enmascarada(e: EntradaPolitica): boolean {
  return typeof e.group !== "string" && typeof e.member !== "string";
}

/**
 * Si quien leyó la política (kb/review.policy) puede cambiarla desde aquí: el demonio dice que sí
 * (you.may_set_policy), quien mira es el propietario y la KB es de una persona. La de una KB del
 * propio demonio (owner_kind "daemon") la pone el operador, nunca por aquí. Con alguna entrada
 * enmascarada, nunca: el formulario devolvería al demonio solo etiquetas en lugar de los grupos.
 */
export function mayChangePolicy(
  r: Pick<ResultadosRevision["kb/review.policy"], "owner_kind" | "you" | "policy">,
): boolean {
  const { reviewers, approvers, draft_readers = [] } = r.policy;
  return (
    r.you.may_set_policy &&
    r.you.owner &&
    r.owner_kind === "person" &&
    ![...reviewers, ...approvers, ...draft_readers].some(enmascarada)
  );
}

/** Si `e` es una negativa por la que la sección no se muestra. */
export const hidesPolicy = (e: unknown): boolean =>
  e instanceof ErrorRevision && HIDDEN_KINDS.has(e.kind);

// --- Los valores, en palabras ---------------------------------------------------------------------

/** Un ejecutor en palabras: «Grupo: quality-approvers». */
export function performerText(e: EntradaPolitica, t: RevisionText): string {
  const r = performerRow(e);
  return `${t.policy.performerKinds[r.kind]}: ${r.value}`;
}

/** El valor de un campo de la política, en palabras (una lista vacía, SIN_VALOR). */
export function policyValueText<K extends keyof Politica>(
  field: K,
  value: Politica[K],
  t: RevisionText,
): string {
  const lista = (xs: readonly string[], sep: string) =>
    xs.length === 0 ? SIN_VALOR : xs.join(sep);
  switch (field) {
    case "reviewers":
    case "approvers":
    case "draft_readers":
      return lista(
        ((value ?? []) as EntradaPolitica[]).map((e) => performerText(e, t)),
        "; ",
      );
    case "required_acts":
    case "classification_lowering_acts":
      return lista(
        ((value ?? []) as string[]).map((a) =>
          a === "reviewed" || a === "approved" ? t.policy.acts[a] : a,
        ),
        ", ",
      );
    case "code_prefixes":
      return lista(value as string[], ", ");
    case "classification_key":
    case "vocabulary_node":
      return (value as string | null | undefined) || SIN_VALOR;
    case "approval_record":
      return t.inForce.records[value as RegistroAprobacion];
    case "reauth_max_age_secs":
      return value === null ? t.policy.daemonDefault : t.policy.seconds(value as number);
    case "attachment_retention_days":
      return value === null ? SIN_VALOR : t.policy.days(value as number);
    default:
      return value ? t.policy.yes : t.policy.no;
  }
}

/** Un cambio, para la confirmación: el campo, el valor de antes y el nuevo, en palabras. */
export function changeText(c: PolicyChange, t: RevisionText): string {
  return t.policy.changeLine(
    t.policy.fields[c.field],
    policyValueText(c.field, c.before, t),
    policyValueText(c.field, c.after, t),
  );
}

// --- La declaración de permisos ------------------------------------------------------------------

/** El orden de las opciones en la declaración. */
const DECLARED_SETTINGS = [
  "review_enabled",
  "required_acts",
  "in_force_on_approval",
  "approval_record",
  "approval_requires_rendered_pdf",
  "approval_requires_mfa",
  "reauth_max_age_secs",
  "attachment_retention_days",
  "code_prefixes",
] as const satisfies readonly (keyof Politica)[];

/**
 * Las de la clasificación (ADR-113 enmienda 7, MAE #1325), tras las demás: solo las que el demonio
 * da (uno de antes, ninguna). Así la declaración dice también qué actos pide rebajarla.
 */
const CLASSIFICATION_SETTINGS = [
  "classification_key",
  "classification_required",
  "classification_lowering_acts",
  "vocabulary_node",
] as const satisfies readonly (keyof Politica)[];

/**
 * La declaración de permisos de la KB `kb` con la política `p`, en filas de tres columnas
 * (t.policy.columns: apartado, concepto, valor): la KB, quién revisa, quién aprueba (una fila por
 * ejecutor; sin ninguno, una con SIN_VALOR) y cada opción.
 */
export function declarationRows(kb: string, p: Politica, t: RevisionText): string[][] {
  const s = t.policy.sections;
  const ejecutores = (seccion: string, lista: readonly EntradaPolitica[]): string[][] =>
    lista.length === 0
      ? [[seccion, SIN_VALOR, SIN_VALOR]]
      : lista.map((e) => {
          const r = performerRow(e);
          return [seccion, t.policy.performerKinds[r.kind], r.value];
        });
  return [
    [s.settings, t.policy.kb, kb],
    ...ejecutores(s.reviews, p.reviewers),
    ...ejecutores(s.approves, p.approvers),
    // Quién lee borradores (ADR-113 enmienda 6): solo si el demonio lo dice (uno de antes, no).
    ...(p.draft_readers === undefined ? [] : ejecutores(s.readsDrafts, p.draft_readers)),
    ...DECLARED_SETTINGS.map((f) => [s.settings, t.policy.fields[f], policyValueText(f, p[f], t)]),
    ...CLASSIFICATION_SETTINGS.filter((f) => p[f] !== undefined).map((f) => [
      s.settings,
      t.policy.fields[f],
      policyValueText(f, p[f], t),
    ]),
  ];
}

/** La declaración de permisos en CSV: la cabecera y sus filas. */
export function declarationCsv(kb: string, p: Politica, t: RevisionText): string {
  return csv([t.policy.columns, ...declarationRows(kb, p, t)]);
}
