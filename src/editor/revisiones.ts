// SPDX-License-Identifier: GPL-3.0-or-later
// La revisión de documentos de MAE (ADR-113, enmienda 4) desde el editor: las peticiones
// kb/review.*, la lectura estricta de sus respuestas, sus negativas (error.data.kind), la subida
// de un PDF y la condición que se muestra de cada revisión. Todo va por el servidor
// (src/servicio/bff/pasarela-revisiones.ts), con la cookie de la sesión: en el navegador no hay
// token.
//
// Las respuestas se leen campo a campo: lo que falta o tiene otro tipo es un error (FormaInvalida),
// y lo que sobra se ignora (MAE puede añadir campos sin romper esto). Las formas son las de los
// ejemplos de MAE (pruebas/datos/revisiones/, con su PROCEDENCIA) y de la tabla de ADR-113 E9.
import { FormaInvalida } from "./forma-invalida.ts";
import { readRpcResponse, rpcErrorKind, rpcRequest } from "./rpc.ts";
import { noteNoSession } from "./no-session.ts";
import { esIdentificadorMae, esKbId, IDENTIFICADOR_MAE } from "../comun/ids.ts";

/** Por dónde van los métodos kb/review.* (pasarela-revisiones.ts). */
export const RUTA_REVISION_SERVIDOR = "/_/kb/review";
/** Por dónde suben los bytes de un PDF de la KB `kb`. */
export const rutaBlobs = (kb: string): string => `/_/kb/${encodeURIComponent(kb)}/blobs`;
/** Por dónde va kb/query.get (la lectura de una revisión): la ruta de kb/query.* del servidor. */
export const RUTA_CONSULTA_REVISION = "/_/kb/query";
/**
 * El kind de una 404 sin kind en una de esas rutas: la ruta no está, porque la página se sirve sin el
 * servidor de mae-web (la demostración local, #13). La subida de un PDF no lo usa: allí la 404 puede
 * ser del demonio.
 */
export const NO_ROUTE = "no_route";

/** Los siete estados de una revisión (ADR-113). */
export const ESTADOS = [
  "in_review",
  "approved",
  "in_force",
  "superseded",
  "derogated",
  "rejected",
  "withdrawn",
] as const;
export type EstadoRevision = (typeof ESTADOS)[number];

/** Qué es el registro de la aprobación: el acto en el sistema o el PDF firmado. */
export type RegistroAprobacion = "act" | "signed_pdf";

/**
 * Las 41 negativas de ADR-113 E11 (con classification_missing, de su enmienda 7), y las dos que traen después los ejemplos de MAE (v0.14.282):
 * unknown_code (kb/review.by_code: ningún documento tiene ese código) y published_view_only (a quien
 * solo lee, lo que no es la vista publicada; enmienda 5), y kb_read_only. Un kind que no esté aquí también se lee
 * (ErrorRevision.kind): MAE puede añadir otros, y la interfaz los trata como un error sin más.
 */
export const TIPOS_ERROR: ReadonlySet<string> = new Set([
  "invalid_params",
  "not_member",
  "role_forbidden",
  "review_not_enabled",
  "e2e_unsupported",
  "node_not_in_kb",
  "unknown_request",
  "unknown_revision",
  "unknown_code",
  "published_view_only",
  "stale_version",
  "invalid_transition",
  "set_incomplete",
  "doc_code_taken",
  "not_reviewer",
  "not_approver",
  "author_cannot_approve",
  "authors_unknown",
  "agent_forbidden",
  "performer_not_person",
  "performer_not_satisfied",
  "act_out_of_order",
  "vocabulary_violation",
  // MAE #1325, desde 0.14.341 (ADR-113 enmienda 7).
  "classification_missing",
  "mfa_required",
  "reauthentication_required",
  "second_factor_unconfigured",
  "rendered_pdf_required",
  "signed_pdf_required",
  "rendered_pdf_mismatch",
  "source_mismatch",
  "attachment_exists",
  "attachment_type",
  "blob_missing",
  "controlled_copy_mismatch",
  "retention_below_floor",
  "retention_not_elapsed",
  "agents_not_assessed",
  "quota_exceeded",
  "tenant_quota_exceeded",
  "blob_hash_mismatch",
  "import_overlap",
  "manifest_mismatch",
  // Subir un PDF a una KB de solo lectura (el ejemplo de MAE, kb-writers/upload_read_only.json).
  "kb_read_only",
]);

/** El kind de una negativa sin data.kind (o con uno que no es un identificador). */
export const TIPO_DESCONOCIDO = "desconocido";

/** JSON-RPC «Method not found»: el demonio no tiene ese método (sin data.kind). */
export const METODO_NO_ENCONTRADO = -32601;

/** Quién tiene que actuar: un grupo, una etiqueta o un miembro (nunca los miembros de un grupo). */
export interface Ejecutor {
  group?: string;
  label?: string;
  member?: string;
}

/**
 * Cómo se dice quién tiene que actuar: su etiqueta, su grupo o el miembro, el primero que no esté
 * vacío. Una etiqueta vacía no es un nombre: MAE ya no guarda la clave de un miembro como su etiqueta
 * (MAE #1198), y la deja vacía; entonces, el grupo o el miembro.
 */
export function textoDeEjecutor(e: Ejecutor): string {
  for (const v of [e.label, e.group, e.member]) if (v !== undefined && v !== "") return v;
  return "";
}

/** Lo que falta para que una revisión avance. */
export interface Espera {
  capacity: string;
  /** El primero de `performers` (MAE lo mantiene). */
  performer: Ejecutor;
  /** Todos los que pueden hacer el acto (MAE PR-5). */
  performers: Ejecutor[];
  /** En kb/review.pending, la revisión que espera. */
  revision_id?: string;
}

/**
 * Quién está en una lista de la política (kb/review.policy y set_policy): un grupo o un miembro. A quien
 * no es el propietario, MAE no le dice cuál (ADR-117 D1): `group` o `member` llega nulo, con la
 * etiqueta de la entrada si la tiene. Sin etiqueta, el cliente lo dice en su idioma.
 */
export interface EntradaPolitica {
  group?: string | null;
  member?: string | null;
  label?: string;
}

/** La política de revisión de una KB (kb/review.policy, kb/review.set_policy). */
export interface Politica {
  review_enabled: boolean;
  in_force_on_approval: boolean;
  required_acts: string[];
  reviewers: EntradaPolitica[];
  approvers: EntradaPolitica[];
  /**
   * Quién lee borradores sin ser editor (ADR-113 enmienda 6): grupos, o miembros que son personas. Un
   * demonio de antes de la enmienda no lo manda.
   */
  draft_readers?: EntradaPolitica[];
  /** El nombre que ven los demás en lugar de cada grupo; solo al propietario. */
  group_labels?: Record<string, string>;
  approval_requires_mfa: boolean;
  approval_requires_rendered_pdf: boolean;
  approval_record: RegistroAprobacion;
  reauth_max_age_secs: number | null;
  attachment_retention_days: number | null;
  code_prefixes: string[];
  /**
   * El autor no aprueba nunca su revisión, sin excepción (MAE #1318, interruptor por KB; lo enciende el
   * operador). Un demonio de antes no lo manda: entonces vale la regla suave.
   */
  forbid_self_approval?: boolean;
  /**
   * La clasificación (ADR-113 enmienda 7; MAE #1325, desde 0.14.341): la propiedad del nodo que la
   * lleva (null: desactivada), si se exige, los actos que añade rebajarla y el nodo cuya revisión
   * aprobada declara los valores. Un demonio anterior no los manda.
   */
  classification_key?: string | null;
  classification_required?: boolean;
  classification_lowering_acts?: string[];
  vocabulary_node?: string | null;
}

/** Paginado con un cursor opaco: next_cursor es null en la última página. */
interface Pagina {
  kb_id: string;
  cursor?: string;
  limit?: number;
}

/**
 * El bloqueo suave (MAE PR-5, decisión del equipo de desarrollo): quien actúa siendo autor
 * (author_cannot_approve), o sin que se sepa quiénes son los autores (authors_unknown), puede actuar
 * igual si lo reconoce y da un motivo. Queda registrado (override en el acto y en su evento).
 */
export interface Reconocimiento {
  acknowledge_self_approval?: true;
  acknowledge_unknown_authors?: true;
  /** Obligatorio si se reconoce algo; como mucho 2048 bytes. */
  override_reason?: string;
}

