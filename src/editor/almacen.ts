// SPDX-License-Identifier: GPL-3.0-or-later
// El almacén de documentos aprobados en el editor: lo que muestra cada página a partir de lo que
// contestó el demonio (kb/review.*, leído por revisiones.ts). Sin DOM: solo datos de entrada y de
// salida, para que las páginas (revision.ts) se limiten a pintarlos.
//
// Lo que se ofrece (los botones) es solo una pista: quien decide es el demonio. Una acción que se
// ofrece puede negarse, y la negativa se muestra siempre con su kind (textoDeError).
import {
  condicionDe,
  condicionDelDocumento,
  ErrorRevision,
  FormaInvalida,
  type Adjunto,
  type Condicion,
  type Ejecutor,
  type Espera,
  type EsperaAprobada,
  type EstadoDocumento,
  type EstadoRevision,
  type EventoExportado,
  type FilaEnVigor,
  type ParametrosRevision,
  type Politica,
  type RegistroAprobacion,
  type RevisionConsultada,
  type Solicitud,
} from "./revisiones.ts";

// --- Las etiquetas -------------------------------------------------------------------------------

/** El texto de cada condición (condicionDe, condicionDelDocumento). */
export const ETIQUETAS_CONDICION: { readonly [C in Condicion]: string } = {
  borrador: "Borrador",
  en_revision: "En revisión",
  aprobada: "Aprobada",
  aprobada_sin_pdf: "Aprobada, sin el PDF firmado",
  en_vigor: "En vigor",
  historica: "Histórica",
  rechazada: "Rechazada",
  retirada: "Retirada",
  derogada: "Derogada",
};

/** Las capacidades que se conocen; otra se muestra tal cual. */
export const CAPACIDADES: ReadonlyMap<string, string> = new Map([
  ["approve", "aprobar"],
  ["review", "revisar"],
]);

/**
 * Quién tiene que actuar: su etiqueta, su grupo o el miembro, en ese orden. Nunca los miembros de un
 * grupo: el demonio no los da.
 */
export function textoEjecutor(e: Ejecutor): string {
  return e.label ?? e.group ?? e.member ?? "";
}

/** «capacidad: quién», p. ej. «aprobar: quality-approvers». */
export function textoEspera(e: Espera): string {
  // Todos los que pueden (MAE PR-5), «o» entre ellos; sin la lista, el de siempre.
  const quienes = (e.performers.length > 0 ? e.performers : [e.performer]).map(textoEjecutor);
  return `${CAPACIDADES.get(e.capacity) ?? e.capacity}: ${quienes.join(" o ")}`;
}

/** A qué espera una revisión aprobada para entrar en vigor (EstadoDocumento.approved.waiting_for). */
export const ESPERAS_APROBADA_TEXTO: { readonly [E in EsperaAprobada]: string } = {
  set: "a que se apruebe el resto del conjunto",
  signed_pdf: "a su PDF firmado",
  enter_into_force: "a su entrada en vigor",
};

// --- Las solicitudes pendientes ------------------------------------------------------------------

/** Lo que se puede intentar sobre una solicitud pendiente. */
export type Accion = "revisado" | "aprobar" | "rechazar" | "retirar";

/** Cómo se presenta cada acción: su texto y si pide un motivo (obligatorio) o un comentario. */
export const ACCIONES: {
  readonly [A in Accion]: { texto: string; entrada: "motivo" | "comentario" | null };
} = {
  revisado: { texto: "Revisado", entrada: "comentario" },
  aprobar: { texto: "Aprobar", entrada: null },
  rechazar: { texto: "Rechazar", entrada: "motivo" },
  retirar: { texto: "Retirar", entrada: "motivo" },
};

/** Una revisión de una solicitud, como se muestra. */
export interface FilaSolicitud {
  revision_id: string;
  node_id: string;
  /** El código del documento, o null si aún no tiene. */
  codigo: string | null;
  condicion: Condicion;
  etiqueta: string;
  /** A qué espera esta revisión: «capacidad: quién». */
  espera: string[];
  /** Lo que se ofrece sobre esta revisión: revisado, aprobar, rechazar. */
  acciones: Accion[];
  /** Lo que se ofrece sobre sus PDF: adjuntar el de la revisión, subir el firmado, anular uno. */
  adjuntos: AccionAdjunto[];
}

export interface VistaSolicitud {
  request_id: string;
  conjunto: string | null;
  solicitante: string;
  solicitada: string;
  motivo: string | null;
  filas: FilaSolicitud[];
  /** Lo que espera la solicitud entera (las esperas sin revision_id). */
  espera: string[];
  /** Lo que se ofrece sobre la solicitud entera: retirar. */
  acciones: Accion[];
}

/**
 * Lo que se puede intentar sobre los PDF de una revisión: adjuntar el PDF de la revisión (el que se
 * hizo de su fuente congelada, lo que se aprueba), subir el PDF firmado, anular uno de los dos.
 */
