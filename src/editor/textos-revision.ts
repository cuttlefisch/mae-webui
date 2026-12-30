// SPDX-License-Identifier: GPL-3.0-or-later
// Los textos de la revisión de documentos, en los dos idiomas de la interfaz (un catálogo por área; el
// inglés, por omisión): la fila de su estado en la página, «Pedir la revisión» y la página de las
// revisiones (revision-vista.ts, almacen.ts). El inglés tiene el tipo del español: no se puede
// olvidar un texto en uno de los dos.
import type { PreExportReason } from "./pre-export.ts";
import type { Accion, AccionAdjunto, BloqueoSuave } from "./almacen.ts";
import type { Language } from "./idioma.ts";
import type { PerformerKind, PolicyProblem } from "./politica-revision.ts";
import type { Condicion, EsperaAprobada, Politica, RegistroAprobacion } from "./revisiones.ts";

/** Why a request can't be sent, before asking MAE (almacen.ts pedidoDeConjunto, by its reason code). */
export type RequestProblem =
  | "no_documents"
  | "too_many"
  | "missing_version"
  | "repeated"
  | "no_reason"
  | "reason_too_long"
  | "name_too_long";

/** The two attachments the editor puts on a revision. */
export type AttachmentKind = "rendered_pdf" | "signed_pdf";

/** The events of a request's history that have a name (the event kind, or «act:» and its act). */
export type HistoryAct =
  | "request"
  | "act:reviewed"
  | "approve"
  | "reject"
  | "withdraw"
  | "enter_into_force"
  | "attach_rendered_pdf"
  | "attach_signed_pdf"
  | "annul_attachment"
  | "authorship_attested"
  | "derogate";

export interface RevisionText {
  /** The language of dates and numbers (a BCP 47 tag). */
  locale: string;
  /** Each condition of a document, in words. */
  conditions: Readonly<Record<Condicion, string>>;
  /** The capacities MAE knows; another one is shown as it comes. */
  capacities: Readonly<Record<string, string>>;
  /** Between the people who can act («or»). */
  or: string;
  /** What an approved revision waits for before it is in force. */
  approvedWaits: Readonly<Record<EsperaAprobada, string>>;
  row: {
    /** «Review: PRO-1 · Draft». */
    review: (code: string | null, condition: string) => string;
    /** «A version in review: approve: quality-approvers». */
    inReview: (waits: readonly string[]) => string;
    /** «Revision 2 approved: waiting for its signed PDF». */
    approved: (rev: number, wait: string) => string;
    /** «Check: a note it depends on has changed (2)». */
    needsReview: (n: number) => string;
    seeAll: string;
  };
  request: {
    button: string;
    title: string;
    intro: string;
    documentsLabel: string;
    setName: string;
    setNameHelp: string;
    reason: string;
    reasonHelp: string;
    send: string;
    cancel: string;
    sending: string;
    sent: string;
    problems: Readonly<Record<RequestProblem, string>>;
    /** MAE's refusals a request can meet, by kind. */
    refusals: Readonly<Record<string, string>>;
    /** Any other refusal: its kind goes in <code>. */
    refusedAs: string;
  };