/** Los parámetros de cada método (ADR-113 E9). */
export interface ParametrosRevision {
  "kb/review.request": {
    kb_id: string;
    nodes: { node_id: string; version: string }[];
    set_name?: string;
    in_force_on_approval?: boolean;
    reason: string;
  };
  "kb/review.act": {
    kb_id: string;
    revision_id: string;
    act: "reviewed";
    comment?: string;
  } & Reconocimiento;
  "kb/review.approve": {
    kb_id: string;
    revision_id: string;
    rendered_pdf_sha256?: string;
  } & Reconocimiento;
  "kb/review.reject": {
    kb_id: string;
    request_id: string;
    revision_id: string;
    reason: string;
  } & Reconocimiento;
  "kb/review.withdraw": { kb_id: string; request_id: string; reason: string };
  "kb/review.enter_into_force": {
    kb_id: string;
    request_id: string;
    effective_at: string;
  } & Reconocimiento;
  "kb/review.derogate": {
    kb_id: string;
    node_id: string;
    effective_at: string;
    reason: string;
  } & Reconocimiento;
  "kb/review.attach_signed_pdf": { kb_id: string; revision_id: string; blob_sha256: string };
  /**
   * Une a la revisión el PDF que se hizo de su fuente congelada (lo que se aprueba): `source_sha256`
   * es la fuente que se declara haber hecho, y tiene que ser la de la revisión (source_mismatch).
   */
  "kb/review.attach_rendered_pdf": {
    kb_id: string;
    revision_id: string;
    blob_sha256: string;
    source_sha256: string;
  };
  /**
   * Anula un adjunto puesto por error: nunca se sustituye; queda legible, marcado, y el tipo
   * admite otro. El editor adjunta el PDF de la revisión y el firmado: anula uno de esos dos.
   */
  "kb/review.annul_attachment": {
    kb_id: string;
    revision_id: string;
    kind: "rendered_pdf" | "signed_pdf";
    reason: string;
  };
  "kb/review.status": { kb_id: string; node_id: string };
  "kb/review.pending": Pagina;
  "kb/review.in_force": Pagina;
  "kb/review.events": Pagina;
  "kb/review.policy": { kb_id: string };
  "kb/review.set_policy": { kb_id: string; reason?: string } & Partial<Politica>;
  "kb/review.set_code": { kb_id: string; node_id: string; doc_code: string };
  /**
   * Lo que espera a quien pregunta, en todas sus KB (ADR-117, MAE v0.14.283): sin kb_id, el único.
   * `limit` cuenta solicitudes; `cursor`, el next_cursor de la página de antes.
   */
  "kb/review.my_pending": { limit?: number; cursor?: string };
}

export type MetodoRevision = keyof ParametrosRevision;

/** Los métodos que no son de una KB (no llevan kb_id): solo kb/review.my_pending. */
export const SIN_KB: ReadonlySet<MetodoRevision> = new Set(["kb/review.my_pending"]);

/** Lo que tiene que llevar cada método: sin ello, el editor no lo manda. */
const REQUERIDOS: { readonly [M in MetodoRevision]: readonly string[] } = {
  "kb/review.request": ["kb_id", "nodes", "reason"],
  "kb/review.act": ["kb_id", "revision_id", "act"],
  "kb/review.approve": ["kb_id", "revision_id"],
  "kb/review.reject": ["kb_id", "request_id", "revision_id", "reason"],
  "kb/review.withdraw": ["kb_id", "request_id", "reason"],
  "kb/review.enter_into_force": ["kb_id", "request_id", "effective_at"],
  "kb/review.derogate": ["kb_id", "node_id", "effective_at", "reason"],
  "kb/review.attach_signed_pdf": ["kb_id", "revision_id", "blob_sha256"],
  "kb/review.attach_rendered_pdf": ["kb_id", "revision_id", "blob_sha256", "source_sha256"],
  "kb/review.annul_attachment": ["kb_id", "revision_id", "kind", "reason"],
  "kb/review.status": ["kb_id", "node_id"],
  "kb/review.pending": ["kb_id"],
  "kb/review.in_force": ["kb_id"],
  "kb/review.events": ["kb_id"],
  "kb/review.policy": ["kb_id"],
  "kb/review.set_policy": ["kb_id"],
  "kb/review.set_code": ["kb_id", "node_id", "doc_code"],
  "kb/review.my_pending": [],
};

/** Los métodos que el editor puede pedir: los mismos que deja pasar el servidor. */
export const METODOS_REVISION = Object.keys(REQUERIDOS) as readonly MetodoRevision[];

// --- Las respuestas ---------------------------------------------------------------------------

export interface Importada {
  import_event_id: string;
  approved_by_name: string;
}

/** Una revisión en kb/review.status. */
export interface Revision {
  revision_id: string;
  /** null hasta que se aprueba: solo cuentan las aprobadas. */
  rev: number | null;
  state: EstadoRevision;
  request_id: string | null;
  set_name: string | null;
  source_sha256: string;
  version: string;
  created_at: string;
  approved_at: string | null;
  in_force_since: string | null;
  ended_at: string | null;
  reason: string | null;
  rejected_with: string | null;
  replaces: string | null;
  superseded_by: string | null;
  imported: Importada | null;
  signed_pdf_sha256: string | null;
  /** La política con que se aprobó (o se aprobará). */
  approval_record: RegistroAprobacion;
}

/**
 * A qué espera una revisión aprobada para entrar en vigor: a que se apruebe el resto de su conjunto,
 * a su PDF firmado (O19: bajo «signed_pdf», nada entra en vigor sin él) o a su acto de entrada en
 * vigor.
 */
export const ESPERAS_APROBADA = ["set", "signed_pdf", "enter_into_force"] as const;
export type EsperaAprobada = (typeof ESPERAS_APROBADA)[number];

/**
 * El campo de kb/review.status con cuántas notas de las que depende la página han cambiado. Es el
 * nombre de trabajo de MAE (ADR-127 M2): lo confirmará su PR.
 */
export const CAMPO_REVISAR = "needs_review";

export interface EstadoDocumento {
  kb_id: string;
  node_id: string;
  doc_code: string | null;
  /** La política de la KB hoy. */
  approval_record: RegistroAprobacion;
  /**
   * La copia de trabajo no es la última revisión congelada. Sin él (undefined): no se sabe; MAE no lo
   * da a quien solo lee la versión publicada y actúa en una solicitud (ADR-113 enmienda 5: sería un
   * oráculo del borrador).
   */
  draft: boolean | undefined;
  working_version: string;
  in_review: {
    request_id: string;
    revision_id: string;
    set_name: string | null;
    waiting_for: Espera[];
  } | null;
  /** La revisión aprobada que aún no está en vigor, y a qué espera. */
  approved: {
    request_id: string;
    revision_id: string;
    rev: number;
    approved_at: string;
    waiting_for: EsperaAprobada;
  } | null;
  in_force: {
    revision_id: string;
    rev: number;
    since: string;
    /** La política bajo la que se aprobó (no la de hoy). */
    approval_record: RegistroAprobacion;
    signed_pdf_sha256: string | null;
  } | null;
  revisions: Revision[];
  /** Cuántas notas de las que depende han cambiado; sin él (undefined): MAE no lo da. */
  [CAMPO_REVISAR]: number | undefined;
}

export interface Solicitud {
  request_id: string;
  set_name: string | null;
  state: EstadoRevision;
  requested_by: Ejecutor;
  requested_at: string;
  reason: string | null;
  in_force_on_approval: boolean;
  revisions: {
    revision_id: string;
    node_id: string;
    doc_code: string | null;
    state: EstadoRevision;
  }[];
  waiting_for: Espera[];
}

export interface FilaEnVigor {
  code: string | null;
  title: string;
  rev: number;
  state: EstadoRevision;
  since: string;
  approver: string | null;
  publisher: string | null;
  type: string | null;
  marking: string | null;
  node_id: string;
  revision_id: string;
  imported: boolean;
  /** La política bajo la que se aprobó. Bajo «signed_pdf», siempre con su PDF (O19). */
  approval_record: RegistroAprobacion;
  signed_pdf_sha256: string | null;
}

export interface EventoExportado {
  type: "event";
  seq: number;
  prev_hash: string;
  /** Los bytes RFC 8785 del evento, en base64. */
  canonical: string;
  entry_hash: string;
  sig: string;
}