export type AccionAdjunto = "pdf_revision" | "pdf_firmado" | "anular";

/** El texto de cada acción sobre los PDF. */
export const ACCIONES_ADJUNTO: { readonly [A in AccionAdjunto]: string } = {
  pdf_revision: "Adjuntar el PDF de la revisión",
  pdf_firmado: "Subir el PDF firmado",
  anular: "Anular un adjunto",
};

/**
 * Qué se ofrece sobre los PDF de una revisión, por su estado: en revisión, adjuntar el PDF de la
 * revisión; aprobada, subir el firmado; en las dos, anular uno puesto por error.
 */
export function adjuntosDe(estado: EstadoRevision): AccionAdjunto[] {
  if (estado === "in_review") return ["pdf_revision", "anular"];
  if (estado === "approved") return ["pdf_firmado", "anular"];
  return [];
}

/** Los estados en que una solicitud aún puede retirarse: antes de entrar en vigor. */
const RETIRABLE: ReadonlySet<EstadoRevision> = new Set(["in_review", "approved"]);

/**
 * Lo que muestra una solicitud pendiente y lo que ofrece. Sobre cada revisión en revisión: aprobar,
 * rechazar (acaba la solicitud entera) y, solo si la política de la KB pide el acto «reviewed»,
 * revisado (sin política conocida, no se ofrece). Sobre la solicitud: retirar, mientras no esté en
 * vigor.
 */
export function vistaSolicitud(s: Solicitud, politica: Politica | null): VistaSolicitud {
  const conRevisado = politica?.required_acts.includes("reviewed") === true;
  const filas = s.revisions.map((r): FilaSolicitud => {
    const condicion = condicionDe(r);
    const acciones: Accion[] = [];
    if (r.state === "in_review") {
      if (conRevisado) acciones.push("revisado");
      acciones.push("aprobar", "rechazar");
    }
    return {
      revision_id: r.revision_id,
      node_id: r.node_id,
      codigo: r.doc_code,
      condicion,
      etiqueta: ETIQUETAS_CONDICION[condicion],
      espera: s.waiting_for.filter((e) => e.revision_id === r.revision_id).map(textoEspera),
      acciones,
      adjuntos: adjuntosDe(r.state),
    };
  });
  return {
    request_id: s.request_id,
    conjunto: s.set_name,
    solicitante: textoEjecutor(s.requested_by),
    solicitada: s.requested_at,
    motivo: s.reason,
    filas,
    espera: s.waiting_for.filter((e) => e.revision_id === undefined).map(textoEspera),
    acciones: RETIRABLE.has(s.state) ? ["retirar"] : [],
  };
}

/**
 * Las solicitudes de una página más, tras las que ya había. Una que ya estaba (la lista cambió entre
 * página y página) no se repite: vale la de la página nueva, en su sitio de antes.
 */
export function unirPendientes(
  antes: readonly Solicitud[],
  nuevas: readonly Solicitud[],
): Solicitud[] {
  const porId = new Map(nuevas.map((s) => [s.request_id, s]));
  const r = antes.map((s) => porId.get(s.request_id) ?? s);
  const vistas = new Set(antes.map((s) => s.request_id));
  for (const s of nuevas) if (!vistas.has(s.request_id)) r.push(s);
  return r;
}

/** Un texto obligatorio (un motivo): sin los blancos de los extremos, o null si queda vacío. */
export function motivoValido(texto: string): string | null {
  const t = texto.trim();
  return t === "" ? null : t;
}

/** Un acto pedido: el método y sus parámetros, listos para llamarRevision. */
export type ActoPedido =
  | { metodo: "kb/review.act"; params: ParametrosRevision["kb/review.act"] }
  | { metodo: "kb/review.approve"; params: ParametrosRevision["kb/review.approve"] }
  | { metodo: "kb/review.reject"; params: ParametrosRevision["kb/review.reject"] }
  | { metodo: "kb/review.withdraw"; params: ParametrosRevision["kb/review.withdraw"] };

/**
 * El acto de `accion` sobre la solicitud `request_id` (y la revisión `revision_id`, salvo retirar),
 * con el texto que escribió la persona. Rechazar y retirar piden un motivo: sin él (vacío tras quitar
 * los blancos), null, y no se manda. En revisado el comentario es opcional: vacío, no va. Aprobar
 * lleva la huella del PDF de la revisión si se le da (nunca escrita a mano: la de kb/query.get).
 */