  /** The reviews page (revision-vista.ts). */
  page: {
    title: string;
    pending: string;
    more: string;
    noPending: string;
    unnamedSet: string;
    requestedBy: string;
    date: string;
    waitsFor: string;
    noCode: string;
    /** The link to a revision's frozen text, on each pending row. */
    readRevision: string;
    /** Before putting a request into force, and its optional date. */
    enterIntoForceNote: string;
    /** A document's code (kb/review.set_code), for the KB's owner. */
    setCode: string;
    codeLabel: string;
    codeHelp: (prefixes: string) => string;
    badCode: string;
    columns: { code: string; status: string; waitsFor: string; actions: string; pdf: string };
    /** The text of each act on a request, and of each action on the PDFs. */
    actions: Readonly<Record<Accion, string>>;
    attachmentActions: Readonly<Record<AccionAdjunto, string>>;
    attachmentKinds: Readonly<Record<AttachmentKind, string>>;
    attachment: string;
    /** «Approve: PRO-1». */
    on: (action: string, item: string) => string;
    /** «Confirm: Approve PRO-1». */
    confirm: (action: string, item: string) => string;
    /** «Approve anyway: PRO-1». */
    anyway: (action: string, item: string) => string;
    /** The KB forbids self-approval outright (MAE forbid_self_approval): no way to do it anyway. */
    selfApprovalForbidden: string;
    /** «Done: Approve PRO-1.». */
    done: (what: string) => string;
    reading: string;
    uploading: string;
    reasonRequired: string;
    commentOptional: string;
    overrideReason: string;
    missingReason: string;
    sourceNotDeclarable: string;
    /** The check of the frozen text before its PDF is attached (pre-export.ts). */
    preExport: {
      checking: string;
      clean: string;
      blocked: string;
      warnings: string;
      failed: string;
      title: string;
      line: (n: number) => string;
      fail: string;
      warn: string;
      /** Why, for each finding (pre-export.ts, lint.ts). */
      reason: (r: PreExportReason) => string;
      /** Added when it couldn't be checked: then it only warns. */
      unchecked: Record<"pages" | "attachments", string>;
    };
    /** What the approval confirmation says about the PDF. */
    noPdfToApprove: string;
    approvesPdf: (shortHash: string) => string;
    pdfEmpty: string;
    pdfTooBig: string;
    withdrawNeedsNoAck: string;
    overrideTooLong: (maxBytes: number) => string;
    /** Before overriding a soft block. */
    blockWarnings: Readonly<Record<BloqueoSuave, string>>;
    /** MAE's refusals (ADR-113), by kind, and the server's own (http_<status>). */
    errors: Readonly<Record<string, string>>;
    /** A refusal of a kind that is not known: the kind goes in <code>. */
    errorUnknown: (kind: string) => string;
    /**
     * agent_forbidden: the key isn't confirmed as a person's yet; whom to ask (IT, at `contact`, the
     * MAE_WEB_CONTACTO_ACCESO mailbox, if known). Only if they approve or attach the signed PDF (MAE
     * checks the key before the approver list); never as if they could confirm it themselves.
     */
    agentForbidden: (contact?: string) => string;
    /** The link after reauthentication_required or mfa_required (step-up.ts). */
    confirmIdentity: string;
    badShape: string;
    /** El MAE de ahora no tiene ese método (JSON-RPC -32601). */
    notOffered: string;
    noServer: string;
  };
  inForce: {
    heading: string;
    downloadCsv: string;
    downloadCsvLabel: string;
    print: string;
    printLabel: string;
    moreLabel: string;
    none: string;
    tooManyPages: (max: number) => string;
    /** The columns of the master list, in the table and in the CSV. */
    columns: readonly [string, string, string, string, string, string, string, string];
    /** The extra column, only when a document has a classification value (MAE #1325). */
    classification: string;
    /** An approver who came with an imported document. */
    imported: (approver: string) => string;
    records: Readonly<Record<RegistroAprobacion, string>>;
    /** The column of the row's actions: in the table only, never in the CSV or the print. */
    actionsColumn: string;
    /** Repeal a document in force (kb/review.derogate). */
    derogate: string;
    /** What the confirmation says it repeals: its code, its revision and its title. */
    derogateWhat: (code: string, rev: string, title: string) => string;
    /** Effective now: the reason says if it was decided earlier. */
    derogateNow: string;
  };
  history: {
    heading: string;
    /** The field's label: empty asks for the KB's whole record. */
    requestOptional: string;
    view: string;
    downloadCsvLabel: string;
    none: string;
    /** The whole record, with no events. */
    wholeNone: string;
    unreadable: (n: number) => string;
    partial: (maxPages: number) => string;
    /** The columns of the history, in the table and in the CSV. */
    columns: readonly [string, string, string, string, string];
    acts: Readonly<Record<HistoryAct, string>>;
    selfApproval: string;
    unknownAuthors: string;
    author: (who: string) => string;
    commit: (hash: string) => string;
    /** When a repeal takes effect. */
    effective: (at: string) => string;
    /** A document of the request that no authorship_attested event names. */
    noAttestedAuthor: string;
    noAttestedAuthorDetail: string;
  };
  /** The KB's review policy, for its owner (politica-vista.ts, politica-revision.ts). */
  policy: {
    heading: string;
    /** The button that reads the policy (only on demand: each read is logged as an act). */
    show: string;
    change: string;
    downloadCsvLabel: string;
    printLabel: string;
    /** The permission declaration's columns, in the table and in the CSV. */
    columns: readonly [string, string, string];
    sections: { reviews: string; approves: string; readsDrafts: string; settings: string };
    kb: string;
    /** Each field of the policy, by its name in MAE. */
    fields: Readonly<Record<keyof Politica, string>>;
    performerKinds: Readonly<Record<PerformerKind, string>>;
    acts: { reviewed: string; approved: string };
    yes: string;
    no: string;
    daemonDefault: string;
    seconds: (n: number) => string;
    days: (n: number) => string;
    /** The switch for «reviewed» among the required acts. */
    reviewedRequired: string;
    /** Why approval_requires_mfa is shown but can't be changed here. */
    mfaNote: string;
    addReviewer: string;
    addApprover: string;
    kind: string;
    value: string;
    remove: string;
    /** «Remove: Group: quality-approvers». */
    removeLabel: (who: string) => string;
    prefixesHelp: string;
    reason: (maxBytes: number) => string;
    reviewChanges: string;
    confirmIntro: string;
    /** «Approvers: Group: a → Group: b». */
    changeLine: (field: string, before: string, after: string) => string;
    save: string;
    back: string;
    saving: string;
    /** Saved, with the event that records it. */
    saved: (eventId: string) => string;
    savedNoEvent: string;
    /** Someone else changed the policy since it was read: nothing was sent. */
    changedMeanwhile: string;
    problems: Readonly<Record<PolicyProblem, string>>;
  };
}