export interface ResultadosRevision {
  "kb/review.request": {
    request_id: string;
    event_id: string;
    state: "in_review";
    revisions: {
      revision_id: string;
      node_id: string;
      rev: number | null;
      source_sha256: string;
    }[];
  };
  "kb/review.act": { event_id: string; at: string };
  "kb/review.approve": {
    event_id: string;
    revision_state: EstadoRevision;
    in_force_since: string | null;
  };
  "kb/review.reject": { event_id: string };
  "kb/review.withdraw": { event_id: string };
  "kb/review.enter_into_force": { event_id: string };
  "kb/review.derogate": { event_id: string };
  "kb/review.attach_signed_pdf": { event_id: string; in_force_since: string | null };
  "kb/review.attach_rendered_pdf": { event_id: string };
  "kb/review.annul_attachment": { event_id: string };
  "kb/review.status": EstadoDocumento;
  "kb/review.pending": { kb_id: string; requests: Solicitud[]; next_cursor: string | null };
  "kb/review.in_force": { kb_id: string; rows: FilaEnVigor[]; next_cursor: string | null };
  "kb/review.events": {
    kb_id: string;
    header: { type: "header"; format: string; kb_id: string; daemon_key: string };
    events: EventoExportado[];
    head: { type: "head"; canonical: string; sig: string } | null;
    next_cursor: string | null;
  };
  /**
   * Leer la política (cualquier miembro; no es un acto ni se registra). `you`: lo que puede quien
   * mira, decidido como en cada puerta. Si la revisión está encendida lo dice policy.review_enabled;
   * `capacities` vacío no lo dice (un miembro sin lista tampoco tiene ninguna).
   */
  "kb/review.policy": {
    kb_id: string;
    owner_kind: "daemon" | "person";
    policy: Politica;
    you: { owner: boolean; may_set_policy: boolean; capacities: string[] };
  };
  /** event_id es null si nada cambió (una llamada con solo kb_id). */
  "kb/review.set_policy": { event_id: string | null; policy: Politica };
  "kb/review.set_code": { event_id: string; doc_code: string };
  "kb/review.my_pending": MisPendientes;
}

// --- Lo que espera a quien pregunta (kb/review.my_pending) ----------------------------------------

/** Una revisión de una entrada de kb/review.my_pending que es de la solicitud entera. */
export interface RevisionPendiente {
  revision_id: string;
  node_id: string;
  doc_code: string | null;
  title: string;
}

/** Por qué le toca: la política le nombra, o un grupo que lleva su token (con la etiqueta del dueño). */
export type PorQue = { via: "named" } | { via: "group"; group: string; label: string | null };

/**
 * Lo común de una entrada de to_act y de blocked, como lo da MAE. Una entrada es de una revisión
 * (revision_id, node_id y title con valor), o de la solicitud entera (poner en vigor con
 * kb/review.enter_into_force: esos cuatro nulos y `revisions` con todas).
 */
export interface EntradaPendiente {
  kb_id: string;
  kb_title: string;
  request_id: string;
  set_name: string | null;
  revision_id: string | null;
  node_id: string | null;
  doc_code: string | null;
  title: string | null;
  revisions?: RevisionPendiente[];
  /** review, approve o publish (MAE añadirá otros, como accept). */
  capacity: string;
  /** El método que hace el acto. */
  method: string;
  because: PorQue;
  requested_at: string;
}

/** Un acto que puede hacer ya. */
export interface ParaHacer extends EntradaPendiente {
  /** Desde cuándo le toca. */
  turn_since: string;
}

/** Un acto de su lista que todavía no puede hacer, con el motivo (el primero que aplica). */
export interface Bloqueada extends EntradaPendiente {
  /** agent_forbidden, already_acted, author_of_revision, … (MAE puede añadir otros). */
  reason: string;
  /** El parámetro que deja hacerlo igual con un motivo (acknowledge_self_approval…), o null. */
  acknowledge: string | null;
  /** Solo con awaiting_prior_act: los actos que faltan antes. */
  awaiting?: string[];
}

/**
 * Quién tiene que hacer un acto que espera, como lo nombra la política: un grupo (su id solo al dueño
 * de la KB, si no null; su etiqueta) o un miembro (su huella solo al dueño, si no null). Nunca los
 * miembros de un grupo.
 */
export type QuienEspera =
  { group: string | null; label: string | null } | { member: string | null };

/** Un acto que falta en una revisión de quien pregunta. */
export interface ActoQueFalta {
  capacity: string;
  performers: QuienEspera[];
  /** Desde cuándo toca; null mientras falta otro antes. */
  since: string | null;
}

/** Una revisión de quien pregunta (la pidió o la escribió) que espera a otros. */
export interface EsperaAOtros {
  kb_id: string;
  kb_title: string;
  request_id: string;
  set_name: string | null;
  revision_id: string;
  node_id: string;
  doc_code: string | null;
  title: string;
  /** requester (la pidió) o author (la escribió y no la pidió). */
  as: "requester" | "author";
  requested_at: string;
  waiting_for: ActoQueFalta[];
}

/** kb/review.my_pending: una página, y las cuentas de todas. */
export interface MisPendientes {
  /** agent: su to_act viene vacío, y lo suyo, en blocked con agent_forbidden. */
  kind: "person" | "agent";
  to_act: ParaHacer[];
  blocked: Bloqueada[];
  waiting_on_others: EsperaAOtros[];
  /** De todas las páginas, no de esta. blocked_by_reason no trae los motivos sin ninguna. */
  totals: {
    to_act: number;
    blocked: number;
    waiting_on_others: number;
    blocked_by_reason: Record<string, number>;
  };
  next_cursor: string | null;
}

/** La respuesta de una subida (POST /kb/<kb>/blobs): la huella de lo guardado. */
export interface Subida {
  sha256: string;
  size: number;
  media_type: string;
}

/** Un acto sobre una revisión, en kb/query.get con `revision`. */
/**
 * Un acto que se hizo pasando el bloqueo suave (MAE PR-5): quien aprobó era autor de estas revisiones
 * (self_approval), o no se sabía quiénes eran sus autores (unknown_authors), con el motivo que dio.
 */
export interface Excepcion {
  self_approval: string[];
  unknown_authors: string[];
  reason: string;
}

export interface ActoDeRevision {
  act: string;
  principal: string;
  at: string;
  /** null si no hizo falta pasar el bloqueo suave. */
  override: Excepcion | null;
}

/** Cómo se anuló un adjunto puesto por error: queda legible, marcado. */
export interface Anulacion {
  at: string;
  by: string;
  reason: string;
}

/**
 * Un adjunto de una revisión (rendered_pdf, signed_pdf…), en el orden en que se subieron. `annulled`
 * es null mientras vale.
 */
export interface Adjunto {
  kind: string;
  sha256: string;
  size: number;
  content_type: string;
  url: string;
  annulled: Anulacion | null;
}

/**
 * Una revisión congelada leída con kb/query.get {kb_id, node_id, revision} (ADR-113 D5): sus actos y
 * sus adjuntos, anulados incluidos (query_get_revision.json).
 */
export interface RevisionConsultada {
  revision_id: string;
  /** null mientras no tiene código o no está aprobada (como en kb/review.status). */
  doc_code: string | null;
  rev: number | null;
  state: EstadoRevision;
  approval_record: RegistroAprobacion;
  acts: ActoDeRevision[];
  attachments: Adjunto[];
}

// --- Los errores --------------------------------------------------------------------------------

/** Una respuesta con otra forma de la esperada (forma-invalida.ts: la misma para todos los lectores). */
export { FormaInvalida };

/**
 * Una negativa del demonio (o del servidor): `kind` es lo único por lo que decide la interfaz. El
 * mensaje no lleva texto de la respuesta, solo el método y el kind.
 */