export function actoDe(
  accion: Accion,
  kb_id: string,
  request_id: string,
  revision_id: string | null,
  texto = "",
  /** Al aprobar: la huella del PDF de la revisión que se aprueba (huellaParaAprobar), si lo hay. */
  rendered_pdf_sha256: string | null = null,
): ActoPedido | null {
  const motivo = motivoValido(texto);
  if (accion === "retirar") {
    return motivo === null
      ? null
      : { metodo: "kb/review.withdraw", params: { kb_id, request_id, reason: motivo } };
  }
  if (revision_id === null) return null;
  switch (accion) {
    case "aprobar":
      return {
        metodo: "kb/review.approve",
        params: {
          kb_id,
          revision_id,
          ...(rendered_pdf_sha256 === null ? {} : { rendered_pdf_sha256 }),
        },
      };
    case "rechazar":
      return motivo === null
        ? null
        : {
            metodo: "kb/review.reject",
            params: { kb_id, request_id, revision_id, reason: motivo },
          };
    case "revisado":
      return {
        metodo: "kb/review.act",
        params: {
          kb_id,
          revision_id,
          act: "reviewed",
          ...(motivo === null ? {} : { comment: motivo }),
        },
      };
  }
}

// --- Los PDF de una revisión ---------------------------------------------------------------------

/** Los dos adjuntos que pone el editor: el PDF de la revisión y el firmado. */
export type TipoAdjuntoEditor = ParametrosRevision["kb/review.annul_attachment"]["kind"];

/** Cómo se nombra cada uno (en el selector de «Anular un adjunto»). */
export const TIPOS_ADJUNTO: { readonly [K in TipoAdjuntoEditor]: string } = {
  rendered_pdf: "PDF de la revisión",
  signed_pdf: "PDF firmado",
};

/**
 * El adjunto vigente de tipo `kind`: el más reciente (los adjuntos llegan en el orden en que se
 * subieron) que no está anulado; null si no hay ninguno.
 */
export function adjuntoVigente(attachments: readonly Adjunto[], kind: string): Adjunto | null {
  for (let i = attachments.length - 1; i >= 0; i--) {
    const a = attachments[i];
    if (a !== undefined && a.kind === kind && a.annulled === null) return a;
  }
  return null;
}

/**
 * La huella que lleva la aprobación (rendered_pdf_sha256): la del PDF de la revisión vigente, o null
 * si no tiene (y se aprueba sin ella: si la política la pide, el demonio lo niega).
 */
export function huellaParaAprobar(r: Pick<RevisionConsultada, "attachments">): string | null {
  return adjuntoVigente(r.attachments, "rendered_pdf")?.sha256 ?? null;
}

/** Lo que dice la confirmación de «Aprobar»: qué PDF se aprueba, o que no hay ninguno. */
export function textoAprobacion(huella: string | null): string {
  return huella === null
    ? "La revisión no tiene PDF adjunto: se aprueba sin él."
    : `Se aprueba el PDF ${huellaCorta(huella)}`;
}

/** Lo más que sube un PDF: lo mismo que admite el servidor (pasarela-revisiones.ts, MAX_PDF). */
export const MAX_PDF_BYTES = 10 * 1024 * 1024;

/** Por qué no se sube un fichero de `bytes` bytes (vacío, o más de MAX_PDF_BYTES), o null si vale. */
export function errorDePdf(bytes: number): string | null {
  if (bytes === 0) return "El fichero está vacío.";
  if (bytes > MAX_PDF_BYTES) return "El PDF pasa de 10 MiB: no se sube.";
  return null;
}

/**
 * El source_sha256 de la revisión `revision_id` en el estado de su documento (kb/review.status): la
 * fuente congelada que se declara al adjuntar su PDF. null si la revisión no está ahí.
 */
export function fuenteDeRevision(e: EstadoDocumento, revision_id: string): string | null {
  return e.revisions.find((r) => r.revision_id === revision_id)?.source_sha256 ?? null;
}

/**
 * La anulación del adjunto `kind` de la revisión `revision_id`, con su motivo (obligatorio): sin él
 * (vacío tras quitar los blancos), null, y no se manda.
 */
export function anulacionDe(
  kb_id: string,
  revision_id: string,
  kind: TipoAdjuntoEditor,
  texto: string,
): ParametrosRevision["kb/review.annul_attachment"] | null {
  const reason = motivoValido(texto);
  return reason === null ? null : { kb_id, revision_id, kind, reason };
}

// --- El bloqueo suave: actuar siendo autor, o sin autores conocidos --------------------------------

/** Las negativas que se pueden pasar reconociéndolas (MAE PR-5), y el reconocimiento de cada una. */
export const BLOQUEOS_SUAVES = {
  author_cannot_approve: "acknowledge_self_approval",
  authors_unknown: "acknowledge_unknown_authors",
} as const;
export type BloqueoSuave = keyof typeof BLOQUEOS_SUAVES;

/** Si una negativa se puede pasar reconociéndola, con un motivo. */
export const esBloqueoSuave = (kind: string): kind is BloqueoSuave =>
  Object.hasOwn(BLOQUEOS_SUAVES, kind);