const es: RevisionText = {
  locale: "es-ES",
  conditions: {
    borrador: "Borrador",
    en_revision: "En revisión",
    aprobada: "Aprobada",
    aprobada_sin_pdf: "Aprobada, sin el PDF firmado",
    en_vigor: "En vigor",
    historica: "Histórica",
    rechazada: "Rechazada",
    retirada: "Retirada",
    derogada: "Derogada",
  },
  capacities: { approve: "aprobar", review: "revisar" },
  or: " o ",
  approvedWaits: {
    set: "a que se apruebe el resto del conjunto",
    signed_pdf: "a su PDF firmado",
    enter_into_force: "a su entrada en vigor",
  },
  row: {
    review: (code, condition) => `Revisión: ${code === null ? "" : `${code} · `}${condition}`,
    inReview: (waits) => `Una versión en revisión: ${waits.join("; ")}`,
    approved: (rev, wait) => `Aprobada la revisión ${String(rev)}: espera ${wait}`,
    needsReview: (n) => `Revisar: ha cambiado una nota de la que depende (${String(n)})`,
    seeAll: "Ver las revisiones",
  },
  request: {
    button: "Pedir la revisión",
    title: "Pedir la revisión",
    intro:
      "Se revisa la versión de ahora de la página. Mientras está en revisión, lo que se escriba después no entra en ella.",
    documentsLabel: "Documentos",
    setName: "Nombre del conjunto",
    setNameHelp: "Opcional: para encontrar la solicitud en la lista.",
    reason: "Motivo",
    reasonHelp: "Qué cambia y por qué. Lo leen quienes revisan y aprueban.",
    send: "Pedir la revisión",
    cancel: "Cancelar",
    sending: "Pidiendo la revisión…",
    sent: "Revisión pedida.",
    problems: {
      no_documents: "Elige al menos un documento.",
      too_many: "Demasiados documentos para una solicitud.",
      missing_version: "Falta la versión de un documento: vuelve a abrir la página.",
      repeated: "Un documento está dos veces.",
      no_reason: "Escribe el motivo.",
      reason_too_long: "El motivo es demasiado largo.",
      name_too_long: "El nombre del conjunto es demasiado largo.",
    },
    refusals: {
      stale_version:
        "La página cambió mientras se pedía: vuelve a pedirla, con la versión de ahora.",
      invalid_transition: "Esta página ya tiene una revisión abierta.",
      review_not_enabled: "Esta KB no tiene revisión de documentos.",
      not_member: "No eres miembro de esta KB.",
      role_forbidden: "Tu papel en esta KB no deja pedir revisiones.",
      e2e_unsupported: "Una KB cifrada de extremo a extremo no tiene revisión de documentos.",
      node_not_in_kb: "La página ya no está en la KB.",
      mfa_required: "Pedir una revisión pide haber entrado con un segundo factor: vuelve a entrar.",
      reauthentication_required:
        "Pedir una revisión pide haber entrado hace poco: vuelve a entrar.",
      invalid_params: "MAE no aceptó la solicitud tal como iba.",
      vocabulary_violation:
        "Un valor del documento (su clasificación, por ejemplo) no vale: no está en el vocabulario " +
        "aprobado, aún no hay vocabulario aprobado o la propiedad está escrita dos veces.",
      classification_missing:
        "Falta la clasificación del documento, y esta KB la exige: ponle su propiedad de " +
        "clasificación a la página y pide la revisión de nuevo.",
    },
    refusedAs: "MAE no lo aceptó:",
  },
  page: {
    title: "Revisión de documentos",
    pending: "Pendientes",
    more: "Más",
    noPending: "No hay solicitudes pendientes en esta KB.",
    unnamedSet: "Sin nombre de conjunto",
    requestedBy: "Pedida por",
    date: "Fecha",
    waitsFor: "Espera a",
    noCode: "sin código",
    readRevision: "Leer esta revisión",
    enterIntoForceNote:
      "Entran en vigor a la vez todos los documentos de la solicitud y sustituyen a la revisión anterior.",
    setCode: "Poner código",
    codeLabel: "Código del documento",
    codeHelp: (prefixes) =>
      `Un prefijo, un guion y un número, como PRO-2${prefixes === "" ? "" : ` (prefijos: ${prefixes})`}. El documento lo conserva en todas sus revisiones.`,
    badCode: "Ese código no vale: un prefijo de la KB, un guion y un número.",
    columns: {
      code: "Código",
      status: "Estado",
      waitsFor: "Espera a",
      actions: "Actos",
      pdf: "PDF",
    },
    actions: {
      revisado: "Revisado",
      aprobar: "Aprobar",
      rechazar: "Rechazar",
      retirar: "Retirar",
      publicar: "Poner en vigor",
    },
    attachmentActions: {
      pdf_revision: "Adjuntar el PDF de la revisión",
      pdf_firmado: "Subir el PDF firmado",
      anular: "Anular un adjunto",
    },
    attachmentKinds: { rendered_pdf: "PDF de la revisión", signed_pdf: "PDF firmado" },
    attachment: "Adjunto",
    on: (action, item) => `${action}: ${item}`,
    confirm: (action, item) => `Confirmar: ${action} ${item}`,
    anyway: (action, item) => `${action} igual: ${item}`,
    selfApprovalForbidden:
      "En esta KB, quien es autor de una revisión del conjunto (o si no se sabe quién la escribió) no " +
      "puede revisarla, aprobarla ni ponerla en vigor, ni con un motivo: tiene que hacerlo otra persona " +
      "de las que pueden.",
    done: (what) => `Hecho: ${what}.`,
    reading: "Leyendo la revisión…",
    uploading: "Subiendo…",
    reasonRequired: "Motivo (obligatorio)",
    commentOptional: "Comentario (opcional)",
    overrideReason: "Motivo (obligatorio; queda registrado)",
    missingReason: "Falta el motivo.",
    sourceNotDeclarable:
      "La revisión no está en el estado del documento: no se puede declarar su fuente.",
    preExport: {
      checking: "Revisando el texto de la revisión…",
      clean: "El texto de la revisión no tiene nada que impida el PDF.",
      blocked: "Hay que corregir lo que impide el PDF antes de adjuntarlo (en una revisión nueva).",
      warnings: "Hay avisos: no impiden adjuntar el PDF.",
      failed: "No se pudo revisar el texto de la revisión: el PDF no se adjunta.",
      title: "Título",
      line: (n) => `Línea ${String(n)}`,
      fail: "Impide",
      warn: "Aviso",
      reason: (r) => {
        switch (r.code) {
          case "broken-link":
            return `El enlace va a «${r.target}», que no existe en la base de conocimiento.`;
          case "missing-attachment":
            return `El adjunto «${r.target}» no está entre los adjuntos de esta revisión.`;
          case "placeholder":
            return r.blocks
              ? "Queda un marcador por rellenar en el texto que se exporta."
              : "Queda un marcador por rellenar; en un documento definitivo impediría el PDF.";
          case "unexplained-acronym":
            return `La sigla «${r.token}» no está en el glosario: el lector no sabría qué significa.`;
          case "code-block-no-language":
            return "El bloque no dice su lenguaje. El texto sin colorear va en #+begin_example.";
          case "code-block-unknown-language":
            return `«${r.language}» no es un lenguaje que el visor coloree.`;
          case "line-cap":
            return `La línea tiene ${String(r.length)} caracteres (máximo ${String(r.max)}): pártela en varias.`;
          case "block-cap":
            return `El bloque tiene ${String(r.length)} caracteres (máximo ${String(r.max)}): pártelo en varios bloques, o el programa en un fichero.`;
          case "title-colon":
            return "El título lleva dos puntos: el nombre del fichero los pierde y ya no coincide con el título.";
          case "stale-link-text":
            return `El texto del enlace parece un título, pero la página se llama ahora «${r.title}».`;
          case "reference-not-by-code":
            return `El enlace va a un documento con código (${r.docCode}) y su texto no lo lleva.`;
          case "truncated":
            return "El texto de la revisión es más largo de lo que el servidor deja leer aquí: no se ha revisado entero.";
        }
      },
      unchecked: {
        pages: "No se pudo comprobar: no se tiene la lista entera de las páginas de la KB.",
        attachments: "No se pudo comprobar: el servidor no dio los adjuntos de la revisión.",
      },
    },
    noPdfToApprove: "La revisión no tiene PDF adjunto: se aprueba sin él.",
    approvesPdf: (shortHash) => `Se aprueba el PDF ${shortHash}`,
    pdfEmpty: "El fichero está vacío.",
    pdfTooBig: "El PDF pasa de 10 MiB: no se sube.",
    withdrawNeedsNoAck: "Retirar no necesita reconocer nada.",
    overrideTooLong: (maxBytes) => `El motivo es demasiado largo (${String(maxBytes)} bytes).`,
    blockWarnings: {
      author_cannot_approve:
        "Eres autor de alguna revisión de este conjunto. Puedes hacerlo igual si dices por qué: " +
        "quedará registrado como autoaprobación.",
      authors_unknown:
        "No se sabe quién escribió alguna revisión de este conjunto. Puedes hacerlo igual si dices por " +
        "qué: quedará registrado.",
    },
    errors: {
      invalid_params: "La petición no es válida.",
      not_member: "No eres miembro de esta KB.",
      kb_read_only: "Esta KB es de solo lectura.",
      role_forbidden: "Tu papel en esta KB no permite hacerlo.",
      review_not_enabled: "La revisión no está activada en esta KB.",
      e2e_unsupported: "La revisión solo funciona en las KB sin cifrar.",
      node_not_in_kb: "Ese documento no está en esta KB.",
      unknown_request: "Esa solicitud no existe en esta KB.",
      unknown_revision: "Esa revisión no existe en esta KB.",
      unknown_code: "Ningún documento de esta KB tiene ese código.",
      published_view_only: "Solo puedes leer la versión publicada de esta KB.",
      stale_version: "El documento ha cambiado desde la versión que viste.",
      invalid_transition: "La revisión ya no está en un estado que lo admita.",
      set_incomplete: "Antes hay que aprobar todo el conjunto.",
      doc_code_taken: "Ese código ya lo tiene otro documento.",
      not_reviewer: "No estás en la lista de revisores de esta KB.",
      not_approver: "No estás en la lista de aprobadores de esta KB.",
      author_cannot_approve: "Quien es autor de una revisión no puede actuar sobre ella.",
      authors_unknown: "No se sabe quiénes son los autores de esta revisión.",
      agent_forbidden:
        "Tu clave aún no está confirmada como de una persona. Pide a IT que la confirme si te toca aprobar o adjuntar el PDF firmado en esta KB.",
      performer_not_person: "Quien actúa tiene que ser una persona vinculada.",
      performer_not_satisfied: "Este acto le toca a un grupo al que no perteneces.",
      act_out_of_order: "Falta un acto anterior.",
      vocabulary_violation:
        "Un valor del documento (su clasificación, por ejemplo) no vale: no está en el vocabulario " +
        "aprobado, aún no hay vocabulario aprobado o la propiedad está escrita dos veces.",
      classification_missing:
        "Falta la clasificación del documento, y esta KB la exige. Lo que se revisa ya no cambia: " +
        "hay que retirar esta solicitud, ponerle a la página su propiedad de clasificación y pedir " +
        "la revisión de nuevo.",
      mfa_required: "Este acto pide haber entrado con un segundo factor.",
      reauthentication_required: "Este acto pide haber entrado hace poco.",
      second_factor_unconfigured:
        "No hay segundo factor configurado: los actos que lo piden no se pueden hacer.",
      rendered_pdf_required: "Para aprobar hace falta el PDF de la revisión, adjunto.",
      signed_pdf_required: "Falta el PDF firmado de alguna revisión.",
      rendered_pdf_mismatch: "Ese no es el PDF generado de esta revisión.",
      source_mismatch: "Ese no es el texto congelado de esta revisión.",
      attachment_exists: "Esta revisión ya tiene ese adjunto.",
      attachment_type: "Ese fichero no es del tipo que pide el adjunto.",
      blob_missing: "Ese fichero no está subido a esta KB.",
      controlled_copy_mismatch: "La copia no corresponde al PDF de esta revisión.",
      retention_below_floor: "El plazo de conservación es menor que el mínimo.",
      retention_not_elapsed: "Aún no ha pasado el plazo de conservación.",
      agents_not_assessed: "Los agentes no pueden escribir en una KB con revisión.",
      quota_exceeded: "El fichero pasa del tamaño máximo.",
      tenant_quota_exceeded: "No queda espacio de almacenamiento.",
      blob_hash_mismatch: "Lo que llegó no coincide con su huella.",
      import_overlap: "El documento ya tiene una revisión posterior a la importada.",
      manifest_mismatch: "Un fichero no coincide con su línea del manifiesto.",
      http_401: "No hay sesión: vuelve a entrar.",
      http_403: "El servidor no deja hacerlo desde aquí.",
      // La ruta no está: la página se sirve sin el servidor de mae-web (#13, la demostración local).
      no_route:
        "La revisión de documentos necesita el servidor de mae-web, y esta página se sirve sin él " +
        "(por ejemplo, la demostración local).",
      http_429: "Demasiadas peticiones: espera un momento.",
      http_502: "El demonio no contestó bien.",
    },
    errorUnknown: (kind) => `No se pudo hacer (${kind}).`,
    agentForbidden: (c) =>
      "Tu clave aún no está confirmada como de una persona. Pide a IT que la confirme si te toca " +
      `aprobar o adjuntar el PDF firmado en esta KB${c === undefined ? "" : `: ${c}`}.`,
    confirmIdentity: "Confirmar que eres tú",
    badShape: "La respuesta del demonio no tiene la forma esperada.",
    notOffered: "La versión de MAE de este servidor aún no ofrece esto.",
    noServer: "No se pudo hablar con el servidor.",
  },
  inForce: {
    heading: "En vigor (lista maestra)",
    downloadCsv: "Descargar CSV",
    downloadCsvLabel: "Descargar CSV de la lista maestra",
    print: "Imprimir",
    printLabel: "Imprimir la lista maestra",
    moreLabel: "Más documentos en vigor",
    none: "No hay documentos en vigor en esta KB.",
    tooManyPages: (max) =>
      `La lista tiene más de ${String(max)} páginas: no se descarga ni se imprime incompleta.`,
    columns: [
      "Código",
      "Título",
      "Revisión",
      "Estado",
      "En vigor desde",
      "Aprobado por",
      "Registro de aprobación",
      "Huella del PDF firmado (SHA-256)",
    ],
    classification: "Clasificación",
    imported: (approver) => `${approver} (importada)`,
    records: { act: "acto en el sistema", signed_pdf: "PDF firmado" },
    actionsColumn: "Acciones",
    derogate: "Derogar",
    derogateWhat: (code, rev, title) => `Se deroga ${code}, revisión ${rev}: ${title}.`,
    derogateNow:
      "La derogación tiene efecto en el momento de confirmarla. Si se decidió antes (en un comité, por ejemplo), dilo en el motivo.",
  },
  history: {
    heading: "Historia de una solicitud, o el registro de la KB",
    requestOptional: "Solicitud (vacío: todo el registro de la KB)",
    view: "Ver la historia",
    downloadCsvLabel: "Descargar CSV de la historia",
    none: "No hay eventos de esa solicitud en la cadena.",
    wholeNone: "Esta KB no tiene eventos de revisión.",
    unreadable: (n) => `${String(n)} líneas de la cadena no se pudieron leer: no se muestran.`,
    partial: (maxPages) =>
      `Solo se leyeron las primeras ${String(maxPages)} páginas de la cadena: la historia puede estar incompleta.`,
    columns: ["Hora (UTC)", "Acto", "Quién", "Revisión u objeto", "Detalle"],
    acts: {
      request: "Solicitud",
      "act:reviewed": "Revisado",
      approve: "Aprobación",
      reject: "Rechazo",
      withdraw: "Retirada",
      enter_into_force: "Entrada en vigor",
      attach_rendered_pdf: "PDF de la revisión",
      attach_signed_pdf: "PDF firmado",
      annul_attachment: "Adjunto anulado",
      authorship_attested: "Autoría atestiguada por el operador",
      derogate: "Derogación",
    },
    selfApproval: "autoaprobación",
    unknownAuthors: "autores no establecidos",
    author: (who) => `autor ${who}`,
    commit: (hash) => `commit ${hash}`,
    effective: (at) => `con efecto ${at}`,
    noAttestedAuthor: "Sin autor atestiguado",
    noAttestedAuthorDetail: "ningún evento authorship_attested nombra este documento",
  },
  policy: {
    heading: "Política de revisión",
    show: "Ver la política de revisión",
    change: "Cambiar la política",
    downloadCsvLabel: "Descargar CSV de la declaración de permisos",
    printLabel: "Imprimir la declaración de permisos",
    columns: ["Apartado", "Concepto", "Valor"],
    sections: {
      reviews: "Revisa",
      approves: "Aprueba",
      readsDrafts: "Lee borradores",
      settings: "Opción",
    },
    kb: "Base de conocimiento",
    fields: {
      review_enabled: "Revisión activada",
      forbid_self_approval: "El autor nunca aprueba",
      in_force_on_approval: "En vigor al aprobarse",
      required_acts: "Actos requeridos",
      reviewers: "Revisores",
      approvers: "Aprobadores",
      approval_requires_mfa: "La aprobación pide segundo factor",
      approval_requires_rendered_pdf: "La aprobación pide el PDF de la revisión",
      approval_record: "Registro de aprobación",
      reauth_max_age_secs: "Antigüedad máxima de la autenticación",
      attachment_retention_days: "Conservación de los adjuntos",
      code_prefixes: "Prefijos de código",
      draft_readers: "Leen borradores",
      group_labels: "Nombres de los grupos",
      classification_key: "Propiedad de la clasificación",
      classification_required: "La clasificación es obligatoria",
      classification_lowering_acts: "Actos que añade rebajar la clasificación",
      vocabulary_node: "Nodo del vocabulario",
    },
    performerKinds: { group: "Grupo", member: "Miembro", label: "Etiqueta" },
    acts: { reviewed: "revisado", approved: "aprobado" },
    yes: "Sí",
    no: "No",
    daemonDefault: "la del demonio",
    seconds: (n) => `${String(n)} s`,
    days: (n) => `${String(n)} días`,
    reviewedRequired: "Pide «revisado» antes de aprobar",
    mfaNote:
      "El segundo factor para aprobar no se puede activar desde aquí: el demonio lo niega mientras no haya uno configurado.",
    addReviewer: "Añadir revisor",
    addApprover: "Añadir aprobador",
    kind: "Tipo",
    value: "Valor",
    remove: "Quitar",
    removeLabel: (who) => `Quitar: ${who}`,
    prefixesHelp: "Separados por comas, p. ej. PRO, IT.",
    reason: (maxBytes) => `Motivo (obligatorio, hasta ${String(maxBytes)} bytes)`,
    reviewChanges: "Revisar los cambios",
    confirmIntro: "Se guardarán estos cambios:",
    changeLine: (field, before, after) => `${field}: ${before} → ${after}`,
    save: "Guardar los cambios",
    back: "Volver",
    saving: "Guardando la política…",
    saved: (eventId) => `Política guardada (evento ${eventId}).`,
    savedNoEvent: "La política no cambió: no se registró ningún evento.",
    changedMeanwhile:
      "La política cambió desde que la leíste: no se ha mandado nada. Aquí está la de ahora; revisa el cambio otra vez.",
    problems: {
      no_change: "No hay ningún cambio que guardar.",
      empty_performer: "Hay una fila de revisor o aprobador sin valor.",
      repeated_performer: "Hay un revisor o aprobador repetido.",
      no_reason: "Escribe el motivo del cambio.",
      reason_too_long: "El motivo pasa de 2048 bytes.",
    },
  },
};