export class ErrorRevision extends Error {
  /** error.data.kind (o el kind de la ruta de blobs); TIPO_DESCONOCIDO si no hay uno. */
  readonly kind: string;
  /** error.code de JSON-RPC: informativo. */
  readonly codigo: number | null;
  /** error.data entero (los datos de cada kind: missing, current, accepted_amr…). */
  readonly datos: Readonly<Record<string, unknown>>;
  /** El estado HTTP si la negativa no fue de JSON-RPC (la del servidor, la de la ruta de blobs). */
  readonly estado: number | null;
  constructor(
    contexto: string,
    kind: string,
    o: { codigo?: number | null; datos?: Record<string, unknown>; estado?: number | null } = {},
  ) {
    super(`${contexto}: ${kind}`);
    this.name = "ErrorRevision";
    this.kind = kind;
    this.codigo = o.codigo ?? null;
    this.datos = o.datos ?? {};
    this.estado = o.estado ?? null;
  }
  /** data.missing (signed_pdf_required, set_incomplete): las revisiones que faltan. */
  get faltan(): readonly string[] | null {
    const m = this.datos["missing"];
    return Array.isArray(m) && m.every((x) => typeof x === "string") ? m : null;
  }
  /** Si lo que falta es un segundo factor reciente (pedir que la persona vuelva a entrar). */
  get pideSegundoFactor(): boolean {
    return this.kind === "mfa_required" || this.kind === "reauthentication_required";
  }
}

// --- Leer campo a campo --------------------------------------------------------------------------

type Obj = Record<string, unknown>;
const esObjeto = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const HEX64 = /^[0-9a-f]{64}$/;
const HORA = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function obj(v: unknown, ruta: string): Obj {
  if (!esObjeto(v)) throw new FormaInvalida(ruta);
  return v;
}
function texto(o: Obj, k: string, ruta: string): string {
  const v = o[k];
  if (typeof v !== "string" || v === "") throw new FormaInvalida(`${ruta}.${k}`);
  return v;
}
function textoONulo(o: Obj, k: string, ruta: string): string | null {
  return o[k] === null ? null : texto(o, k, ruta);
}
function forma(o: Obj, k: string, ruta: string, re: RegExp): string {
  const v = texto(o, k, ruta);
  if (!re.test(v)) throw new FormaInvalida(`${ruta}.${k}`);
  return v;
}
function formaONula(o: Obj, k: string, ruta: string, re: RegExp): string | null {
  return o[k] === null ? null : forma(o, k, ruta, re);
}
function entero(o: Obj, k: string, ruta: string): number {
  const v = o[k];
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0)
    throw new FormaInvalida(`${ruta}.${k}`);
  return v;
}
function enteroONulo(o: Obj, k: string, ruta: string): number | null {
  return o[k] === null ? null : entero(o, k, ruta);
}
/** Un booleano que puede faltar (la clave ausente; null no vale). */
function optionalBoolean(o: Obj, k: string, ruta: string): boolean | undefined {
  return Object.hasOwn(o, k) ? booleano(o, k, ruta) : undefined;
}
/** Un entero no negativo que puede faltar (la clave ausente; null no vale). */
function optionalInteger(o: Obj, k: string, ruta: string): number | undefined {
  return Object.hasOwn(o, k) ? entero(o, k, ruta) : undefined;
}
function booleano(o: Obj, k: string, ruta: string): boolean {
  const v = o[k];
  if (typeof v !== "boolean") throw new FormaInvalida(`${ruta}.${k}`);
  return v;
}
function lista<T>(o: Obj, k: string, ruta: string, f: (v: unknown, ruta: string) => T): T[] {
  const v = o[k];
  if (!Array.isArray(v)) throw new FormaInvalida(`${ruta}.${k}`);
  return v.map((x, i) => f(x, `${ruta}.${k}[${String(i)}]`));
}
function textos(o: Obj, k: string, ruta: string): string[] {
  return lista(o, k, ruta, (v, r) => {
    if (typeof v !== "string") throw new FormaInvalida(r);
    return v;
  });
}
function estado(o: Obj, k: string, ruta: string): EstadoRevision {
  const v = o[k];
  if (typeof v !== "string" || !(ESTADOS as readonly string[]).includes(v))
    throw new FormaInvalida(`${ruta}.${k}`);
  return v as EstadoRevision;
}
function registroAprobacion(o: Obj, k: string, ruta: string): RegistroAprobacion {
  const v = o[k];
  if (v !== "act" && v !== "signed_pdf") throw new FormaInvalida(`${ruta}.${k}`);
  return v;
}
/** Uno de los valores de `valores`, y ningún otro. */
function uno<T extends string>(o: Obj, k: string, ruta: string, valores: readonly T[]): T {
  const v = o[k];
  if (typeof v !== "string" || !(valores as readonly string[]).includes(v))
    throw new FormaInvalida(`${ruta}.${k}`);
  return v as T;
}
function exacto<T extends string>(o: Obj, k: string, ruta: string, valor: T): T {
  if (o[k] !== valor) throw new FormaInvalida(`${ruta}.${k}`);
  return valor;
}
const hex = (o: Obj, k: string, ruta: string) => forma(o, k, ruta, HEX64);
const hexONulo = (o: Obj, k: string, ruta: string) => formaONula(o, k, ruta, HEX64);
const hora = (o: Obj, k: string, ruta: string) => forma(o, k, ruta, HORA);
const horaONula = (o: Obj, k: string, ruta: string) => formaONula(o, k, ruta, HORA);

function ejecutor(v: unknown, ruta: string): Ejecutor {
  const o = obj(v, ruta);
  const e: Ejecutor = {};
  for (const k of ["group", "label", "member"] as const) if (k in o) e[k] = texto(o, k, ruta);
  if (Object.keys(e).length === 0) throw new FormaInvalida(ruta);
  return e;
}
/**
 * Quien pidió una revisión (kb/review.pending): como un ejecutor, pero cada campo puede venir nulo, y
 * todos. MAE 0.14.260 contesta siempre `{ "label": null }` (review/reads.rs): no dice quién, aunque
 * su ejemplo (pending.json) traiga una etiqueta. Nulo es «no lo dice», nunca un texto vacío.
 */
function solicitante(v: unknown, ruta: string): Ejecutor {
  const o = obj(v, ruta);
  const e: Ejecutor = {};
  for (const k of ["group", "label", "member"] as const) {
    if (!(k in o)) continue;
    const t = textoONulo(o, k, ruta);
    if (t !== null) e[k] = t;
  }
  return e;
}
function espera(v: unknown, ruta: string): Espera {
  const o = obj(v, ruta);
  const e: Espera = {
    capacity: texto(o, "capacity", ruta),
    performer: ejecutor(o["performer"], `${ruta}.performer`),
    performers: lista(o, "performers", ruta, ejecutor),
  };
  if ("revision_id" in o) e.revision_id = texto(o, "revision_id", ruta);
  return e;
}
const soloEvento = (v: unknown, ruta: string) => ({
  event_id: texto(obj(v, ruta), "event_id", ruta),
});
function pagina(o: Obj, ruta: string): { kb_id: string; next_cursor: string | null } {
  return { kb_id: texto(o, "kb_id", ruta), next_cursor: textoONulo(o, "next_cursor", ruta) };
}

function revision(v: unknown, ruta: string): Revision {
  const o = obj(v, ruta);
  let imported: Importada | null = null;
  if (o["imported"] !== null) {
    const i = obj(o["imported"], `${ruta}.imported`);
    imported = {
      import_event_id: texto(i, "import_event_id", `${ruta}.imported`),
      approved_by_name: texto(i, "approved_by_name", `${ruta}.imported`),
    };
  }
  return {
    revision_id: texto(o, "revision_id", ruta),
    rev: enteroONulo(o, "rev", ruta),
    state: estado(o, "state", ruta),
    request_id: textoONulo(o, "request_id", ruta),
    set_name: textoONulo(o, "set_name", ruta),
    source_sha256: hex(o, "source_sha256", ruta),
    version: texto(o, "version", ruta),
    created_at: hora(o, "created_at", ruta),
    approved_at: horaONula(o, "approved_at", ruta),
    in_force_since: horaONula(o, "in_force_since", ruta),
    ended_at: horaONula(o, "ended_at", ruta),
    reason: textoONulo(o, "reason", ruta),
    rejected_with: textoONulo(o, "rejected_with", ruta),
    replaces: textoONulo(o, "replaces", ruta),
    superseded_by: textoONulo(o, "superseded_by", ruta),
    imported,
    signed_pdf_sha256: hexONulo(o, "signed_pdf_sha256", ruta),
    approval_record: registroAprobacion(o, "approval_record", ruta),
  };
}

