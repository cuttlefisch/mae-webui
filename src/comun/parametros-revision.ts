// SPDX-License-Identifier: GPL-3.0-or-later
// Los parámetros de cada método de la revisión (kb/review.*) que manda el editor: los mismos para el
// editor (revisiones.ts, ParametrosRevision; una prueba de tipos lo ata) y para el servidor, que no deja
// pasar al demonio ningún otro (pasarela-revisiones.ts). MAE pasa por alto los que no conoce: uno que
// aprenda a leer después no debe llegarle por aquí sin que se mire.

/** Los campos de la política que el propietario cambia desde la app (kb/review.set_policy). */
export const CAMPOS_POLITICA_EDITABLES = [
  "review_enabled",
  "required_acts",
  "in_force_on_approval",
  "approval_requires_rendered_pdf",
  "approval_record",
  "code_prefixes",
  "reviewers",
  "approvers",
] as const;

/** El reconocimiento del bloqueo suave de MAE: quien actúa siendo autor, o sin saberse los autores. */
const RECONOCIMIENTO = [
  "acknowledge_self_approval",
  "acknowledge_unknown_authors",
  "override_reason",
] as const;

/** Una página de una lista de una KB, con su cursor opaco. */
const PAGINA = ["kb_id", "cursor", "limit"] as const;

/** Los parámetros de cada método: exactamente estos (y no todos tienen que ir). */
export const PARAMS_REVISION = {
  "kb/review.request": ["kb_id", "nodes", "set_name", "in_force_on_approval", "reason"],
  "kb/review.act": ["kb_id", "revision_id", "act", "comment", ...RECONOCIMIENTO],
  "kb/review.approve": ["kb_id", "revision_id", "rendered_pdf_sha256", ...RECONOCIMIENTO],
  "kb/review.reject": ["kb_id", "request_id", "revision_id", "reason", ...RECONOCIMIENTO],
  "kb/review.withdraw": ["kb_id", "request_id", "reason"],
  "kb/review.enter_into_force": ["kb_id", "request_id", "effective_at", ...RECONOCIMIENTO],
  "kb/review.derogate": ["kb_id", "node_id", "effective_at", "reason", ...RECONOCIMIENTO],
  "kb/review.attach_signed_pdf": ["kb_id", "revision_id", "blob_sha256"],
  "kb/review.attach_rendered_pdf": ["kb_id", "revision_id", "blob_sha256", "source_sha256"],
  "kb/review.annul_attachment": ["kb_id", "revision_id", "kind", "reason"],
  "kb/review.status": ["kb_id", "node_id"],
  "kb/review.pending": PAGINA,
  "kb/review.in_force": PAGINA,
  "kb/review.events": PAGINA,
  "kb/review.policy": ["kb_id"],
  "kb/review.set_policy": ["kb_id", "reason", ...CAMPOS_POLITICA_EDITABLES],
  "kb/review.set_code": ["kb_id", "node_id", "doc_code"],
  "kb/review.my_pending": ["limit", "cursor"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

/** Un ejecutor de la política, como lo manda el editor (performerOf): un grupo o un miembro. */
const EJECUTOR = ["group", "member"] as const;

/**
 * Las claves de cada elemento de los parámetros que son listas de objetos: exactamente estas, como las
 * de arriba (MAE también pasa por alto las que no conoce dentro). Los valores, los valida MAE.
 */
export const CLAVES_ANIDADAS = {
  "kb/review.request": { nodes: ["node_id", "version"] },
  "kb/review.set_policy": { reviewers: EJECUTOR, approvers: EJECUTOR },
} as const satisfies Partial<
  Record<keyof typeof PARAMS_REVISION, Readonly<Record<string, readonly string[]>>>
>;

/** Las claves de `v` si es un objeto (también un array: sus índices), o ninguna. */
const clavesDe = (v: unknown): string[] =>
  typeof v === "object" && v !== null ? Object.keys(v) : [];

/**
 * Si `params` lleva solo parámetros de `metodo` (uno que no esté en PARAMS_REVISION: ninguno vale), y
 * cada elemento de sus listas de objetos (CLAVES_ANIDADAS), solo sus claves.
 */
export function paramsRevisionValen(
  metodo: string,
  params: Readonly<Record<string, unknown>>,
): boolean {
  const permitidos: readonly string[] | undefined = Object.hasOwn(PARAMS_REVISION, metodo)
    ? PARAMS_REVISION[metodo as keyof typeof PARAMS_REVISION]
    : undefined;
  if (permitidos === undefined || !Object.keys(params).every((k) => permitidos.includes(k)))
    return false;
  const anidadas: Readonly<Record<string, readonly string[]>> = Object.hasOwn(
    CLAVES_ANIDADAS,
    metodo,
  )
    ? CLAVES_ANIDADAS[metodo as keyof typeof CLAVES_ANIDADAS]
    : {};
  for (const [campo, claves] of Object.entries(anidadas)) {
    const v = Object.hasOwn(params, campo) ? params[campo] : undefined;
    if (!Array.isArray(v)) continue;
    for (const e of v) if (!clavesDe(e).every((k) => claves.includes(k))) return false;
  }
  return true;
}