const en: RevisionText = {
  locale: "en-US",
  conditions: {
    borrador: "Draft",
    en_revision: "In review",
    aprobada: "Approved",
    aprobada_sin_pdf: "Approved, without the signed PDF",
    en_vigor: "In force",
    historica: "Historical",
    rechazada: "Rejected",
    retirada: "Withdrawn",
    derogada: "Repealed",
  },
  capacities: { approve: "approve", review: "review" },
  or: " or ",
  approvedWaits: {
    set: "for the rest of the set to be approved",
    signed_pdf: "for its signed PDF",
    enter_into_force: "to enter into force",
  },
  row: {
    review: (code, condition) => `Review: ${code === null ? "" : `${code} · `}${condition}`,
    inReview: (waits) => `A version in review: ${waits.join("; ")}`,
    approved: (rev, wait) => `Revision ${String(rev)} approved: waiting ${wait}`,
    needsReview: (n) => `Check: a note it depends on has changed (${String(n)})`,
    seeAll: "See the reviews",
  },
  request: {
    button: "Request review",
    title: "Request review",
    intro:
      "The page's current version is reviewed. While it is in review, what is written afterwards is not part of it.",
    documentsLabel: "Documents",
    setName: "Set name",
    setNameHelp: "Optional: to find the request in the list.",
    reason: "Reason",
    reasonHelp: "What changes and why. Reviewers and approvers read it.",
    send: "Request review",
    cancel: "Cancel",
    sending: "Requesting review…",
    sent: "Review requested.",
    problems: {
      no_documents: "Choose at least one document.",
      too_many: "Too many documents for one request.",
      missing_version: "A document's version is missing: open the page again.",
      repeated: "A document is there twice.",
      no_reason: "Write the reason.",
      reason_too_long: "The reason is too long.",
      name_too_long: "The set name is too long.",
    },
    refusals: {
      stale_version: "The page changed while requesting: request again, with the current version.",
      invalid_transition: "This page already has an open review.",
      review_not_enabled: "This KB has no document review.",
      not_member: "You are not a member of this KB.",
      role_forbidden: "Your role in this KB doesn't allow requesting reviews.",
      e2e_unsupported: "An end-to-end encrypted KB has no document review.",
      node_not_in_kb: "The page is no longer in the KB.",
      mfa_required: "Requesting a review needs a sign-in with a second factor: sign in again.",
      reauthentication_required: "Requesting a review needs a recent sign-in: sign in again.",
      invalid_params: "MAE didn't accept the request as it was.",
      vocabulary_violation:
        "A value in the document (its classification, for example) is not valid: it is not in the " +
        "approved vocabulary, no vocabulary is approved yet, or the property is written twice.",
      classification_missing:
        "The document has no classification, and this KB requires one: set the page's " +
        "classification property and request the review again.",
    },
    refusedAs: "MAE didn't accept it:",
  },
  page: {
    title: "Document review",
    pending: "Pending",
    more: "More",
    noPending: "There are no pending requests in this KB.",
    unnamedSet: "Unnamed set",
    requestedBy: "Requested by",
    date: "Date",
    waitsFor: "Waiting for",
    noCode: "no code",
    readRevision: "Read this revision",
    enterIntoForceNote:
      "Every document in the request enters into force at once and replaces its previous revision.",
    setCode: "Set code",
    codeLabel: "Document code",
    codeHelp: (prefixes) =>
      `A prefix, a hyphen and a number, such as PRO-2${prefixes === "" ? "" : ` (prefixes: ${prefixes})`}. The document keeps it across revisions.`,
    badCode: "That code isn't valid: one of the KB's prefixes, a hyphen and a number.",
    columns: {
      code: "Code",
      status: "Status",
      waitsFor: "Waiting for",
      actions: "Actions",
      pdf: "PDF",
    },
    actions: {
      revisado: "Reviewed",
      aprobar: "Approve",
      rechazar: "Reject",
      retirar: "Withdraw",
      publicar: "Put into force",
    },
    attachmentActions: {
      pdf_revision: "Attach the rendered PDF",
      pdf_firmado: "Upload the signed PDF",
      anular: "Annul an attachment",
    },
    attachmentKinds: { rendered_pdf: "Rendered PDF", signed_pdf: "Signed PDF" },
    attachment: "Attachment",
    on: (action, item) => `${action}: ${item}`,
    confirm: (action, item) => `Confirm: ${action} ${item}`,
    anyway: (action, item) => `${action} anyway: ${item}`,
    selfApprovalForbidden:
      "In this KB, the author of a revision in the set (or anyone, if its authors aren't known) can't " +
      "review it, approve it or bring it into force, not even with a reason: someone else who can has to.",
    done: (what) => `Done: ${what}.`,
    reading: "Reading the review…",
    uploading: "Uploading…",
    reasonRequired: "Reason (required)",
    commentOptional: "Comment (optional)",
    overrideReason: "Reason (required; it is recorded)",
    missingReason: "The reason is missing.",
    sourceNotDeclarable:
      "The revision is not in the document's state: its source can't be declared.",
    preExport: {
      checking: "Checking the revision's text…",
      clean: "Nothing in the revision's text stops the PDF.",
      blocked: "Fix what stops the PDF before attaching it (in a new revision).",
      warnings: "There are warnings: they don't stop the PDF being attached.",
      failed: "The revision's text couldn't be checked: the PDF isn't attached.",
      title: "Title",
      line: (n) => `Line ${String(n)}`,
      fail: "Blocks",
      warn: "Warning",
      reason: (r) => {
        switch (r.code) {
          case "broken-link":
            return `The link goes to “${r.target}”, which doesn't exist in the knowledge base.`;
          case "missing-attachment":
            return `The attachment “${r.target}” isn't among this revision's attachments.`;
          case "placeholder":
            return r.blocks
              ? "A placeholder is still to be filled in the exported text."
              : "A placeholder is still to be filled; in a final document it would stop the PDF.";
          case "unexplained-acronym":
            return `The acronym “${r.token}” isn't in the glossary: the reader wouldn't know what it means.`;
          case "code-block-no-language":
            return "The block doesn't say its language. Text without colouring goes in #+begin_example.";
          case "code-block-unknown-language":
            return `“${r.language}” isn't a language the viewer colours.`;
          case "line-cap":
            return `The line has ${String(r.length)} characters (at most ${String(r.max)}): split it.`;
          case "block-cap":
            return `The block has ${String(r.length)} characters (at most ${String(r.max)}): split it into several blocks, or move the program to a file.`;
          case "title-colon":
            return "The title has a colon: the file name drops it and no longer matches the title.";
          case "stale-link-text":
            return `The link text looks like a title, but the page is now called “${r.title}”.`;
          case "reference-not-by-code":
            return `The link goes to a document with a code (${r.docCode}) and its text doesn't include it.`;
          case "truncated":
            return "The revision's text is longer than the server lets this page read: it hasn't been checked in full.";
        }
      },
      unchecked: {
        pages: "It couldn't be checked: the full list of the KB's pages isn't available.",
        attachments: "It couldn't be checked: the server didn't give the revision's attachments.",
      },
    },
    noPdfToApprove: "The revision has no PDF attached: it is approved without one.",
    approvesPdf: (shortHash) => `Approving the PDF ${shortHash}`,
    pdfEmpty: "The file is empty.",
    pdfTooBig: "The PDF is over 10 MiB: it is not uploaded.",
    withdrawNeedsNoAck: "Withdrawing needs no acknowledgement.",
    overrideTooLong: (maxBytes) => `The reason is too long (${String(maxBytes)} bytes).`,
    blockWarnings: {
      author_cannot_approve:
        "You are the author of a revision in this set. You can do it anyway if you say why: " +
        "it will be recorded as self-approval.",
      authors_unknown:
        "It is not known who wrote a revision in this set. You can do it anyway if you say why: " +
        "it will be recorded.",
    },
    errors: {
      invalid_params: "The request is not valid.",
      not_member: "You are not a member of this KB.",
      kb_read_only: "This KB is read-only.",
      role_forbidden: "Your role in this KB doesn't allow this.",
      review_not_enabled: "Review is not enabled in this KB.",
      e2e_unsupported: "Review only works in KBs that are not encrypted.",
      node_not_in_kb: "That document is not in this KB.",
      unknown_request: "That request does not exist in this KB.",
      unknown_revision: "That revision does not exist in this KB.",
      unknown_code: "No document in this KB has that code.",
      published_view_only: "You can only read the published version of this KB.",
      stale_version: "The document has changed since the version you saw.",
      invalid_transition: "The revision is no longer in a state that allows it.",
      set_incomplete: "The whole set has to be approved first.",
      doc_code_taken: "Another document already has that code.",
      not_reviewer: "You are not on this KB's list of reviewers.",
      not_approver: "You are not on this KB's list of approvers.",
      author_cannot_approve: "The author of a revision can't act on it.",
      authors_unknown: "It is not known who the authors of this revision are.",
      agent_forbidden:
        "Your key isn't confirmed as a person's yet. Ask IT to confirm it if you need to approve or attach the signed PDF in this KB.",
      performer_not_person: "Whoever acts has to be a linked person.",
      performer_not_satisfied: "This act is for a group you don't belong to.",
      act_out_of_order: "An earlier act is missing.",
      vocabulary_violation:
        "A value in the document (its classification, for example) is not valid: it is not in the " +
        "approved vocabulary, no vocabulary is approved yet, or the property is written twice.",
      classification_missing:
        "The document has no classification, and this KB requires one. What is under review no " +
        "longer changes: withdraw this request, set the page's classification property and " +
        "request the review again.",
      mfa_required: "This act needs a sign-in with a second factor.",
      reauthentication_required: "This act needs a recent sign-in.",
      second_factor_unconfigured:
        "No second factor is set up: the acts that need it can't be done.",
      rendered_pdf_required: "Approving needs the revision's rendered PDF, attached.",
      signed_pdf_required: "The signed PDF of a revision is missing.",
      rendered_pdf_mismatch: "That is not the PDF rendered from this revision.",
      source_mismatch: "That is not the frozen text of this revision.",
      attachment_exists: "This revision already has that attachment.",
      attachment_type: "That file is not of the type the attachment needs.",
      blob_missing: "That file is not uploaded to this KB.",
      controlled_copy_mismatch: "The copy does not match this revision's PDF.",
      retention_below_floor: "The retention period is below the minimum.",
      retention_not_elapsed: "The retention period has not elapsed yet.",
      agents_not_assessed: "Agents can't write in a KB with review.",
      quota_exceeded: "The file is over the maximum size.",
      tenant_quota_exceeded: "There is no storage space left.",
      blob_hash_mismatch: "What arrived does not match its hash.",
      import_overlap: "The document already has a revision later than the imported one.",
      manifest_mismatch: "A file does not match its line in the manifest.",
      http_401: "You are not signed in: sign in again.",
      http_403: "The server doesn't allow this from here.",
      // The route isn't there: the page is served without mae-web's server (#13, the local demo).
      no_route:
        "Document review needs mae-web's server, and this page is served without it " +
        "(for example, the local demo).",
      http_429: "Too many requests: wait a moment.",
      http_502: "The daemon did not answer properly.",
    },
    errorUnknown: (kind) => `It could not be done (${kind}).`,
    agentForbidden: (c) =>
      "Your key isn't confirmed as a person's yet. Ask IT to confirm it if you need to approve or " +
      `attach the signed PDF in this KB${c === undefined ? "" : `: ${c}`}.`,
    confirmIdentity: "Confirm it's you",
    badShape: "The daemon's answer does not have the expected shape.",
    notOffered: "This server's version of MAE doesn't offer this yet.",
    noServer: "Could not talk to the server.",
  },
  inForce: {
    heading: "In force (master list)",
    downloadCsv: "Download CSV",
    downloadCsvLabel: "Download the master list as CSV",
    print: "Print",
    printLabel: "Print the master list",
    moreLabel: "More documents in force",
    none: "There are no documents in force in this KB.",
    tooManyPages: (max) =>
      `The list has more than ${String(max)} pages: it is not downloaded or printed incomplete.`,
    columns: [
      "Code",
      "Title",
      "Revision",
      "Status",
      "In force since",
      "Approved by",
      "Approval record",
      "Signed PDF hash (SHA-256)",
    ],
    classification: "Classification",
    imported: (approver) => `${approver} (imported)`,
    records: { act: "act in the system", signed_pdf: "signed PDF" },
    actionsColumn: "Actions",
    derogate: "Repeal",
    derogateWhat: (code, rev, title) => `Repeals ${code}, revision ${rev}: ${title}.`,
    derogateNow:
      "The repeal takes effect when you confirm it. If it was decided earlier (at a committee, for example), say so in the reason.",
  },
  history: {
    heading: "History of a request, or the KB's record",
    requestOptional: "Request (empty: the KB's whole record)",
    view: "View the history",
    downloadCsvLabel: "Download the history as CSV",
    none: "There are no events of that request in the chain.",
    wholeNone: "This KB has no review events.",
    unreadable: (n) => `${String(n)} lines of the chain could not be read: they are not shown.`,
    partial: (maxPages) =>
      `Only the first ${String(maxPages)} pages of the chain were read: the history may be incomplete.`,
    columns: ["Time (UTC)", "Act", "Who", "Revision or object", "Detail"],
    acts: {
      request: "Request",
      "act:reviewed": "Reviewed",
      approve: "Approval",
      reject: "Rejection",
      withdraw: "Withdrawal",
      enter_into_force: "Entered into force",
      attach_rendered_pdf: "Rendered PDF",
      attach_signed_pdf: "Signed PDF",
      annul_attachment: "Attachment annulled",
      authorship_attested: "Authorship attested by the operator",
      derogate: "Repeal",
    },
    selfApproval: "self-approval",
    unknownAuthors: "authors not established",
    author: (who) => `author ${who}`,
    commit: (hash) => `commit ${hash}`,
    effective: (at) => `effective ${at}`,
    noAttestedAuthor: "No attested author",
    noAttestedAuthorDetail: "no authorship_attested event names this document",
  },
  policy: {
    heading: "Review policy",
    show: "Show the review policy",
    change: "Change the policy",
    downloadCsvLabel: "Download the permission declaration as CSV",
    printLabel: "Print the permission declaration",
    columns: ["Section", "Item", "Value"],
    sections: {
      reviews: "Reviews",
      approves: "Approves",
      readsDrafts: "Reads drafts",
      settings: "Setting",
    },
    kb: "Knowledge base",
    fields: {
      review_enabled: "Review enabled",
      forbid_self_approval: "The author never approves",
      in_force_on_approval: "In force on approval",
      required_acts: "Required acts",
      reviewers: "Reviewers",
      approvers: "Approvers",
      approval_requires_mfa: "Approval requires a second factor",
      approval_requires_rendered_pdf: "Approval requires the revision's PDF",
      approval_record: "Approval record",
      reauth_max_age_secs: "Maximum age of the sign-in",
      attachment_retention_days: "Attachment retention",
      code_prefixes: "Code prefixes",
      draft_readers: "Draft readers",
      group_labels: "Group names",
      classification_key: "Classification property",
      classification_required: "Classification required",
      classification_lowering_acts: "Acts added by lowering the classification",
      vocabulary_node: "Vocabulary node",
    },
    performerKinds: { group: "Group", member: "Member", label: "Label" },
    acts: { reviewed: "reviewed", approved: "approved" },
    yes: "Yes",
    no: "No",
    daemonDefault: "the daemon's",
    seconds: (n) => `${String(n)} s`,
    days: (n) => `${String(n)} days`,
    reviewedRequired: "Requires «reviewed» before approval",
    mfaNote:
      "The second factor for approval can't be switched on here: the daemon refuses it while none is configured.",
    addReviewer: "Add a reviewer",
    addApprover: "Add an approver",
    kind: "Kind",
    value: "Value",
    remove: "Remove",
    removeLabel: (who) => `Remove: ${who}`,
    prefixesHelp: "Separated by commas, e.g. PRO, IT.",
    reason: (maxBytes) => `Reason (required, up to ${String(maxBytes)} bytes)`,
    reviewChanges: "Review the changes",
    confirmIntro: "These changes will be saved:",
    changeLine: (field, before, after) => `${field}: ${before} → ${after}`,
    save: "Save the changes",
    back: "Back",
    saving: "Saving the policy…",
    saved: (eventId) => `Policy saved (event ${eventId}).`,
    savedNoEvent: "The policy did not change: no event was recorded.",
    changedMeanwhile:
      "The policy changed since you read it: nothing was sent. This is the current one; review your change again.",
    problems: {
      no_change: "There is no change to save.",
      empty_performer: "A reviewer or approver row has no value.",
      repeated_performer: "A reviewer or approver is repeated.",
      no_reason: "Write the reason for the change.",
      reason_too_long: "The reason is over 2048 bytes.",
    },
  },
};

export const REVISION_TEXT: Readonly<Record<Language, RevisionText>> = { es, en };
