// SPDX-License-Identifier: GPL-3.0-or-later
// El almacén de documentos aprobados en el editor: lo que muestra cada página a partir de lo que
// contestó el demonio (kb/review.*, leído por revisiones.ts). Sin DOM: solo datos de entrada y de
// salida, para que las páginas (revision.ts) se limiten a pintarlos.
//
// Lo que se ofrece (los botones) es solo una pista: quien decide es el demonio. Una acción que se
// ofrece puede negarse, y la negativa se muestra siempre con su kind (textoDeError).
import {
  condicionDe,
  ErrorRevision,
  FormaInvalida,
  METODO_NO_ENCONTRADO,
  TIPO_DESCONOCIDO,
  type Adjunto,
  type Condicion,
  type Ejecutor,
  type EstadoDocumento,
  type EstadoRevision,
  type EventoExportado,
  type FilaEnVigor,
  type ParametrosRevision,
  type Politica,
  type RevisionConsultada,
  type Solicitud,
  textoDeEjecutor,
} from "./revisiones.ts";
import { waitText } from "./fila-revision.ts";
import type { HistoryAct, RequestProblem, RevisionText } from "./textos-revision.ts";

// --- Las etiquetas ------------------------------------------------------------------------------
// Los textos (condiciones, capacidades, esperas, acciones…) son del catálogo (textos-revision.ts).

/**
 * Quién tiene que actuar: su etiqueta, su grupo o el miembro, en ese orden. Nunca los miembros de un
 * grupo: el demonio no los da.
 */
export function textoEjecutor(e: Ejecutor): string {
  return textoDeEjecutor(e);
}

/** «capacidad: quién», p. ej. «aprobar: quality-approvers» (la de la fila: fila-revision.ts). */
export const textoEspera = waitText;

// --- Las solicitudes pendientes ------------------------------------------------------------------

/** Lo que se puede intentar sobre una solicitud pendiente. */
export type Accion = "revisado" | "aprobar" | "rechazar" | "retirar" | "publicar";