/** Lo que se dice antes de pasar cada bloqueo: qué pasa y que queda registrado. */
export const AVISOS_BLOQUEO: { readonly [B in BloqueoSuave]: string } = {
  author_cannot_approve:
    "Eres autor de alguna revisión de este conjunto. Puedes hacerlo igual si dices por qué: " +
    "quedará registrado como autoaprobación.",
  authors_unknown:
    "No se sabe quién escribió alguna revisión de este conjunto. Puedes hacerlo igual si dices por " +
    "qué: quedará registrado.",
};

/** El motivo de una excepción: como mucho 2048 bytes de UTF-8 (MAE). */
export const MAX_MOTIVO_EXCEPCION_BYTES = 2048;

/**
 * El mismo acto, con los bloqueos `bloqueos` reconocidos y su motivo. Retirar no se reconoce (es del
 * que pidió, siempre). Sin motivo, o con uno demasiado largo, un error y no se manda.
 */
export function conReconocimiento(
  pedido: ActoPedido,
  bloqueos: ReadonlySet<BloqueoSuave>,
  motivo: string,
): { ok: true; pedido: ActoPedido } | { ok: false; error: string } {
  if (pedido.metodo === "kb/review.withdraw")
    return { ok: false, error: "Retirar no necesita reconocer nada." };
  const m = motivoValido(motivo);
  if (m === null) return { ok: false, error: "Falta el motivo." };
  if (bytesUtf8(m) > MAX_MOTIVO_EXCEPCION_BYTES)
    return {
      ok: false,
      error: `El motivo es demasiado largo (${String(MAX_MOTIVO_EXCEPCION_BYTES)} bytes).`,
    };
  const extra = {
    ...(bloqueos.has("author_cannot_approve") ? { acknowledge_self_approval: true as const } : {}),
    ...(bloqueos.has("authors_unknown") ? { acknowledge_unknown_authors: true as const } : {}),
    override_reason: m,
  };
  switch (pedido.metodo) {
    case "kb/review.act":
      return {
        ok: true,
        pedido: { metodo: pedido.metodo, params: { ...pedido.params, ...extra } },
      };
    case "kb/review.approve":
      return {
        ok: true,
        pedido: { metodo: pedido.metodo, params: { ...pedido.params, ...extra } },
      };
    case "kb/review.reject":
      return {
        ok: true,
        pedido: { metodo: pedido.metodo, params: { ...pedido.params, ...extra } },
      };
  }
}

// --- La tira del estado de un documento ----------------------------------------------------------

/** Cuántas cifras de una huella se muestran (la entera va en el title). */
export const CIFRAS_HUELLA = 12;

/** Una huella sha-256 abreviada: sus primeras CIFRAS_HUELLA cifras y «…». */
export function huellaCorta(h: string): string {
  return h.length > CIFRAS_HUELLA ? `${h.slice(0, CIFRAS_HUELLA)}…` : h;
}

export interface VistaEstado {
  codigo: string | null;
  condicion: Condicion;
  etiqueta: string;
  /** A qué espera la revisión aprobada para entrar en vigor (texto), o null si no hay una. */
  esperaAprobada: string | null;
  /** A qué espera la revisión en revisión: «capacidad: quién». */
  esperaRevision: string[];
  /** La revisión en vigor, o null si no hay. */
  enVigor: {
    rev: number;
    desde: string;
    /** La huella del PDF firmado, abreviada y entera (para el title); null sin PDF. */
    pdfCorto: string | null;
    pdf: string | null;
  } | null;
  /** Si va «Subir el PDF firmado»: la aprobada espera su PDF firmado. */
  subirPdf: boolean;
}

/** Lo que muestra la tira del estado de un documento (kb/review.status). */
export function vistaEstado(e: EstadoDocumento): VistaEstado {
  const condicion = condicionDelDocumento(e);
  const v = e.in_force;
  return {
    codigo: e.doc_code,
    condicion,
    etiqueta: ETIQUETAS_CONDICION[condicion],
    esperaAprobada: e.approved === null ? null : ESPERAS_APROBADA_TEXTO[e.approved.waiting_for],
    esperaRevision: e.in_review === null ? [] : e.in_review.waiting_for.map(textoEspera),
    enVigor:
      v === null
        ? null
        : {
            rev: v.rev,
            desde: v.since,
            pdfCorto: v.signed_pdf_sha256 === null ? null : huellaCorta(v.signed_pdf_sha256),
            pdf: v.signed_pdf_sha256,
          },
    subirPdf: e.approved?.waiting_for === "signed_pdf",
  };
}

// --- Pedir la revisión de un conjunto ------------------------------------------------------------

/** Un nodo elegido para la revisión, en la versión que vio quien la pide. */
export interface NodoElegido {
  node_id: string;
  version: string;
}

/** Los topes de kb/review.request (MAE, PR-4): más, y el demonio contesta invalid_params. */
export const MAX_NODOS_CONJUNTO = 50;
/** En bytes de UTF-8, no en caracteres (como los cuenta MAE). */
export const MAX_MOTIVO_BYTES = 2048;
export const MAX_NOMBRE_CONJUNTO_BYTES = 200;