function estadoDocumento(v: unknown, ruta: string): EstadoDocumento {
  const o = obj(v, ruta);
  let enRevision: EstadoDocumento["in_review"] = null;
  if (o["in_review"] !== null) {
    const r = `${ruta}.in_review`;
    const e = obj(o["in_review"], r);
    enRevision = {
      request_id: texto(e, "request_id", r),
      revision_id: texto(e, "revision_id", r),
      set_name: textoONulo(e, "set_name", r),
      waiting_for: lista(e, "waiting_for", r, espera),
    };
  }
  let aprobada: EstadoDocumento["approved"] = null;
  if (o["approved"] !== null) {
    const r = `${ruta}.approved`;
    const a = obj(o["approved"], r);
    aprobada = {
      request_id: texto(a, "request_id", r),
      revision_id: texto(a, "revision_id", r),
      rev: entero(a, "rev", r),
      approved_at: hora(a, "approved_at", r),
      waiting_for: uno(a, "waiting_for", r, ESPERAS_APROBADA),
    };
  }
  let enVigor: EstadoDocumento["in_force"] = null;
  if (o["in_force"] !== null) {
    const r = `${ruta}.in_force`;
    const e = obj(o["in_force"], r);
    enVigor = {
      revision_id: texto(e, "revision_id", r),
      rev: entero(e, "rev", r),
      since: hora(e, "since", r),
      approval_record: registroAprobacion(e, "approval_record", r),
      signed_pdf_sha256: hexONulo(e, "signed_pdf_sha256", r),
    };
  }
  return {
    kb_id: texto(o, "kb_id", ruta),
    node_id: texto(o, "node_id", ruta),
    doc_code: textoONulo(o, "doc_code", ruta),
    approval_record: registroAprobacion(o, "approval_record", ruta),
    draft: optionalBoolean(o, "draft", ruta),
    working_version: texto(o, "working_version", ruta),
    in_review: enRevision,
    approved: aprobada,
    in_force: enVigor,
    revisions: lista(o, "revisions", ruta, revision),
    [CAMPO_REVISAR]: optionalInteger(o, CAMPO_REVISAR, ruta),
  };
}

function solicitud(v: unknown, ruta: string): Solicitud {
  const o = obj(v, ruta);
  return {
    request_id: texto(o, "request_id", ruta),
    set_name: textoONulo(o, "set_name", ruta),
    state: estado(o, "state", ruta),
    requested_by: solicitante(o["requested_by"], `${ruta}.requested_by`),
    requested_at: hora(o, "requested_at", ruta),
    reason: textoONulo(o, "reason", ruta),
    in_force_on_approval: booleano(o, "in_force_on_approval", ruta),
    revisions: lista(o, "revisions", ruta, (x, r) => {
      const m = obj(x, r);
      return {
        revision_id: texto(m, "revision_id", r),
        node_id: texto(m, "node_id", r),
        doc_code: textoONulo(m, "doc_code", r),
        state: estado(m, "state", r),
      };
    }),
    waiting_for: lista(o, "waiting_for", ruta, espera),
  };
}

function filaEnVigor(v: unknown, ruta: string): FilaEnVigor {
  const o = obj(v, ruta);
  const f: FilaEnVigor = {
    code: textoONulo(o, "code", ruta),
    title: texto(o, "title", ruta),
    rev: entero(o, "rev", ruta),
    state: estado(o, "state", ruta),
    since: hora(o, "since", ruta),
    approver: textoONulo(o, "approver", ruta),
    publisher: textoONulo(o, "publisher", ruta),
    type: textoONulo(o, "type", ruta),
    marking: textoONulo(o, "marking", ruta),
    node_id: texto(o, "node_id", ruta),
    revision_id: texto(o, "revision_id", ruta),
    imported: booleano(o, "imported", ruta),
    approval_record: registroAprobacion(o, "approval_record", ruta),
    signed_pdf_sha256: hexONulo(o, "signed_pdf_sha256", ruta),
  };
  return f;
}

/** Una entrada de una lista de la política: grupo o miembro (nulos, a quien no es el propietario). */
function entradaPolitica(v: unknown, ruta: string): EntradaPolitica {
  const o = obj(v, ruta);
  const e: EntradaPolitica = {};
  for (const k of ["group", "member"] as const) if (k in o) e[k] = textoONulo(o, k, ruta);
  if ("label" in o) e.label = texto(o, "label", ruta);
  if (!("group" in e) && !("member" in e)) throw new FormaInvalida(ruta);
  return e;
}

function etiquetasDeGrupo(o: Obj, k: string, ruta: string): Record<string, string> {
  const m = obj(o[k], `${ruta}.${k}`);
  const r: Record<string, string> = {};
  for (const g of Object.keys(m)) r[g] = texto(m, g, `${ruta}.${k}`);
  return r;
}

function politica(v: unknown, ruta: string): Politica {
  const o = obj(v, ruta);
  return {
    review_enabled: booleano(o, "review_enabled", ruta),
    in_force_on_approval: booleano(o, "in_force_on_approval", ruta),
    required_acts: textos(o, "required_acts", ruta),
    reviewers: lista(o, "reviewers", ruta, entradaPolitica),
    approvers: lista(o, "approvers", ruta, entradaPolitica),
    ...("draft_readers" in o
      ? { draft_readers: lista(o, "draft_readers", ruta, entradaPolitica) }
      : {}),
    ...("group_labels" in o ? { group_labels: etiquetasDeGrupo(o, "group_labels", ruta) } : {}),
    approval_requires_mfa: booleano(o, "approval_requires_mfa", ruta),
    approval_requires_rendered_pdf: booleano(o, "approval_requires_rendered_pdf", ruta),
    approval_record: registroAprobacion(o, "approval_record", ruta),
    reauth_max_age_secs: enteroONulo(o, "reauth_max_age_secs", ruta),
    attachment_retention_days: enteroONulo(o, "attachment_retention_days", ruta),
    code_prefixes: textos(o, "code_prefixes", ruta),
    ...("forbid_self_approval" in o
      ? { forbid_self_approval: booleano(o, "forbid_self_approval", ruta) }
      : {}),
    ...("classification_key" in o
      ? { classification_key: textoONulo(o, "classification_key", ruta) }
      : {}),
    ...("classification_required" in o
      ? { classification_required: booleano(o, "classification_required", ruta) }
      : {}),
    ...("classification_lowering_acts" in o
      ? { classification_lowering_acts: textos(o, "classification_lowering_acts", ruta) }
      : {}),
    ...("vocabulary_node" in o ? { vocabulary_node: textoONulo(o, "vocabulary_node", ruta) } : {}),
  };
}

function eventos(v: unknown, ruta: string): ResultadosRevision["kb/review.events"] {
  const o = obj(v, ruta);
  const rc = `${ruta}.header`;
  const c = obj(o["header"], rc);
  let head: ResultadosRevision["kb/review.events"]["head"] = null;
  if (o["head"] !== null) {
    const rh = `${ruta}.head`;
    const h = obj(o["head"], rh);
    head = {
      type: exacto(h, "type", rh, "head"),
      canonical: forma(h, "canonical", rh, BASE64),
      sig: forma(h, "sig", rh, BASE64),
    };
  }
  return {
    ...pagina(o, ruta),
    header: {
      type: exacto(c, "type", rc, "header"),
      format: texto(c, "format", rc),
      kb_id: texto(c, "kb_id", rc),
      daemon_key: forma(c, "daemon_key", rc, BASE64),
    },
    events: lista(o, "events", ruta, (x, r) => {
      const e = obj(x, r);
      return {
        type: exacto(e, "type", r, "event"),
        seq: entero(e, "seq", r),
        prev_hash: hex(e, "prev_hash", r),
        canonical: forma(e, "canonical", r, BASE64),
        entry_hash: hex(e, "entry_hash", r),
        sig: forma(e, "sig", r, BASE64),
      };
    }),
    head,
  };
}