/** Si cada acción pide un motivo (obligatorio) o un comentario (su texto es del catálogo). */
export const ACCIONES: {
  readonly [A in Accion]: { entrada: "motivo" | "comentario" | null };
} = {
  revisado: { entrada: "comentario" },
  aprobar: { entrada: null },
  rechazar: { entrada: "motivo" },
  retirar: { entrada: "motivo" },
  publicar: { entrada: null },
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
 * rechazar (acaba la solicitud entera) y, solo si MAE dice que esa revisión espera una revisión
 * (waiting_for, capacity «review», con su revision_id), revisado. MAE lo calcula de la política del
 * momento: el acto «reviewed» de required_acts y, desde #1325 (ADR-113 enmienda 7), el que pide
 * rebajar la clasificación de esa revisión (reads.rs, waiting_for). Así no depende de la política que
 * la página leyó (puede ser de antes, o no haberse podido leer). Sobre la solicitud: retirar, mientras
 * no esté en vigor.
 */
export function vistaSolicitud(s: Solicitud, t: RevisionText): VistaSolicitud {
  const filas = s.revisions.map((r): FilaSolicitud => {
    const condicion = condicionDe(r);
    const acciones: Accion[] = [];
    if (r.state === "in_review") {
      if (s.waiting_for.some((e) => e.revision_id === r.revision_id && e.capacity === "review"))
        acciones.push("revisado");
      acciones.push("aprobar", "rechazar");
    }
    return {
      revision_id: r.revision_id,
      node_id: r.node_id,
      codigo: r.doc_code,
      condicion,
      etiqueta: t.conditions[condicion],
      espera: s.waiting_for
        .filter((e) => e.revision_id === r.revision_id)
        .map((e) => textoEspera(e, t)),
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
    espera: s.waiting_for.filter((e) => e.revision_id === undefined).map((e) => textoEspera(e, t)),
    // Como MAE al retirar (methods.rs, OPEN_STATES): solo si toda revisión sigue abierta. El estado de la
    // solicitud no basta: MAE 0.14.260 no la cierra al entrar en vigor y la sigue dando «in_review».
    acciones:
      RETIRABLE.has(s.state) && s.revisions.every((r) => RETIRABLE.has(r.state)) ? ["retirar"] : [],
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
  | { metodo: "kb/review.withdraw"; params: ParametrosRevision["kb/review.withdraw"] }
  | { metodo: "kb/review.derogate"; params: ParametrosRevision["kb/review.derogate"] }
  | {
      metodo: "kb/review.enter_into_force";
      params: ParametrosRevision["kb/review.enter_into_force"];
    };

/**
 * El acto de `accion` sobre la solicitud `request_id` (y la revisión `revision_id`, salvo retirar),
 * con el texto que escribió la persona. Rechazar y retirar piden un motivo: sin él (vacío tras quitar
 * los blancos), null, y no se manda. En revisado el comentario es opcional: vacío, no va. Aprobar
 * lleva la huella del PDF de la revisión si se le da (nunca escrita a mano: la de kb/query.get). Al poner
 * en vigor (la solicitud entera), con efecto `ahora`, el momento en que se confirma: nunca otra fecha,
 * como al derogar (derogacionDe); una entrada en vigor con fecha anterior diría que estuvo en vigor
 * antes de aprobarse.
 */
export function actoDe(
  accion: Accion,
  kb_id: string,
  request_id: string,
  revision_id: string | null,
  texto = "",
  /** Al aprobar: la huella del PDF de la revisión que se aprueba (huellaParaAprobar), si lo hay. */
  rendered_pdf_sha256: string | null = null,
  ahora: Date = new Date(),
): ActoPedido | null {
  const motivo = motivoValido(texto);
  if (accion === "retirar") {
    return motivo === null
      ? null
      : { metodo: "kb/review.withdraw", params: { kb_id, request_id, reason: motivo } };
  }
  if (accion === "publicar") {
    return {
      metodo: "kb/review.enter_into_force",
      params: { kb_id, request_id, effective_at: ahora.toISOString() },
    };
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

/**
 * Si una solicitud pendiente puede estar esperando su entrada en vigor: abierta y con toda revisión
 * aprobada. Lo confirma kb/review.status (esperaEntradaEnVigor) de cada documento.
 */
export function todoAprobado(s: Pick<Solicitud, "state" | "revisions">): boolean {
  return (
    RETIRABLE.has(s.state) &&
    s.revisions.length > 0 &&
    s.revisions.every((r) => r.state === "approved")
  );
}

/** Si el documento espera, en la solicitud `request_id`, solo su acto de entrada en vigor. */
export function esperaEntradaEnVigor(
  e: Pick<EstadoDocumento, "approved">,
  request_id: string,
): boolean {
  return e.approved?.request_id === request_id && e.approved.waiting_for === "enter_into_force";
}

// --- El código de un documento ---------------------------------------------------------------------

/**
 * El código escrito (un prefijo de la lista de la KB, un guion y un número, como PRO-2), sin los
 * blancos de los extremos; null si no tiene esa forma o su prefijo no es de la lista. Sin lista, solo
 * la forma. Que el número no esté usado lo dice el demonio (doc_code_taken).
 */
export function codigoValido(texto: string, prefijos: readonly string[]): string | null {
  const m = /^(\S+)-\d+$/.exec(texto.trim());
  if (m === null) return null;
  if (prefijos.length > 0 && !prefijos.includes(m[1] ?? "")) return null;
  return m[0];
}

/** kb/review.set_code del documento `node_id`; null si el código no vale (codigoValido). */
export function codigoDe(
  kb_id: string,
  node_id: string,
  texto: string,
  prefijos: readonly string[],
): ParametrosRevision["kb/review.set_code"] | null {
  const doc_code = codigoValido(texto, prefijos);
  return doc_code === null ? null : { kb_id, node_id, doc_code };
}

/**
 * La derogación del documento `node_id` (kb/review.derogate), con su motivo (obligatorio: sin él,
 * null, y no se manda). Con efecto `ahora`, el momento en que se confirma: nunca otra fecha
 * (una fecha anterior al acto diría que se derogó antes de hacerlo; si se decidió antes, lo dice
 * el motivo). Al volver a mandarla tras un bloqueo suave, se compone otra vez,
 * con la hora de ese momento.
 */
export function derogacionDe(
  kb_id: string,
  node_id: string,
  texto: string,
  ahora: Date,
): Extract<ActoPedido, { metodo: "kb/review.derogate" }> | null {
  const reason = motivoValido(texto);
  return reason === null
    ? null
    : {
        metodo: "kb/review.derogate",
        params: { kb_id, node_id, effective_at: ahora.toISOString(), reason },
      };
}

// --- Los PDF de una revisión ---------------------------------------------------------------------

/** Los dos adjuntos que pone el editor: el PDF de la revisión y el firmado. */
export type TipoAdjuntoEditor = ParametrosRevision["kb/review.annul_attachment"]["kind"];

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
export function textoAprobacion(huella: string | null, t: RevisionText): string {
  return huella === null ? t.page.noPdfToApprove : t.page.approvesPdf(huellaCorta(huella));
}

/** Lo más que sube un PDF: lo mismo que admite el servidor (pasarela-revisiones.ts, MAX_PDF). */
export const MAX_PDF_BYTES = 10 * 1024 * 1024;

/** Por qué no se sube un fichero de `bytes` bytes (vacío, o más de MAX_PDF_BYTES), o null si vale. */
export function errorDePdf(bytes: number, t: RevisionText): string | null {
  if (bytes === 0) return t.page.pdfEmpty;
  if (bytes > MAX_PDF_BYTES) return t.page.pdfTooBig;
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

/** Las negativas que se pueden pasar reconociéndolas (de MAE), y el reconocimiento de cada una. */
export const BLOQUEOS_SUAVES = {
  author_cannot_approve: "acknowledge_self_approval",
  authors_unknown: "acknowledge_unknown_authors",
} as const;
export type BloqueoSuave = keyof typeof BLOQUEOS_SUAVES;

/** Si una negativa se puede pasar reconociéndola, con un motivo. */
export const esBloqueoSuave = (kind: string): kind is BloqueoSuave =>
  Object.hasOwn(BLOQUEOS_SUAVES, kind);

/**
 * Si se ofrece hacerlo igual con un motivo tras un bloqueo suave del acto `a`. No, si la KB tiene
 * encendido forbid_self_approval (MAE #1318): el demonio niega entonces aprobar, revisar y poner en vigor
 * al autor (y sin autores conocidos) aunque se reconozca, y ofrecerlo sería una salida que no lleva a
 * ninguna parte. Derogar se trata igual. Rechazar sigue con la regla suave. Sin la política (no se pudo leer), se ofrece, como
 * antes: el demonio decide de todos modos.
 */
export function excepcionPosible(
  a: Accion | "derogar",
  politica: Pick<Politica, "forbid_self_approval"> | null,
): boolean {
  if (a === "retirar") return false;
  // forbid_self_approval ata los actos que aprueban (ADR-124 D5), nunca rechazar ni derogar: los dos paran
  // un documento, la dirección segura (MAE 676fbfd9, review/acts.rs: author_gate(…, false, …) en los dos).
  if (politica?.forbid_self_approval === true && a !== "rechazar" && a !== "derogar") return false;
  return true;
}

/**
 * Lo que dice la negativa misma, si lo dice: `acknowledgeable` en error.data (MAE #1330):
 * true si el mismo acto con su reconocimiento y un motivo pasa, false si la política lo prohíbe. Un
 * demonio de antes no lo manda: undefined, y se decide por la política (excepcionPosible).
 */
export function reconocibleSegunMae(datos: Readonly<Record<string, unknown>>): boolean | undefined {
  const r = datos["acknowledgeable"];
  return typeof r === "boolean" ? r : undefined;
}

/**
 * Si tras la negativa (su error.data, `datos`) del acto `a` se ofrece hacerlo igual: lo que diga ella
 * (reconocibleSegunMae), y solo si no lo dice, la política, que se lee entonces.
 */
export async function seOfreceExcepcion(
  datos: Readonly<Record<string, unknown>>,
  a: Accion | "derogar",
  leerPolitica: () => Promise<Pick<Politica, "forbid_self_approval"> | null>,
): Promise<boolean> {
  return reconocibleSegunMae(datos) ?? excepcionPosible(a, await leerPolitica());
}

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
  t: RevisionText,
): { ok: true; pedido: ActoPedido } | { ok: false; error: string } {
  if (pedido.metodo === "kb/review.withdraw")
    return { ok: false, error: t.page.withdrawNeedsNoAck };
  const m = motivoValido(motivo);
  if (m === null) return { ok: false, error: t.page.missingReason };
  if (bytesUtf8(m) > MAX_MOTIVO_EXCEPCION_BYTES)
    return { ok: false, error: t.page.overrideTooLong(MAX_MOTIVO_EXCEPCION_BYTES) };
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
    case "kb/review.derogate":
      return {
        ok: true,
        pedido: { metodo: pedido.metodo, params: { ...pedido.params, ...extra } },
      };
    case "kb/review.enter_into_force":
      return {
        ok: true,
        pedido: { metodo: pedido.metodo, params: { ...pedido.params, ...extra } },
      };
  }
}

// --- Huellas abreviadas -------------------------------------------------------------------------

/** Cuántas cifras de una huella se muestran (la entera va en el title). */
export const CIFRAS_HUELLA = 12;

/** Una huella sha-256 abreviada: sus primeras CIFRAS_HUELLA cifras y «…». */
export function huellaCorta(h: string): string {
  return h.length > CIFRAS_HUELLA ? `${h.slice(0, CIFRAS_HUELLA)}…` : h;
}

// --- Pedir la revisión de un conjunto ------------------------------------------------------------

/** Un nodo elegido para la revisión, en la versión que vio quien la pide. */
export interface NodoElegido {
  node_id: string;
  version: string;
}

/** Los topes de kb/review.request (de MAE): más, y el demonio contesta invalid_params. */
export const MAX_NODOS_CONJUNTO = 50;
/** En bytes de UTF-8, no en caracteres (como los cuenta MAE). */
export const MAX_MOTIVO_BYTES = 2048;
export const MAX_NOMBRE_CONJUNTO_BYTES = 200;

/** Los bytes de `t` en UTF-8. */
export const bytesUtf8 = (t: string): number => new TextEncoder().encode(t).length;

export type PedidoConjunto =
  | { ok: true; params: ParametrosRevision["kb/review.request"] }
  /** `problema`: por qué no, para decirlo en el idioma de la interfaz (textos-revision.ts). */
  | { ok: false; problema: RequestProblem };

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
  if (nodos.length === 0) return { ok: false, problema: "no_documents" };
  if (nodos.length > MAX_NODOS_CONJUNTO) return { ok: false, problema: "too_many" };
  const vistos = new Set<string>();
  for (const n of nodos) {
    if (n.node_id === "" || n.version === "") return { ok: false, problema: "missing_version" };
    if (vistos.has(n.node_id)) return { ok: false, problema: "repeated" };
    vistos.add(n.node_id);
  }
  const motivo = motivoValido(reason);
  if (motivo === null) return { ok: false, problema: "no_reason" };
  if (bytesUtf8(motivo) > MAX_MOTIVO_BYTES) return { ok: false, problema: "reason_too_long" };
  const nombre = set_name.trim();
  if (bytesUtf8(nombre) > MAX_NOMBRE_CONJUNTO_BYTES)
    return { ok: false, problema: "name_too_long" };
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

/** Un error como se muestra: su texto y lo que va en <code> (el kind, o dónde falló). */
export interface TextoError {
  texto: string;
  codigo: string;
}

/**
 * El texto de cualquier error de una llamada: una negativa por su kind (uno que no se conoce, con un
 * texto genérico que lo nombra; agent_forbidden, con el buzón `contacto` si se da); una respuesta con otra forma, con su ruta; otro error (la red), con
 * su mensaje.
 */
export function textoDeError(e: unknown, t: RevisionText, contacto?: string): TextoError {
  if (e instanceof ErrorRevision) {
    // Una clave aún sin confirmar como de una persona: a quién pedirlo (el buzón, si se sabe).
    if (e.kind === "agent_forbidden")
      return { texto: t.page.agentForbidden(contacto), codigo: e.kind };
    // Un método que este MAE no tiene (JSON-RPC -32601, sin data.kind): no es una negativa, es que aún
    // no lo ofrece (MAE 0.14.260 no sirve kb/review.in_force, aunque su ejemplo lo traiga).
    if (e.kind === TIPO_DESCONOCIDO && e.codigo === METODO_NO_ENCONTRADO)
      return { texto: t.page.notOffered, codigo: String(METODO_NO_ENCONTRADO) };
    const texto = Object.hasOwn(t.page.errors, e.kind) ? t.page.errors[e.kind] : undefined;
    return { texto: texto ?? t.page.errorUnknown(e.kind), codigo: e.kind };
  }
  if (e instanceof FormaInvalida) return { texto: t.page.badShape, codigo: e.ruta };
  return {
    texto: t.page.noServer,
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
  /** La clasificación registrada al aprobar (`marking`; MAE #1325, desde 0.14.341), o null. */
  clasificacion: string | null;
}

/** Una fila de la lista maestra por documento, en el orden en que llegaron. */
export function filasListaMaestra(rows: readonly FilaEnVigor[], t: RevisionText): FilaMaestra[] {
  return rows.map((r) => {
    const aprobador = r.approver ?? SIN_VALOR;
    return {
      node_id: r.node_id,
      revision_id: r.revision_id,
      codigo: r.code ?? t.page.noCode,
      titulo: r.title,
      rev: String(r.rev),
      estado: t.conditions[condicionDe(r)],
      desde: r.since,
      aprobadoPor: r.imported ? t.inForce.imported(aprobador) : aprobador,
      registro: t.inForce.records[r.approval_record],
      huella: r.signed_pdf_sha256 ?? SIN_VALOR,
      clasificacion: r.marking,
    };
  });
}

/** Si la lista lleva la columna de la clasificación: solo si alguna fila la tiene. */
const conClasificacion = (filas: readonly FilaMaestra[]): boolean =>
  filas.some((f) => f.clasificacion !== null);

/**
 * Las columnas de la lista maestra (textos-revision.ts, inForce.columns) y, si alguna fila tiene
 * clasificación, la suya al final.
 */
export function columnasListaMaestra(
  filas: readonly FilaMaestra[],
  t: RevisionText,
): readonly string[] {
  return conClasificacion(filas)
    ? [...t.inForce.columns, t.inForce.classification]
    : t.inForce.columns;
}

/** Los valores de cada fila de la lista maestra, en el orden de columnasListaMaestra. */
export function celdasListaMaestra(filas: readonly FilaMaestra[]): string[][] {
  const con = conClasificacion(filas);
  return filas.map((f) => [
    f.codigo,
    f.titulo,
    f.rev,
    f.estado,
    f.desde,
    f.aprobadoPor,
    f.registro,
    f.huella,
    ...(con ? [f.clasificacion ?? SIN_VALOR] : []),
  ]);
}

/** La lista maestra en CSV: la cabecera y una línea por documento. */
export function csvListaMaestra(filas: readonly FilaMaestra[], t: RevisionText): string {
  return csv([columnasListaMaestra(filas, t), ...celdasListaMaestra(filas)]);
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

/**
 * Lo que se añade al nombre de un acto hecho pasando el bloqueo suave (su `override`): quien actuó era
 * autor (self_approval), o no se sabía quiénes eran los autores (unknown_authors).
 */
export function marcaDeExcepcion(override: unknown, t: RevisionText): string {
  if (!esObj(override)) return "";
  const marcas: string[] = [];
  if (Array.isArray(override["self_approval"]) && override["self_approval"].length > 0)
    marcas.push(t.history.selfApproval);
  if (Array.isArray(override["unknown_authors"]) && override["unknown_authors"].length > 0)
    marcas.push(t.history.unknownAuthors);
  return marcas.length === 0 ? "" : ` (${marcas.join(", ")})`;
}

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

/** El nombre de un acto de la historia; uno que no se conoce, tal cual. */
function nombreDeActo(clave: string, t: RevisionText): string {
  return Object.hasOwn(t.history.acts, clave) ? t.history.acts[clave as HistoryAct] : clave;
}

/** Una línea de la cadena ya leída: su número, su evento y su payload ({} si no es un objeto). */
interface EventoLeido {
  seq: number;
  ev: Obj;
  payload: Obj;
}

/**
 * Las líneas de la cadena que se leen (su evento, su kind y su hora), en el orden de la cadena, y
 * cuántas no.
 */
function leerCadena(eventos: readonly EventoExportado[]): {
  leidos: EventoLeido[];
  omitidos: number;
} {
  let omitidos = 0;
  const leidos: EventoLeido[] = [];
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
  return { leidos, omitidos };
}

/**
 * La fila de un evento. Su objeto es la revisión sobre la que actúa, o las de su solicitud; vacío si
 * no nombra ninguna (quien llama pone entonces otra cosa).
 */
function filaDeEvento({ seq, ev, payload }: EventoLeido, t: RevisionText): FilaHistoria {
  const kind = textoDe(ev, "kind") ?? "";
  const acto = textoDe(payload, "act");
  const clave = kind === "act" && acto !== null ? `act:${acto}` : kind;
  const actor = ev["actor"];
  const principal = esObj(actor) ? textoDe(actor, "principal") : null;
  let objeto = textoDe(payload, "revision_id");
  if (objeto === null && Array.isArray(payload["revisions"]))
    objeto = (payload["revisions"] as unknown[])
      .map((r) => (esObj(r) ? textoDe(r, "revision_id") : null))
      .filter((r) => r !== null)
      .join(", ");
  return {
    seq,
    hora: textoDe(ev, "at") ?? "",
    acto: `${nombreDeActo(clave, t)}${marcaDeExcepcion(payload["override"], t)}`,
    quien: principal ?? SIN_VALOR,
    objeto: objeto ?? "",
    detalle:
      kind === "authorship_attested"
        ? [
            textoDe(payload, "author") === null
              ? null
              : t.history.author(String(textoDe(payload, "author"))),
            textoDe(payload, "commit") === null
              ? null
              : t.history.commit(String(textoDe(payload, "commit"))),
          ]
            .filter((x) => x !== null)
            .join(", ")
        : [
            textoDe(payload, "reason") ?? textoDe(payload, "comment"),
            esObj(payload["override"]) ? textoDe(payload["override"], "reason") : null,
            kind === "derogate" && textoDe(payload, "effective_at") !== null
              ? t.history.effective(String(textoDe(payload, "effective_at")))
              : null,
          ]
            .filter((x) => x !== null && x !== "")
            .join(" — "),
  };
}

/**
 * Los eventos de la solicitud `request_id`, en el orden de la cadena: los que la nombran
 * (payload.request_id) y los que actúan sobre una de sus revisiones (payload.revision_id, de las que
 * nombra su evento «request»).
 */
export function historiaDeSolicitud(
  eventos: readonly EventoExportado[],
  request_id: string,
  t: RevisionText,
): HistoriaSolicitud {
  const { leidos, omitidos } = leerCadena(eventos);

  const revisiones = new Set<string>();
  // Los nodos de la solicitud: la autoría atestiguada de cada uno (authorship_attested) es de su
  // historia, aunque el evento no nombre la solicitud.
  // Cada nodo, con el evento que lo nombró primero (el de la solicitud): ahí va su fila «sin autor
  // atestiguado» si ningún authorship_attested lo nombra.
  const nodos = new Map<string, { seq: number; hora: string }>();
  for (const { seq, ev, payload } of leidos) {
    if (payload["request_id"] !== request_id || !Array.isArray(payload["revisions"])) continue;
    for (const r of payload["revisions"] as unknown[]) {
      if (esObj(r) && typeof r["revision_id"] === "string") revisiones.add(r["revision_id"]);
      if (esObj(r) && typeof r["node_id"] === "string" && !nodos.has(r["node_id"]))
        nodos.set(r["node_id"], { seq, hora: textoDe(ev, "at") ?? "" });
    }
  }
  const atestiguados = new Set<string>();

  const filas: FilaHistoria[] = [];
  for (const leido of leidos) {
    const { ev, payload } = leido;
    const revision = textoDe(payload, "revision_id");
    const atestiguada = textoDe(ev, "kind") === "authorship_attested";
    const nodo = textoDe(payload, "node_id");
    if (
      atestiguada
        ? nodo === null || !nodos.has(nodo)
        : payload["request_id"] !== request_id && (revision === null || !revisiones.has(revision))
    )
      continue;
    if (atestiguada && nodo !== null && textoDe(payload, "author") !== null) atestiguados.add(nodo);
    const fila = filaDeEvento(leido, t);
    filas.push({
      ...fila,
      objeto: atestiguada ? (nodo ?? request_id) : fila.objeto || request_id,
    });
  }
  // Un nodo de la solicitud sin autoría atestiguada lo dice con una fila, tras la del evento que lo
  // nombró: quien comprueba la historia antes de aprobar ve la falta, no una celda vacía. La cadena
  // se lee desde el principio, así que si se leyó la solicitud se leyó también lo atestiguado antes.
  for (const [nodo, donde] of nodos) {
    if (atestiguados.has(nodo)) continue;
    filas.push({
      seq: donde.seq,
      hora: donde.hora,
      acto: t.history.noAttestedAuthor,
      quien: SIN_VALOR,
      objeto: nodo,
      detalle: t.history.noAttestedAuthorDetail,
    });
  }
  filas.sort((a, b) => a.seq - b.seq);
  return { filas, omitidos };
}

/**
 * El registro entero de la KB: una fila por cada evento que se lee, en el orden de la cadena. Sin las
 * filas «sin autor atestiguado», que son de una solicitud.
 */
export function registroDeLaKb(
  eventos: readonly EventoExportado[],
  t: RevisionText,
): HistoriaSolicitud {
  const { leidos, omitidos } = leerCadena(eventos);
  const filas = leidos.map((leido) => {
    const fila = filaDeEvento(leido, t);
    const { payload } = leido;
    return {
      ...fila,
      objeto:
        fila.objeto || textoDe(payload, "request_id") || textoDe(payload, "node_id") || SIN_VALOR,
    };
  });
  return { filas, omitidos };
}

/** Los valores de un evento de la historia, en el orden de COLUMNAS_HISTORIA. */
export function celdasHistoria(f: FilaHistoria): string[] {
  return [f.hora, f.acto, f.quien, f.objeto, f.detalle];
}

/** La historia de una solicitud, o el registro entero, en CSV: la cabecera y una línea por evento. */
export function csvHistoria(filas: readonly FilaHistoria[], t: RevisionText): string {
  return csv([t.history.columns, ...filas.map(celdasHistoria)]);
}