/** Los bytes de `t` en UTF-8. */
export const bytesUtf8 = (t: string): number => new TextEncoder().encode(t).length;

export type PedidoConjunto =
  { ok: true; params: ParametrosRevision["kb/review.request"] } | { ok: false; error: string };

/**
 * Los parámetros de kb/review.request para los nodos `nodos` (en su orden), con el nombre del conjunto
 * (opcional: vacío, no va) y el motivo (obligatorio). in_force_on_approval no va nunca: lo decide la
 * política de la KB. Sin nodos, con más de MAX_NODOS_CONJUNTO, con un nodo repetido, sin motivo o
 * pasado un tope de bytes, un error y no se pide.
 */
export function pedidoDeConjunto(
  kb_id: string,
  nodos: readonly NodoElegido[],
  set_name: string,
  reason: string,
): PedidoConjunto {
  if (nodos.length === 0) return { ok: false, error: "Elige al menos un documento." };
  if (nodos.length > MAX_NODOS_CONJUNTO)
    return {
      ok: false,
      error: `Como mucho ${String(MAX_NODOS_CONJUNTO)} documentos por solicitud.`,
    };
  const vistos = new Set<string>();
  for (const n of nodos) {
    if (n.node_id === "" || n.version === "")
      return { ok: false, error: "Falta el nodo o su versión." };
    if (vistos.has(n.node_id)) return { ok: false, error: "Un documento está dos veces." };
    vistos.add(n.node_id);
  }
  const motivo = motivoValido(reason);
  if (motivo === null) return { ok: false, error: "Falta el motivo." };
  if (bytesUtf8(motivo) > MAX_MOTIVO_BYTES)
    return {
      ok: false,
      error: `El motivo es demasiado largo (${String(MAX_MOTIVO_BYTES)} bytes).`,
    };
  const nombre = set_name.trim();
  if (bytesUtf8(nombre) > MAX_NOMBRE_CONJUNTO_BYTES)
    return {
      ok: false,
      error: `El nombre del conjunto es demasiado largo (${String(MAX_NOMBRE_CONJUNTO_BYTES)} bytes).`,
    };
  return {
    ok: true,
    params: {
      kb_id,
      nodes: nodos.map((n) => ({ node_id: n.node_id, version: n.version })),
      ...(nombre === "" ? {} : { set_name: nombre }),
      reason: motivo,
    },
  };
}

// --- Los errores ---------------------------------------------------------------------------------

/** El texto de cada negativa de ADR-113 (TIPOS_ERROR). */
export const TEXTOS_ERROR: ReadonlyMap<string, string> = new Map([
  ["invalid_params", "La petición no es válida."],
  ["not_member", "No eres miembro de esta KB."],
  ["role_forbidden", "Tu papel en esta KB no permite hacerlo."],
  ["review_not_enabled", "La revisión no está activada en esta KB."],
  ["e2e_unsupported", "La revisión solo funciona en las KB sin cifrar."],
  ["node_not_in_kb", "Ese documento no está en esta KB."],
  ["unknown_request", "Esa solicitud no existe en esta KB."],
  ["unknown_revision", "Esa revisión no existe en esta KB."],
  ["stale_version", "El documento ha cambiado desde la versión que viste."],
  ["invalid_transition", "La revisión ya no está en un estado que lo admita."],
  ["set_incomplete", "Antes hay que aprobar todo el conjunto."],
  ["doc_code_taken", "Ese código ya lo tiene otro documento."],
  ["not_reviewer", "No estás en la lista de revisores de esta KB."],
  ["not_approver", "No estás en la lista de aprobadores de esta KB."],
  ["author_cannot_approve", "Quien es autor de una revisión no puede actuar sobre ella."],
  ["authors_unknown", "No se sabe quiénes son los autores de esta revisión."],
  ["agent_forbidden", "Un agente no puede actuar en una revisión."],
  ["performer_not_person", "Quien actúa tiene que ser una persona vinculada."],
  ["performer_not_satisfied", "Este acto le toca a un grupo al que no perteneces."],
  ["act_out_of_order", "Falta un acto anterior."],
  ["vocabulary_violation", "Un valor del documento no está en el vocabulario aprobado."],
  ["mfa_required", "Este acto pide haber entrado con un segundo factor."],
  ["reauthentication_required", "Este acto pide haber entrado hace poco."],
  [
    "second_factor_unconfigured",
    "No hay segundo factor configurado: los actos controlados no se pueden hacer.",
  ],
  ["rendered_pdf_required", "Para aprobar hace falta el PDF de la revisión, adjunto."],
  ["signed_pdf_required", "Falta el PDF firmado de alguna revisión."],
  ["rendered_pdf_mismatch", "Ese no es el PDF generado de esta revisión."],
  ["source_mismatch", "Ese no es el texto congelado de esta revisión."],
  ["attachment_exists", "Esta revisión ya tiene ese adjunto."],
  ["attachment_type", "Ese fichero no es del tipo que pide el adjunto."],
  ["blob_missing", "Ese fichero no está subido a esta KB."],
  ["controlled_copy_mismatch", "La copia oficial no corresponde al PDF de esta revisión."],
  ["retention_below_floor", "El plazo de conservación es menor que el mínimo."],
  ["retention_not_elapsed", "Aún no ha pasado el plazo de conservación."],
  ["agents_not_assessed", "Los agentes no pueden escribir en una KB con revisión."],
  ["quota_exceeded", "El fichero pasa del tamaño máximo."],
  ["tenant_quota_exceeded", "No queda espacio de almacenamiento."],
  ["blob_hash_mismatch", "Lo que llegó no coincide con su huella."],
  ["import_overlap", "El documento ya tiene una revisión posterior a la importada."],
  ["manifest_mismatch", "Un fichero no coincide con su línea del manifiesto."],
]);