function revisionConsultada(v: unknown, ruta: string): RevisionConsultada {
  const o = obj(v, ruta);
  return {
    revision_id: texto(o, "revision_id", ruta),
    doc_code: textoONulo(o, "doc_code", ruta),
    rev: enteroONulo(o, "rev", ruta),
    state: estado(o, "state", ruta),
    approval_record: registroAprobacion(o, "approval_record", ruta),
    acts: lista(o, "acts", ruta, (x, r) => {
      const a = obj(x, r);
      let override: Excepcion | null = null;
      if (a["override"] !== null) {
        const ro = `${r}.override`;
        const x2 = obj(a["override"], ro);
        override = {
          self_approval: textos(x2, "self_approval", ro),
          unknown_authors: textos(x2, "unknown_authors", ro),
          reason: texto(x2, "reason", ro),
        };
      }
      return {
        act: texto(a, "act", r),
        principal: texto(a, "principal", r),
        at: hora(a, "at", r),
        override,
      };
    }),
    attachments: lista(o, "attachments", ruta, (x, r) => {
      const a = obj(x, r);
      let annulled: Anulacion | null = null;
      if (a["annulled"] !== null) {
        const ra = `${r}.annulled`;
        const n = obj(a["annulled"], ra);
        annulled = {
          at: hora(n, "at", ra),
          by: texto(n, "by", ra),
          reason: texto(n, "reason", ra),
        };
      }
      return {
        kind: forma(a, "kind", r, IDENTIFICADOR_MAE),
        sha256: hex(a, "sha256", r),
        size: entero(a, "size", r),
        content_type: texto(a, "content_type", r),
        url: texto(a, "url", r),
        annulled,
      };
    }),
  };
}

/** Cómo se lee el resultado de cada método. */
function revisionPendiente(v: unknown, ruta: string): RevisionPendiente {
  const o = obj(v, ruta);
  return {
    revision_id: texto(o, "revision_id", ruta),
    node_id: texto(o, "node_id", ruta),
    doc_code: textoONulo(o, "doc_code", ruta),
    title: texto(o, "title", ruta),
  };
}
function porQue(v: unknown, ruta: string): PorQue {
  const o = obj(v, ruta);
  const via = uno(o, "via", ruta, ["named", "group"] as const);
  return via === "named"
    ? { via }
    : { via, group: texto(o, "group", ruta), label: textoONulo(o, "label", ruta) };
}
/** Exactamente null (presente): lo de una revisión en una entrada de la solicitud entera. */
function nulo(o: Obj, k: string, ruta: string): null {
  if (o[k] !== null) throw new FormaInvalida(`${ruta}.${k}`);
  return null;
}
/** Una entrada de to_act o de blocked: de una revisión, o de la solicitud entera (con `revisions`). */
function entradaPendiente(o: Obj, ruta: string): EntradaPendiente {
  const comun = {
    kb_id: texto(o, "kb_id", ruta),
    kb_title: texto(o, "kb_title", ruta),
    request_id: texto(o, "request_id", ruta),
    set_name: textoONulo(o, "set_name", ruta),
  };
  const acto = {
    capacity: texto(o, "capacity", ruta),
    method: texto(o, "method", ruta),
    because: porQue(o["because"], `${ruta}.because`),
    requested_at: hora(o, "requested_at", ruta),
  };
  if ("revisions" in o) {
    const revisions = lista(o, "revisions", ruta, revisionPendiente);
    if (revisions.length === 0) throw new FormaInvalida(`${ruta}.revisions`);
    return {
      ...comun,
      revision_id: nulo(o, "revision_id", ruta),
      node_id: nulo(o, "node_id", ruta),
      doc_code: nulo(o, "doc_code", ruta),
      title: nulo(o, "title", ruta),
      revisions,
      ...acto,
    };
  }
  return { ...comun, ...revisionPendiente(o, ruta), ...acto };
}
function paraHacer(v: unknown, ruta: string): ParaHacer {
  const o = obj(v, ruta);
  return { ...entradaPendiente(o, ruta), turn_since: hora(o, "turn_since", ruta) };
}
function bloqueada(v: unknown, ruta: string): Bloqueada {
  const o = obj(v, ruta);
  const reason = texto(o, "reason", ruta);
  const b: Bloqueada = {
    ...entradaPendiente(o, ruta),
    reason,
    acknowledge: textoONulo(o, "acknowledge", ruta),
  };
  if (reason === "awaiting_prior_act" || "awaiting" in o) b.awaiting = textos(o, "awaiting", ruta);
  return b;
}
function quienEspera(v: unknown, ruta: string): QuienEspera {
  const o = obj(v, ruta);
  if ("member" in o) {
    if ("group" in o || "label" in o) throw new FormaInvalida(ruta);
    return { member: textoONulo(o, "member", ruta) };
  }
  return { group: textoONulo(o, "group", ruta), label: textoONulo(o, "label", ruta) };
}
function actoQueFalta(v: unknown, ruta: string): ActoQueFalta {
  const o = obj(v, ruta);
  return {
    capacity: texto(o, "capacity", ruta),
    performers: lista(o, "performers", ruta, quienEspera),
    since: horaONula(o, "since", ruta),
  };
}
function esperaAOtros(v: unknown, ruta: string): EsperaAOtros {
  const o = obj(v, ruta);
  return {
    kb_id: texto(o, "kb_id", ruta),
    kb_title: texto(o, "kb_title", ruta),
    request_id: texto(o, "request_id", ruta),
    set_name: textoONulo(o, "set_name", ruta),
    ...revisionPendiente(o, ruta),
    as: uno(o, "as", ruta, ["requester", "author"] as const),
    requested_at: hora(o, "requested_at", ruta),
    waiting_for: lista(o, "waiting_for", ruta, actoQueFalta),
  };
}
function misPendientes(v: unknown, ruta: string): MisPendientes {
  const o = obj(v, ruta);
  const rt = `${ruta}.totals`;
  const t = obj(o["totals"], rt);
  const rb = `${rt}.blocked_by_reason`;
  const b = obj(t["blocked_by_reason"], rb);
  const porMotivo: Record<string, number> = {};
  for (const k of Object.keys(b)) porMotivo[k] = entero(b, k, rb);
  return {
    kind: uno(o, "kind", ruta, ["person", "agent"] as const),
    to_act: lista(o, "to_act", ruta, paraHacer),
    blocked: lista(o, "blocked", ruta, bloqueada),
    waiting_on_others: lista(o, "waiting_on_others", ruta, esperaAOtros),
    totals: {
      to_act: entero(t, "to_act", rt),
      blocked: entero(t, "blocked", rt),
      waiting_on_others: entero(t, "waiting_on_others", rt),
      blocked_by_reason: porMotivo,
    },
    next_cursor: textoONulo(o, "next_cursor", ruta),
  };
}

const LECTORES: {
  readonly [M in MetodoRevision]: (v: unknown, ruta: string) => ResultadosRevision[M];
} = {
  "kb/review.request": (v, ruta) => {
    const o = obj(v, ruta);
    return {
      request_id: texto(o, "request_id", ruta),
      event_id: texto(o, "event_id", ruta),
      state: exacto(o, "state", ruta, "in_review"),
      revisions: lista(o, "revisions", ruta, (x, r) => {
        const m = obj(x, r);
        return {
          revision_id: texto(m, "revision_id", r),
          node_id: texto(m, "node_id", r),
          rev: enteroONulo(m, "rev", r),
          source_sha256: hex(m, "source_sha256", r),
        };
      }),
    };
  },
  "kb/review.act": (v, ruta) => {
    const o = obj(v, ruta);
    return { event_id: texto(o, "event_id", ruta), at: hora(o, "at", ruta) };
  },
  "kb/review.approve": (v, ruta) => {
    const o = obj(v, ruta);
    return {
      event_id: texto(o, "event_id", ruta),
      revision_state: estado(o, "revision_state", ruta),
      in_force_since: horaONula(o, "in_force_since", ruta),
    };
  },
  "kb/review.reject": soloEvento,
  "kb/review.withdraw": soloEvento,
  "kb/review.attach_rendered_pdf": soloEvento,
  "kb/review.annul_attachment": soloEvento,
  "kb/review.enter_into_force": soloEvento,
  "kb/review.derogate": soloEvento,
  "kb/review.attach_signed_pdf": (v, ruta) => {
    const o = obj(v, ruta);
    return {
      event_id: texto(o, "event_id", ruta),
      in_force_since: horaONula(o, "in_force_since", ruta),
    };
  },
  "kb/review.status": estadoDocumento,
  "kb/review.pending": (v, ruta) => {
    const o = obj(v, ruta);
    return { ...pagina(o, ruta), requests: lista(o, "requests", ruta, solicitud) };
  },
  "kb/review.in_force": (v, ruta) => {
    const o = obj(v, ruta);
    return { ...pagina(o, ruta), rows: lista(o, "rows", ruta, filaEnVigor) };
  },
  "kb/review.events": eventos,
  "kb/review.policy": (v, ruta) => {
    const o = obj(v, ruta);
    const ry = `${ruta}.you`;
    const y = obj(o["you"], ry);
    const k = texto(o, "owner_kind", ruta);
    if (k !== "daemon" && k !== "person") throw new FormaInvalida(`${ruta}.owner_kind`);
    return {
      kb_id: texto(o, "kb_id", ruta),
      owner_kind: k,
      policy: politica(o["policy"], `${ruta}.policy`),
      you: {
        owner: booleano(y, "owner", ry),
        may_set_policy: booleano(y, "may_set_policy", ry),
        capacities: textos(y, "capacities", ry),
      },
    };
  },
  "kb/review.set_policy": (v, ruta) => {
    const o = obj(v, ruta);
    return {
      event_id: textoONulo(o, "event_id", ruta),
      policy: politica(o["policy"], `${ruta}.policy`),
    };
  },
  "kb/review.set_code": (v, ruta) => {
    const o = obj(v, ruta);
    return { event_id: texto(o, "event_id", ruta), doc_code: texto(o, "doc_code", ruta) };
  },
  "kb/review.my_pending": misPendientes,
};