/** Las negativas del servidor sin kind del demonio (ErrorRevision con kind http_<estado>). */
export const TEXTOS_HTTP: ReadonlyMap<string, string> = new Map([
  ["http_401", "No hay sesión: vuelve a entrar."],
  ["http_403", "El servidor no deja hacerlo desde aquí."],
  ["http_429", "Demasiadas peticiones: espera un momento."],
  ["http_502", "El demonio no contestó bien."],
]);

/** Un error como se muestra: su texto y lo que va en <code> (el kind, o dónde falló). */
export interface TextoError {
  texto: string;
  codigo: string;
}

/**
 * El texto de cualquier error de una llamada: una negativa por su kind (uno que no se conoce, con un
 * texto genérico que lo nombra); una respuesta con otra forma, con su ruta; otro error (la red), con
 * su mensaje.
 */
export function textoDeError(e: unknown): TextoError {
  if (e instanceof ErrorRevision) {
    const t = TEXTOS_ERROR.get(e.kind) ?? TEXTOS_HTTP.get(e.kind);
    return { texto: t ?? `No se pudo hacer (${e.kind}).`, codigo: e.kind };
  }
  if (e instanceof FormaInvalida)
    return { texto: "La respuesta del demonio no tiene la forma esperada.", codigo: e.ruta };
  return {
    texto: "No se pudo hablar con el servidor.",
    codigo: e instanceof Error ? e.message : String(e),
  };
}

// --- Los ficheros CSV ----------------------------------------------------------------------------

/**
 * Lo que abre una fórmula en una hoja de cálculo (inyección en CSV, OWASP): un campo que empieza por
 * uno de ellos lleva delante una comilla simple, y se lee como texto.
 */