// --- Peticiones y respuestas ---------------------------------------------------------------------

export interface PeticionRevision<M extends MetodoRevision> {
  jsonrpc: "2.0";
  id: number;
  method: M;
  params: ParametrosRevision[M];
}

/**
 * La petición JSON-RPC de `metodo`. Lanza si falta algo que el método exige o el kb_id no vale: eso
 * no se manda (el demonio lo negaría con invalid_params, o el servidor con 400).
 */
export function peticionRevision<M extends MetodoRevision>(
  metodo: M,
  params: ParametrosRevision[M],
  id = 1,
): PeticionRevision<M> {
  const p = params as unknown as Obj;
  for (const k of REQUERIDOS[metodo])
    if (
      p[k] === undefined ||
      p[k] === null ||
      p[k] === "" ||
      (Array.isArray(p[k]) && p[k].length === 0)
    )
      throw new TypeError(`${metodo}: falta ${k}`);
  if (SIN_KB.has(metodo)) {
    // De quien pregunta, en todas sus KB: nada de una KB, y solo limit y cursor.
    for (const k of Object.keys(p))
      if (k !== "limit" && k !== "cursor") throw new TypeError(`${metodo}: no lleva ${k}`);
    if (
      p["limit"] !== undefined &&
      !(Number.isSafeInteger(p["limit"]) && (p["limit"] as number) >= 1)
    )
      throw new TypeError(`${metodo}: limit no vale`);
    if (p["cursor"] !== undefined && (typeof p["cursor"] !== "string" || p["cursor"] === ""))
      throw new TypeError(`${metodo}: cursor no vale`);
  } else if (typeof p["kb_id"] !== "string" || !esKbId(p["kb_id"]))
    throw new TypeError(`${metodo}: kb_id no vale`);
  return rpcRequest(metodo, params, id);
}

/**
 * Una negativa de MAE con su kind: repetirla daría lo mismo, así que tras seguir con un motivo ya no se
 * ofrece «hacerlo igual». Cualquier kind, también uno que no se conoce. No:
 * sin kind (TIPO_DESCONOCIDO: una caída, una respuesta que no se entiende) o un 5xx del servidor; esas
 * se pueden intentar otra vez. Los frenos (esBloqueoSuave) los trata antes quien llama.
 */
export function negativaDelDemonio(e: unknown): e is ErrorRevision {
  return (
    e instanceof ErrorRevision &&
    e.kind !== TIPO_DESCONOCIDO &&
    (e.estado === null || e.estado < 500)
  );
}

/** Una negativa JSON-RPC (un objeto `error`) como ErrorRevision. */
export function errorDe(contexto: string, error: unknown): ErrorRevision {
  const e = esObjeto(error) ? error : {};
  const datos = esObjeto(e["data"]) ? e["data"] : {};
  const codigo = e["code"];
  return new ErrorRevision(contexto, rpcErrorKind(error) ?? TIPO_DESCONOCIDO, {
    codigo: typeof codigo === "number" && Number.isSafeInteger(codigo) ? codigo : null,
    datos,
  });
}

/**
 * El `result` de una respuesta JSON-RPC de `method`, sin mirar su forma: ErrorRevision si es una
 * negativa, FormaInvalida si no es una respuesta.
 */
export function unwrapResponse(response: unknown, method: string): unknown {
  const r = readRpcResponse(response);
  if (r.status === "error") throw errorDe(method, r.error);
  if (r.status === "invalid") throw new FormaInvalida(`${method}${r.at}`);
  return r.result;
}

/**
 * El resultado de una respuesta JSON-RPC de `metodo`: lanza ErrorRevision si es una negativa, y
 * FormaInvalida si no tiene la forma de su método.
 */
export function leerRespuesta<M extends MetodoRevision>(
  metodo: M,
  respuesta: unknown,
): ResultadosRevision[M] {
  return LECTORES[metodo](unwrapResponse(respuesta, metodo), `${metodo}.result`);
}

/** El método de la lectura de una revisión (no es de kb/review.*: va por RUTA_CONSULTA_REVISION). */
const CONSULTA_GET = "kb/query.get";

/**
 * La revisión de una respuesta JSON-RPC de kb/query.get con `revision` (su result.revision): lanza
 * ErrorRevision si es una negativa (unknown_revision, not_member…) y FormaInvalida si no tiene su
 * forma.
 */
export function leerConsultaRevision(respuesta: unknown): RevisionConsultada {
  return leerConsultaRevisionEntera(respuesta).revision;
}

/** Como leerConsultaRevision, y además el resultado entero (el texto congelado: pre-export.ts). */
export function leerConsultaRevisionEntera(respuesta: unknown): {
  revision: RevisionConsultada;
  result: Record<string, unknown>;
} {
  const value = unwrapResponse(respuesta, CONSULTA_GET);
  const ruta = `${CONSULTA_GET}.result`;
  const result = obj(value, ruta);
  return { revision: revisionConsultada(result["revision"], `${ruta}.revision`), result };
}

/**
 * El título congelado de la revisión pedida (result.title de la misma respuesta de kb/query.get); la
 * respuesta de otra revisión es FormaInvalida.
 */
export function leerTituloDeRevision(respuesta: unknown, revision_id: string): string {
  const r = leerConsultaRevision(respuesta);
  if (r.revision_id !== revision_id)
    throw new FormaInvalida(`${CONSULTA_GET}.result.revision.revision_id`);
  const ruta = `${CONSULTA_GET}.result`;
  return texto(obj(obj(respuesta, CONSULTA_GET)["result"], ruta), "title", ruta);
}

/**
 * Lo que contestó la ruta de blobs (`estado` HTTP y su cuerpo): la subida, o ErrorRevision con su
 * kind (blob_hash_mismatch, quota_exceeded… con sus datos, sin error_description).
 */
export function leerSubida(estado: number, cuerpo: unknown): Subida {
  if (estado >= 200 && estado < 300) {
    const o = obj(cuerpo, "subida");
    return {
      sha256: hex(o, "sha256", "subida"),
      size: entero(o, "size", "subida"),
      media_type: texto(o, "media_type", "subida"),
    };
  }
  const o = esObjeto(cuerpo) ? cuerpo : {};
  const k = o["kind"];
  const datos: Obj = {};
  for (const [c, v] of Object.entries(o)) if (c !== "error_description") datos[c] = v;
  throw new ErrorRevision(
    "subida",
    typeof k === "string" && esIdentificadorMae(k) ? k : `http_${String(estado)}`,
    { datos, estado },
  );
}

// --- Por el servidor -----------------------------------------------------------------------------

export type Pedir = (url: string, init: RequestInit) => Promise<Response>;

/** Cómo va toda petición: con la cookie y la cabecera propia (X-Mae-Web: 1), nunca con un token. */
const CABECERAS = { "X-Mae-Web": "1" } as const;

/** Un cuerpo JSON, o undefined si no lo es. */
async function json(r: Response): Promise<unknown> {
  try {
    return JSON.parse(await r.text()) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Un POST por el servidor, como va todo. Con un 401 (la sesión se acabó) se avisa: la página lo dice y
 * da el camino para entrar; quien lo pidió falla como siempre.
 */
async function enviar(
  pedir: Pedir,
  ruta: string,
  cabeceras: Readonly<Record<string, string>>,
  body: string | Uint8Array<ArrayBuffer>,
): Promise<Response> {
  const r = await pedir(ruta, {
    method: "POST",
    headers: { ...CABECERAS, ...cabeceras },
    body,
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
  });
  if (r.status === 401) noteNoSession();
  return r;
}

/**
 * Llama a `metodo` por el servidor. Una negativa del servidor (401 sin sesión, 403, 429, 502…) es
 * un ErrorRevision con kind http_<estado> y su `estado`.
 */
export async function llamarRevision<M extends MetodoRevision>(
  metodo: M,
  params: ParametrosRevision[M],
  pedir: Pedir = (u, i) => fetch(u, i),
): Promise<ResultadosRevision[M]> {
  const cuerpo = await postRpc(
    RUTA_REVISION_SERVIDOR,
    metodo,
    peticionRevision(metodo, params),
    pedir,
  );
  return leerRespuesta(metodo, cuerpo);
}

/**
 * Manda `peticion` (JSON-RPC) a `ruta` por el servidor y devuelve el cuerpo de la respuesta si es de
 * JSON-RPC (un 200, o una negativa con su `error`). Una negativa que no es de JSON-RPC (401 sin
 * sesión, 403, 429, 502…) es un ErrorRevision con kind http_<estado> y su `estado`.
 */
export async function postRpc(
  ruta: string,
  contexto: string,
  peticion: unknown,
  pedir: Pedir,
): Promise<unknown> {
  const r = await enviar(
    pedir,
    ruta,
    { "Content-Type": "application/json" },
    JSON.stringify(peticion),
  );
  const cuerpo = await json(r);
  const rpc = esObjeto(cuerpo) && cuerpo["jsonrpc"] === "2.0";
  if (r.status === 200 || (rpc && "error" in cuerpo)) return cuerpo;
  // Una negativa que no es de JSON-RPC: la del servidor (sin cuerpo) o la del escucha del demonio
  // (un 401 con su kind, si lo trae).
  const k = esObjeto(cuerpo) ? cuerpo["kind"] : undefined;
  throw new ErrorRevision(
    contexto,
    typeof k === "string" && esIdentificadorMae(k)
      ? k
      : r.status === 404
        ? NO_ROUTE
        : `http_${String(r.status)}`,
    { estado: r.status },
  );
}

/**
 * Lee la revisión `revision_id` del nodo `node_id` (kb/query.get con `revision`) por el servidor,
 * con sus adjuntos: de ahí sale la huella del PDF que se aprueba (huellaParaAprobar). Si el demonio
 * contesta otra revisión que la pedida, FormaInvalida: nunca se usa la huella de otra.
 */
export async function llamarConsultaRevision(
  kb_id: string,
  node_id: string,
  revision_id: string,
  pedir: Pedir = (u, i) => fetch(u, i),
): Promise<RevisionConsultada> {
  return (await llamarConsultaRevisionEntera(kb_id, node_id, revision_id, pedir)).revision;
}

/**
 * Como llamarConsultaRevision, con el resultado entero: el texto congelado de la revisión que se pidió
 * (la revisión previa al PDF, pre-export.ts). Si el demonio contesta otra, FormaInvalida.
 */
export async function llamarConsultaRevisionEntera(
  kb_id: string,
  node_id: string,
  revision_id: string,
  pedir: Pedir = (u, i) => fetch(u, i),
): Promise<{ revision: RevisionConsultada; result: Record<string, unknown> }> {
  if (!esKbId(kb_id)) throw new TypeError(`${CONSULTA_GET}: kb_id no vale`);
  if (node_id === "") throw new TypeError(`${CONSULTA_GET}: falta node_id`);
  if (revision_id === "") throw new TypeError(`${CONSULTA_GET}: falta revision`);
  const peticion = rpcRequest(CONSULTA_GET, { kb_id, node_id, revision: revision_id });
  const r = leerConsultaRevisionEntera(
    await postRpc(RUTA_CONSULTA_REVISION, CONSULTA_GET, peticion, pedir),
  );
  if (r.revision.revision_id !== revision_id)
    throw new FormaInvalida(`${CONSULTA_GET}.result.revision.revision_id`);
  return r;
}

/** El título de la revisión `revision_id` del nodo `node_id` (leerTituloDeRevision). */
export async function llamarTituloRevision(
  kb_id: string,
  node_id: string,
  revision_id: string,
  pedir: Pedir = (u, i) => fetch(u, i),
): Promise<string> {
  if (!esKbId(kb_id)) throw new TypeError(`${CONSULTA_GET}: kb_id no vale`);
  if (node_id === "") throw new TypeError(`${CONSULTA_GET}: falta node_id`);
  if (revision_id === "") throw new TypeError(`${CONSULTA_GET}: falta revision`);
  const peticion = rpcRequest(CONSULTA_GET, { kb_id, node_id, revision: revision_id });
  return leerTituloDeRevision(
    await postRpc(RUTA_CONSULTA_REVISION, CONSULTA_GET, peticion, pedir),
    revision_id,
  );
}

/** Content-Digest de `bytes` (RFC 9530, sha-256): lo que el demonio comprueba al recibirlos. */
export async function contentDigest(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  let b = "";
  for (const x of h) b += String.fromCharCode(x);
  return `sha-256=:${btoa(b)}:`;
}

/**
 * Sube un PDF a la KB `kb` por el servidor; lo que devuelve (su sha256) es lo que se une después a
 * la revisión con kb/review.attach_rendered_pdf o kb/review.attach_signed_pdf.
 */
export async function subirPdf(
  kb: string,
  bytes: Uint8Array<ArrayBuffer>,
  pedir: Pedir = (u, i) => fetch(u, i),
): Promise<Subida> {
  if (!esKbId(kb)) throw new TypeError("subirPdf: kb no vale");
  const r = await enviar(
    pedir,
    rutaBlobs(kb),
    { "Content-Type": "application/pdf", "Content-Digest": await contentDigest(bytes) },
    bytes,
  );
  return leerSubida(r.status, await json(r));
}

// --- Lo que se muestra ---------------------------------------------------------------------------

/** La condición que se muestra de una revisión, o de la copia de trabajo de un documento. */
export type Condicion =
  | "borrador"
  | "en_revision"
  | "aprobada"
  | "aprobada_sin_pdf"
  | "en_vigor"
  | "historica"
  | "rechazada"
  | "retirada"
  | "derogada";

/**
 * La condición de una revisión. Una aprobada cuyo registro de aprobación es el PDF firmado y aún no
 * lo tiene: aprobada_sin_pdf (no entra en vigor sin él). Una aprobada que no espera su PDF
 * (bajo «act», o con él ya puesto) y aún no está en vigor (espera a su acto de entrada en vigor, o a
 * que se apruebe el resto de su conjunto): aprobada. superseded (otra la sustituyó): historica.
 */
export function condicionDe(
  r: Pick<Revision, "state"> & {
    approval_record?: RegistroAprobacion;
    signed_pdf_sha256?: string | null;
  },
): Condicion {
  switch (r.state) {
    case "in_review":
      return "en_revision";
    case "approved":
      return r.approval_record === "signed_pdf" && r.signed_pdf_sha256 === null
        ? "aprobada_sin_pdf"
        : "aprobada";
    case "in_force":
      return "en_vigor";
    case "superseded":
      return "historica";
    case "derogated":
      return "derogada";
    case "rejected":
      return "rechazada";
    case "withdrawn":
      return "retirada";
  }
}

/**
 * La condición de la copia de trabajo de un documento (kb/review.status): borrador si cambió desde
 * su última revisión (draft) o no tiene ninguna; si no, la de la revisión más reciente de su
 * versión. Sin draft (quien solo lee la versión publicada): no se dice «borrador» por él; la de la
 * revisión más reciente que ve.
 */
export function condicionDelDocumento(e: EstadoDocumento): Condicion {
  if (e.draft === true) return "borrador";
  if (e.draft === undefined) {
    let reciente: Revision | undefined;
    for (const r of e.revisions)
      if (reciente === undefined || r.created_at >= reciente.created_at) reciente = r;
    return reciente === undefined ? "borrador" : condicionDe(reciente);
  }
  let ultima: Revision | undefined;
  for (const r of e.revisions)
    if (
      r.version === e.working_version &&
      (ultima === undefined || r.created_at >= ultima.created_at)
    )
      ultima = r;
  return ultima === undefined ? "borrador" : condicionDe(ultima);
}