const INICIO_FORMULA = /^[=+\-@\t\r]/;
/** Lo que obliga a entrecomillar un campo (RFC 4180). */
const PIDE_COMILLAS = /[",\r\n]/;

/**
 * Un campo de CSV: con «'» delante si empieza como una fórmula; entre comillas dobles si tiene una
 * coma, una comilla o un salto de línea, con sus comillas duplicadas.
 */
export function campoCsv(v: string): string {
  const s = INICIO_FORMULA.test(v) ? `'${v}` : v;
  return PIDE_COMILLAS.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/** Un CSV (RFC 4180): una línea por fila, cada una acabada en CRLF. Sin BOM: lo pone la descarga. */
export function csv(filas: readonly (readonly string[])[]): string {
  return filas.map((f) => `${f.map(campoCsv).join(",")}\r\n`).join("");
}

/**
 * El nombre del fichero que se descarga: `prefijo-id.csv`, con lo que no sea una letra ASCII, una
 * cifra, «.», «_» o «-» cambiado por «_» (el id viene de la URL o de lo que escribió la persona).
 */
export function nombreCsv(prefijo: string, id: string): string {
  return `${prefijo}-${id.replace(/[^A-Za-z0-9._-]/g, "_")}.csv`;
}

/** Cuántas páginas se leen, como mucho, para completar una lista (la maestra, la cadena). */
export const MAX_PAGINAS = 50;

// --- La lista maestra: los documentos en vigor ------- ---------------------------------------------

/** Lo que va donde no hay valor (sin aprobador, sin PDF firmado). */
export const SIN_VALOR = "—";

/** Cómo se registró la aprobación. */
export const REGISTROS_APROBACION: { readonly [R in RegistroAprobacion]: string } = {
  act: "acto en el sistema",
  signed_pdf: "PDF firmado",
};

/** Las columnas de la lista maestra, en la tabla y en el CSV. */
export const COLUMNAS_LISTA_MAESTRA = [
  "Código",
  "Título",
  "Revisión",
  "Estado",
  "En vigor desde",
  "Aprobado por",
  "Registro de aprobación",
  "Huella del PDF firmado (SHA-256)",
] as const;

/** Un documento de la lista maestra, como se muestra (todo texto, en el orden de las columnas). */
export interface FilaMaestra {
  node_id: string;
  revision_id: string;
  codigo: string;
  titulo: string;
  rev: string;
  estado: string;
  /** Desde cuándo está en vigor: la hora del demonio, tal cual (RFC 3339, UTC). */
  desde: string;
  /** El aprobador (su etiqueta, o el nombre declarado si se importó, con «(importada)»). */
  aprobadoPor: string;
  registro: string;
  /** La huella entera del PDF firmado, o SIN_VALOR. */
  huella: string;
}

/** Una fila de la lista maestra por documento, en el orden en que llegaron. */
export function filasListaMaestra(rows: readonly FilaEnVigor[]): FilaMaestra[] {
  return rows.map((r) => {
    const aprobador = r.approver ?? SIN_VALOR;
    return {
      node_id: r.node_id,
      revision_id: r.revision_id,
      codigo: r.code ?? "sin código",
      titulo: r.title,
      rev: String(r.rev),
      estado: ETIQUETAS_CONDICION[condicionDe(r)],
      desde: r.since,
      aprobadoPor: r.imported ? `${aprobador} (importada)` : aprobador,
      registro: REGISTROS_APROBACION[r.approval_record],
      huella: r.signed_pdf_sha256 ?? SIN_VALOR,
    };
  });
}

/** Los valores de una fila de la lista maestra, en el orden de COLUMNAS_LISTA_MAESTRA. */
export function celdasListaMaestra(f: FilaMaestra): string[] {
  return [f.codigo, f.titulo, f.rev, f.estado, f.desde, f.aprobadoPor, f.registro, f.huella];
}

/** La lista maestra en CSV: la cabecera y una línea por documento. */
export function csvListaMaestra(filas: readonly FilaMaestra[]): string {
  return csv([COLUMNAS_LISTA_MAESTRA, ...filas.map(celdasListaMaestra)]);
}

/**
 * Las filas de una página más de la lista maestra, tras las que ya había: un documento que ya estaba
 * (la lista cambió entre página y página) no se repite: vale su fila nueva, en su sitio de antes.
 */
export function unirEnVigor(
  antes: readonly FilaEnVigor[],
  nuevas: readonly FilaEnVigor[],
): FilaEnVigor[] {
  const porNodo = new Map(nuevas.map((f) => [f.node_id, f]));
  const r = antes.map((f) => porNodo.get(f.node_id) ?? f);
  const vistos = new Set(antes.map((f) => f.node_id));
  for (const f of nuevas)
    if (!vistos.has(f.node_id)) {
      vistos.add(f.node_id);
      r.push(f);
    }
  return r;
}

// --- La historia de una solicitud (kb/review.events) ----------------------------------------------

type Obj = Record<string, unknown>;
const esObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const textoDe = (o: Obj, k: string): string | null => {
  const v = o[k];
  return typeof v === "string" ? v : null;
};

/**
 * El evento de una línea de la cadena: sus bytes RFC 8785 (base64 en `canonical`), leídos como JSON.
 * null si no son base64, UTF-8 o un objeto JSON.
 */
export function eventoDeLinea(e: EventoExportado): Obj | null {
  try {
    const bin = atob(e.canonical);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const v: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return esObj(v) ? v : null;
  } catch {
    return null;
  }
}

/** Los actos que se conocen (kind del evento, o «act» y su acto); otro se muestra tal cual. */
export const ACTOS_HISTORIA: ReadonlyMap<string, string> = new Map([
  ["request", "Solicitud"],
  ["act:reviewed", "Revisado"],
  ["approve", "Aprobación"],
  ["reject", "Rechazo"],
  ["withdraw", "Retirada"],
  ["enter_into_force", "Entrada en vigor"],
  ["attach_rendered_pdf", "PDF de la revisión"],
  ["attach_signed_pdf", "PDF firmado"],
  ["annul_attachment", "Adjunto anulado"],
  ["authorship_attested", "Autoría atestiguada por el operador"],
]);

/**
 * Lo que se añade al nombre de un acto hecho pasando el bloqueo suave (su `override`): quien actuó era
 * autor (self_approval), o no se sabía quiénes eran los autores (unknown_authors).
 */
export function marcaDeExcepcion(override: unknown): string {
  if (!esObj(override)) return "";
  const marcas: string[] = [];
  if (Array.isArray(override["self_approval"]) && override["self_approval"].length > 0)
    marcas.push("autoaprobación");
  if (Array.isArray(override["unknown_authors"]) && override["unknown_authors"].length > 0)
    marcas.push("autores no establecidos");
  return marcas.length === 0 ? "" : ` (${marcas.join(", ")})`;
}

/** Las columnas de la historia de una solicitud, en la tabla y en el CSV. */
export const COLUMNAS_HISTORIA = [
  "Hora (UTC)",
  "Acto",
  "Quién",
  "Revisión u objeto",
  "Detalle",
] as const;

/** Un evento de la historia de una solicitud, como se muestra. */
export interface FilaHistoria {
  /** Su número en la cadena. */
  seq: number;
  /** La hora del evento, tal cual la escribió el demonio (RFC 3339, UTC). */
  hora: string;
  acto: string;
  /** El principal de quien actuó, tal cual viene (el demonio no da nombres). */
  quien: string;
  /** La revisión sobre la que se actuó (o las de la solicitud, o la solicitud). */
  objeto: string;
  /** El motivo o el comentario, tal cual; vacío si no lo hay. */
  detalle: string;
}

export interface HistoriaSolicitud {
  filas: FilaHistoria[];
  /**
   * Las líneas de la cadena que no se pudieron leer (ni su evento, ni su hora o su kind): no se sabe
   * si eran de la solicitud, y no se muestran.
   */
  omitidos: number;
}

/**
 * Los eventos de la solicitud `request_id`, en el orden de la cadena: los que la nombran
 * (payload.request_id) y los que actúan sobre una de sus revisiones (payload.revision_id, de las que
 * nombra su evento «request»).
 */
export function historiaDeSolicitud(
  eventos: readonly EventoExportado[],
  request_id: string,
): HistoriaSolicitud {
  let omitidos = 0;
  const leidos: { seq: number; ev: Obj; payload: Obj }[] = [];
  for (const e of eventos) {
    const ev = eventoDeLinea(e);
    if (ev === null || textoDe(ev, "kind") === null || textoDe(ev, "at") === null) {
      omitidos++;
      continue;
    }
    const p = ev["payload"];
    leidos.push({ seq: e.seq, ev, payload: esObj(p) ? p : {} });
  }
  leidos.sort((a, b) => a.seq - b.seq);

  const revisiones = new Set<string>();
  // Los nodos de la solicitud: la autoría atestiguada de cada uno (authorship_attested) es de su
  // historia, aunque el evento no nombre la solicitud.
  const nodos = new Set<string>();
  for (const { payload } of leidos) {
    if (payload["request_id"] !== request_id || !Array.isArray(payload["revisions"])) continue;
    for (const r of payload["revisions"] as unknown[]) {
      if (esObj(r) && typeof r["revision_id"] === "string") revisiones.add(r["revision_id"]);
      if (esObj(r) && typeof r["node_id"] === "string") nodos.add(r["node_id"]);
    }
  }

  const filas: FilaHistoria[] = [];
  for (const { seq, ev, payload } of leidos) {
    const revision = textoDe(payload, "revision_id");
    const kind = textoDe(ev, "kind") ?? "";
    const atestiguada = kind === "authorship_attested";
    const nodo = textoDe(payload, "node_id");
    if (
      atestiguada
        ? nodo === null || !nodos.has(nodo)
        : payload["request_id"] !== request_id && (revision === null || !revisiones.has(revision))
    )
      continue;
    const acto = textoDe(payload, "act");
    const clave = kind === "act" && acto !== null ? `act:${acto}` : kind;
    const actor = ev["actor"];
    const principal = esObj(actor) ? textoDe(actor, "principal") : null;
    let objeto = revision;
    if (objeto === null && Array.isArray(payload["revisions"]))
      objeto = (payload["revisions"] as unknown[])
        .map((r) => (esObj(r) ? textoDe(r, "revision_id") : null))
        .filter((r) => r !== null)
        .join(", ");
    filas.push({
      seq,
      hora: textoDe(ev, "at") ?? "",
      acto: `${ACTOS_HISTORIA.get(clave) ?? clave}${marcaDeExcepcion(payload["override"])}`,
      quien: principal ?? SIN_VALOR,
      objeto: atestiguada
        ? (nodo ?? request_id)
        : objeto === null || objeto === ""
          ? request_id
          : objeto,
      detalle: atestiguada
        ? [
            textoDe(payload, "author") === null
              ? null
              : `autor ${String(textoDe(payload, "author"))}`,
            textoDe(payload, "commit") === null
              ? null
              : `commit ${String(textoDe(payload, "commit"))}`,
          ]
            .filter((x) => x !== null)
            .join(", ")
        : [
            textoDe(payload, "reason") ?? textoDe(payload, "comment"),
            esObj(payload["override"]) ? textoDe(payload["override"], "reason") : null,
          ]
            .filter((x) => x !== null && x !== "")
            .join(" — "),
    });
  }
  return { filas, omitidos };
}

/** Los valores de un evento de la historia, en el orden de COLUMNAS_HISTORIA. */
export function celdasHistoria(f: FilaHistoria): string[] {
  return [f.hora, f.acto, f.quien, f.objeto, f.detalle];
}

/** La historia de una solicitud en CSV: la cabecera y una línea por evento. */
export function csvHistoria(filas: readonly FilaHistoria[]): string {
  return csv([COLUMNAS_HISTORIA, ...filas.map(celdasHistoria)]);
}
