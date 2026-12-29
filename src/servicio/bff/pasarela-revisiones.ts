// SPDX-License-Identifier: GPL-3.0-or-later
// La revisión de documentos de MAE (ADR-113, enmienda 4: revisiones, aprobaciones, entrada en
// vigor, PDF firmados) a través del servidor, con el token de la persona (ADR-0005, enmienda del
// 2026-11-25). El navegador no ve nunca un token.
//
// - POST /_/kb/review: un objeto JSON-RPC de kb/review.* (una lista cerrada, METODOS_REVISION), al
//   demonio en POST /, como /_/kb/query (pasarela.ts). Las lecturas (status, pending, in_force,
//   events, policy, my_pending) pasan sin más; cada acto (ACTOS) pasa igual y además va al registro de
//   actividad (evento «acto»). Todos llevan un kb_id que valga, salvo kb/review.my_pending (SIN_KB): lo
//   que espera a quien pregunta, en todas sus KB, que solo lleva limit y cursor (PARAMS_SIN_KB). El
//   demonio contesta de quien es el token, el de la sesión: nadie pide lo de otro.
// - POST /_/kb/<kb-id>/blobs: los bytes de un PDF, al demonio en POST /kb/<kb-id>/blobs (ADR-115),
//   con su Content-Digest (sha-256) tal cual, sin guardarlos enteros en memoria y con un tope
//   (MAX_PDF). También va al registro (acto «subir_pdf», con la huella que declara Content-Digest).
//
// - GET o HEAD /_/kb/<kb-id>/blobs/<sha256>: un adjunto (el PDF de una revisión), del demonio en
//   GET /kb/<kb-id>/blobs/<sha256> (ADR-115), en flujo y solo si es un PDF; con las cabeceras de
//   aquí (una descarga, nunca en la página). Va al registro como una lectura («adjunto»).
//   Y, por la misma ruta, sin X-Mae-Web, lo que enlaza una página (src/mae-org/adjuntos.ts): una
//   imagen que pide un <img> del marco; y, en un enlace de la página que se abre en otra pestaña, una
//   imagen o un PDF (las descargas), este como descarga. Del mismo origen (Sec-Fetch-Site), y
//   cada uno solo lo suyo (downloadKind).
//
// Las tres, con las guardas de /_/kb/query: una página del editor (el Origin exacto, Sec-Fetch-Site
// y X-Mae-Web), una sesión viva y un tope de peticiones por persona. Lo que vuelve del demonio pasa
// con su estado solo si es un objeto JSON (nunca su HTML ni sus cabeceras); si no, 502. Sus
// negativas pasan sin tocar: el editor decide con error.data.kind, también con mfa_required y
// reauthentication_required (pedir un segundo factor reciente antes de un acto aún no está:
// docs/despliegue.org, «Lo siguiente»).
//
// Al registro no va nunca texto libre: ni un comentario, ni un motivo, ni el nombre de un conjunto,
// ni nada de lo que conteste el demonio salvo un identificador con forma de identificador
// (IDENTIFICADOR) y el kind de una negativa como palabra fija de las listas, o «otro»
// (tipoParaRegistro).
import type { ClientRequest, IncomingMessage, ServerResponse } from "node:http";
import { request as pedirHttp } from "node:http";
import { request as pedirHttps } from "node:https";
import {
  alAcabar,
  alDemonio,
  Cubos,
  avisarFallo,
  desdeElEditor,
  leerCuerpo,
  responderJson,
  seFue,
  type FuenteDeSesiones,
  type LineasPendientes,
} from "./guardas.ts";
import { objeto, PETICIONES_POR_MINUTO, resultadoDe } from "./pasarela.ts";
import {
  dichoDemonio,
  recordarDireccion,
  SIN_RESPUESTA,
  type Acto,
  type DichoDemonio,
  type Registro,
  type Resultado,
  type TipoDeActo,
} from "./registro.ts";
import { esKbId } from "./rutas.ts";
import type { Quien } from "../../editor/oidc.ts";
import { esIdentificadorMae } from "../../comun/ids.ts";
import { paramsRevisionValen } from "../../comun/parametros-revision.ts";

export const RUTA_REVISION = "/_/kb/review";

/** Los métodos que solo leen: pasan al demonio sin ir al registro. */
export const LECTURAS: ReadonlySet<string> = new Set([
  "kb/review.status",
  "kb/review.pending",
  "kb/review.in_force",
  "kb/review.events",
  // La política, para cualquier miembro: no es un acto (antes se leía con set_policy, que sí lo era).
  "kb/review.policy",
  // Lo que espera a quien pregunta, en todas sus KB (ADR-117, MAE v0.14.283): no es de una KB.
  "kb/review.my_pending",
]);

/** Los métodos que no son de una KB: sin kb_id (sus parámetros, en src/comun/parametros-revision.ts). */
export const SIN_KB: ReadonlySet<string> = new Set(["kb/review.my_pending"]);

/** Lo más largo que pasa un cursor (opaco, del demonio). */
export const MAX_CURSOR = 1024;

/**
 * Si los params de un método SIN_KB valen: limit un entero y cursor un texto de hasta MAX_CURSOR (que
 * no lleven más lo mira antes paramsRevisionValen). Lo que valen lo decide el demonio (un limit de 0, un cursor que no dio él:
 * invalid_params).
 */
export function paramsSinKbValen(params: Record<string, unknown>): boolean {
  const limit = params["limit"];
  if ("limit" in params && !(typeof limit === "number" && Number.isSafeInteger(limit)))
    return false;
  const cursor = params["cursor"];
  if ("cursor" in params && !(typeof cursor === "string" && cursor.length <= MAX_CURSOR))
    return false;
  return true;
}

/** Los actos: cada uno, con su nombre en el registro (el del método sin «kb/review.»). */
export const ACTOS: ReadonlyMap<string, Acto> = new Map<string, Acto>([
  ["kb/review.request", "request"],
  ["kb/review.act", "act"],
  ["kb/review.approve", "approve"],
  ["kb/review.reject", "reject"],
  ["kb/review.withdraw", "withdraw"],
  ["kb/review.enter_into_force", "enter_into_force"],
  ["kb/review.derogate", "derogate"],
  ["kb/review.attach_signed_pdf", "attach_signed_pdf"],
  ["kb/review.attach_rendered_pdf", "attach_rendered_pdf"],
  ["kb/review.annul_attachment", "annul_attachment"],
  ["kb/review.set_policy", "set_policy"],
  ["kb/review.set_code", "set_code"],
]);

/**
 * Los actos controlados: los que el demonio solo hace con el segundo factor reciente en el token
 * (ADR-113). attach_controlled_copy también lo es, pero no pasa (abajo).
 */
export const ACTOS_CONTROLADOS: ReadonlySet<string> = new Set([
  "kb/review.approve",
  "kb/review.enter_into_force",
  "kb/review.attach_signed_pdf",
]);

/**
 * Los métodos kb/review.* que el editor puede pedir: exactamente estos. Los demás de MAE
 * (attach_controlled_copy, delete_attachment…) no pasan hasta que haya un caso de uso que los pida.
 * attach_rendered_pdf sí: la aprobación va unida al PDF que se hizo de la revisión. annul_attachment
 * también: es la única forma de corregir un PDF adjuntado por error.
 */
export const METODOS_REVISION: ReadonlySet<string> = new Set([...LECTURAS, ...ACTOS.keys()]);

/** Lo más que trae el cuerpo de /_/kb/review (como /_/kb/query). */
export const MAX_REVISION = 64 * 1024;
/** Lo más que trae un PDF (el demonio admite más; este servidor, no). */
export const MAX_PDF = 10 * 1024 * 1024;
/**
 * El plazo para recibir el cuerpo de una subida, entero: 10 MiB en 60 s son ~170 KB/s. Pasado, 408 y
 * la subida se corta (un cliente que manda a gotas no retiene la conexión con el demonio).
 */
export const PLAZO_SUBIDA_MS = 60_000;
/**
 * Lo más que puede traer una respuesta del demonio: una página de kb/review.events lleva cada
 * evento en base64 con su firma (unos 2 KiB cada uno).
 */
export const MAX_RESPUESTA = 1024 * 1024;

/** Lo más que pasa una descarga (un PDF de una revisión: el firmado puede pesar más que el subido). */
export const MAX_DESCARGA = 32 * 1024 * 1024;

/** La huella de un adjunto en la ruta: sha-256 en hexadecimal, en minúsculas. */
export const HUELLA = /^[0-9a-f]{64}$/;

/** Cómo empieza un PDF: lo que no empiece así no se sirve como uno, diga lo que diga su tipo. */
export const FIRMA_PDF = Buffer.from("%PDF-", "latin1");

/** Las descargas a la vez de una persona: cada una ocupa un socket con el demonio. */
export const MAX_DESCARGAS_POR_PERSONA = 4;

/**
 * Las imágenes a la vez de una persona, aparte de las descargas: una página con varias las pide
 * todas al abrirse (seis a la vez por servidor un navegador con HTTP/1.1; más con HTTP/2), y la que
 * pasa del tope no se ve (429). Cada una ocupa un socket con el demonio, como una descarga, pero el
 * demonio las acota (ADR-115, D3a).
 */
export const MAX_IMAGENES_POR_PERSONA = 16;

/**
 * Los tipos de imagen que se sirven, por el Content-Type del demonio (que los olfatea y los limpia al
 * subirlos: ADR-115, D3a), con su extensión. Los de src/mae-org/adjuntos.ts (TIPOS_IMAGEN).
 */
export const IMAGENES: ReadonlyMap<string, string> = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/gif", "gif"],
  ["image/webp", "webp"],
  ["image/svg+xml", "svg"],
]);

/**
 * La CSP de un SVG: es un documento, y abierto solo podría llevar guiones. Sandbox (sin scripts, en
 * un origen aparte) y nada de fuera; sus estilos en línea, sí (sin ellos, muchos SVG se ven mal).
 */
export const CSP_SVG = "sandbox; default-src 'none'; style-src 'unsafe-inline'";

/**
 * Quién pide un adjunto: el editor con fetch (X-Mae-Web), un <img> de esta página, o un enlace de esta
 * página que se abre (Sec-Fetch-Dest: document).
 */
export type DownloadMode = "editor" | "image" | "link";

/**
 * Qué se da del tipo `type` (el Content-Type del demonio, en minúsculas y sin parámetros) a quien lo
 * pide así: «image» (con cabecerasDeImagen), «pdf» (una descarga) o null (no se da).
 * - El editor: solo un PDF (el de una revisión).
 * - Un <img>: solo una imagen.
 * - Un enlace que se abre: una imagen, o un PDF que se descarga (las descargas de una página,
 *   [[attachment:x.pdf]]).
 */
export function downloadKind(mode: DownloadMode, type: string): "image" | "pdf" | null {
  const image = IMAGENES.has(type);
  const pdf = type === "application/pdf";
  if (mode === "editor") return pdf ? "pdf" : null;
  if (mode === "image") return image ? "image" : null;
  return image ? "image" : pdf ? "pdf" : null;
}

/**
 * Las cabeceras de una imagen: su tipo (uno de IMAGENES), y que no se olfatee, no se guarde ni se
 * use desde otro sitio. Un SVG, además de su CSP, como descarga: abierto en una pestaña no se pinta
 * como página (en un <img>, Content-Disposition no cuenta, y ahí un SVG no ejecuta nada).
 */
export function cabecerasDeImagen(
  tipo: string,
  huella: string,
  largo: string | undefined,
): Record<string, string> {
  const ext = IMAGENES.get(tipo);
  if (ext === undefined) throw new RangeError("no es un tipo de imagen de la lista");
  const svg = tipo === "image/svg+xml";
  return {
    "Content-Type": tipo,
    ...(largo === undefined ? {} : { "Content-Length": String(Number(largo)) }),
    "Content-Disposition": `${svg ? "attachment" : "inline"}; filename="${huella}.${ext}"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": svg ? CSP_SVG : "sandbox; default-src 'none'",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "same-origin",
    Vary: "Cookie",
  };
}

/** El plazo de una descarga entera, desde que el demonio contesta. */
export const PLAZO_DESCARGA_MS = 5 * 60_000;

/**
 * Un identificador para el registro (revision_id, request_id, node_id, event_id: opacos para MAE):
 * de 1 a 128 caracteres de una lista corta, sin espacios. Lo que no tenga esta forma no va al
 * registro.
 */
export const IDENTIFICADOR = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
/** Content-Digest con una sola huella sha-256 (RFC 9530): 32 bytes en base64. */
const DIGEST = /^sha-256=:([A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=):$/;

/** De dónde sale el objeto de un acto, por orden: el primero que esté en los parámetros. */
const CAMPOS_OBJETO = ["revision_id", "request_id", "node_id"] as const;

/**
 * Las negativas del demonio que son de quién pide (no puede, o no así): «denegado» en el registro.
 * mfa_required y reauthentication_required también: la persona no ha demostrado lo que el acto
 * pide.
 */
export const TIPOS_DENEGADO: ReadonlySet<string> = new Set([
  "not_member",
  "role_forbidden",
  "not_reviewer",
  "not_approver",
  "author_cannot_approve",
  "authors_unknown",
  "agent_forbidden",
  "agents_not_assessed",
  "performer_not_satisfied",
  "mfa_required",
  "reauthentication_required",
  // Quien solo lee la versión publicada: es su papel.
  "published_view_only",
]);
/** Las que dicen que lo nombrado no existe: «no_existe». */
export const TIPOS_NO_EXISTE: ReadonlySet<string> = new Set([
  "unknown_request",
  "unknown_revision",
  "node_not_in_kb",
  "blob_missing",
  "unknown_code",
]);
/**
 * Las que dicen que la petición, entendida, no se hace por sí misma: su forma, el estado de lo que
 * nombra, o un tope (los de los ejemplos de MAE, pruebas/datos/revisiones/): «rechazado». No dicen nada
 * de quien la pide.
 */
export const TIPOS_RECHAZADO: ReadonlySet<string> = new Set([
  "act_out_of_order",
  "attachment_exists",
  "attachment_type",
  "blob_hash_mismatch",
  "classification_missing",
  "controlled_copy_mismatch",
  "doc_code_taken",
  "e2e_unsupported",
  "invalid_params",
  "invalid_transition",
  "performer_not_person",
  "quota_exceeded",
  "rendered_pdf_mismatch",
  "rendered_pdf_required",
  "retention_below_floor",
  "retention_not_elapsed",
  "review_not_enabled",
  "set_incomplete",
  "signed_pdf_required",
  "source_mismatch",
  "stale_version",
  "tenant_quota_exceeded",
  "vocabulary_violation",
]);

export interface OpcionesRevisiones {
  demonio: URL;
  origenes: readonly string[];
  sesiones: FuenteDeSesiones;
  idDeSesion(req: IncomingMessage): string | null;
  peticionesPorMinuto?: number;
  /** El registro de actividad (registro.ts): un «acto» por cada acto y por cada subida. */
  registro?: Registro;
  /** Las líneas que esperan a su petición al demonio, para escribirlas al parar (servidor.ts). */
  pendientes?: LineasPendientes;
  /** El plazo del cuerpo de una subida (PLAZO_SUBIDA_MS): un cuerpo que llega a gotas no la retiene más. */
  plazoSubidaMs?: number;
  /** El tope de una descarga (MAX_DESCARGA). */
  maxDescarga?: number;
  /** El plazo de una descarga entera (PLAZO_DESCARGA_MS). */
  plazoDescargaMs?: number;
}

type Objeto = Record<string, unknown>;

const esObjeto = (v: unknown): v is Objeto =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Las que son de nuestro lado a sabiendas: la configuración del demonio, no la persona ni la petición
 * («error»).
 */
export const TIPOS_ERROR: ReadonlySet<string> = new Set(["second_factor_unconfigured"]);

/** Lo que dice la línea de un acto en «tipo» cuando el kind no está en ninguna lista. */
export const TIPO_OTRO = "otro";

/** El kind tal cual venga, sin mirarlo: el de JSON-RPC (error.data.kind) o el de la ruta de blobs. */
function kindCrudo(cuerpo: Objeto): unknown {
  const e = cuerpo["error"];
  if (esObjeto(e)) {
    const datos = e["data"];
    return esObjeto(datos) ? datos["kind"] : undefined;
  }
  return cuerpo["kind"];
}

/** El kind de una negativa del demonio: el de JSON-RPC (error.data.kind) o el de la ruta de blobs. */
export function tipoDe(cuerpo: Objeto): string | null {
  const k = kindCrudo(cuerpo);
  return typeof k === "string" && esIdentificadorMae(k) ? k : null;
}

/**
 * El kind para la línea de un acto: una palabra fija de las listas (TIPOS_DENEGADO, TIPOS_NO_EXISTE,
 * TIPOS_RECHAZADO, TIPOS_ERROR), TIPO_OTRO si el demonio dijo uno que no está en ellas (con su forma o
 * sin ella: nunca su texto), o null si no dijo ninguno. Así se separa un reto que la persona cumple
 * después (mfa_required y una línea «ok» luego) de una negativa que quedó.
 */
export function tipoParaRegistro(cuerpo: Objeto | undefined): TipoDeActo | null {
  if (cuerpo === undefined) return null;
  const k = kindCrudo(cuerpo);
  if (k === undefined || k === null) return null;
  if (
    typeof k === "string" &&
    (TIPOS_DENEGADO.has(k) ||
      TIPOS_NO_EXISTE.has(k) ||
      TIPOS_RECHAZADO.has(k) ||
      TIPOS_ERROR.has(k))
  )
    return k as TipoDeActo;
  return TIPO_OTRO as TipoDeActo;
}

/** El resultado de un kind, para el registro. */
export function resultadoDeTipo(tipo: string): Resultado {
  if (TIPOS_DENEGADO.has(tipo)) return "denegado";
  if (TIPOS_NO_EXISTE.has(tipo)) return "no_existe";
  if (TIPOS_RECHAZADO.has(tipo)) return "rechazado";
  // Uno que no se conoce (y second_factor_unconfigured, la configuración del demonio): error, para
  // que se mire.
  return "error";
}

/**
 * El resultado de lo que se mandó al navegador: `estado`, null si se fue antes; `cuerpo`, la
 * respuesta del demonio que pasó (undefined si la contestó el servidor).
 */
export function resultadoDeRespuesta(estado: number | null, cuerpo: Objeto | undefined): Resultado {
  if (estado === null) return "error";
  if (cuerpo === undefined) return resultadoDe(estado);
  const bien = estado >= 200 && estado < 300;
  if (bien && !("error" in cuerpo)) return "ok";
  const tipo = tipoDe(cuerpo);
  if (tipo !== null) return resultadoDeTipo(tipo);
  return bien ? "error" : resultadoDe(estado);
}

/** Un identificador con su forma, o null. */
const identificador = (v: unknown): string | null =>
  typeof v === "string" && IDENTIFICADOR.test(v) ? v : null;

/**
 * El objeto de un acto en sus parámetros: el primero de CAMPOS_OBJETO que esté (null si ninguno), o
 * undefined si el que está no tiene forma de identificador (la petición no pasa).
 */
export function objetoDe(params: Objeto): string | null | undefined {
  for (const campo of CAMPOS_OBJETO) {
    if (!(campo in params)) continue;
    return identificador(params[campo]) ?? undefined;
  }
  return null;
}

/** Content-Digest: la cabecera, si es una sola huella sha-256 bien formada, y la huella en hex. */
export function digestDe(
  v: string | string[] | undefined,
): { cabecera: string; hex: string } | null {
  if (typeof v !== "string") return null;
  const m = DIGEST.exec(v);
  if (m?.[1] === undefined) return null;
  return { cabecera: v, hex: Buffer.from(m[1], "base64").toString("hex") };
}

/** Lo que el registro necesita saber de una petición mientras se atiende. */
interface Vista {
  de?: { id: string | null; quien: Quien };
  /** El acto, cuando ya se sabe cuál es. */
  acto?: Acto;
  kb?: string;
  objeto?: string | null;
  /** La respuesta del demonio (la que pasó al navegador, o la que ya no le llegó). */
  respuesta?: Objeto;
  /** Su estado HTTP. */
  estadoDemonio?: number;
  /** Lo que contestó el demonio, desde que se le pidió algo. */
  demonio?: DichoDemonio;
}

export function crearRevisiones(o: OpcionesRevisiones): {
  /** true si era una de sus rutas (y ya se contestó, o se contestará). */
  atender(req: IncomingMessage, res: ServerResponse): boolean;
} {
  const origenes = new Set(o.origenes);
  const pedir = o.demonio.protocol === "https:" ? pedirHttps : pedirHttp;
  const porMinuto = o.peticionesPorMinuto ?? PETICIONES_POR_MINUTO;
  const cubos = new Cubos(porMinuto / 60, porMinuto);

  /**
   * La línea del acto, una vez: porque se pasó al demonio, o porque acabó la respuesta sin pasarlo
   * (una negativa de aquí, o el navegador que se fue antes). Pasado al demonio, se escribe cuando
   * acaba esa petición, por donde acabe (contestó, falló, venció el plazo, se cortó): nunca la deja
   * sin escribir que el navegador se vaya, ni que la respuesta no emita «close» (dos en
   * tubería). `cerrada()`: si el navegador ya se fue; entonces no se
   * pide nada al demonio (y la línea dice error, sin estado).
   */
  const alCerrar = (
    req: IncomingMessage,
    res: ServerResponse,
    vista: Vista,
  ): { cerrada: () => boolean; reenviado: (arriba: ClientRequest) => void } => {
    let cerrada = false;
    let reenviado = false;
    let escrita = false;
    /** El navegador se fue antes de que acabara su respuesta: lo que se le escriba después no le llega. */
    let seFueAntes = false;
    const escribir = (): void => {
      if (escrita) return;
      escrita = true;
      o.pendientes?.delete(escribir);
      const registro = o.registro;
      if (registro === undefined || vista.acto === undefined || vista.kb === undefined) return;
      const estado = res.headersSent && !seFueAntes ? res.statusCode : null;
      // Sin navegador pero con la respuesta del demonio: el resultado es el del acto, por la misma
      // regla (su kind, luego su estado); «error», solo si no se sabe nada.
      const resultado =
        estado === null && vista.respuesta !== undefined && vista.estadoDemonio !== undefined
          ? resultadoDeRespuesta(vista.estadoDemonio, vista.respuesta)
          : resultadoDeRespuesta(estado, vista.respuesta);
      const r = vista.respuesta?.["result"];
      // Lo que hizo el demonio, aunque el navegador ya no lo vea: su event_id ata la línea a su
      // registro firmado.
      const hecho =
        vista.respuesta !== undefined && !Object.hasOwn(vista.respuesta, "error") && esObjeto(r)
          ? r
          : undefined;
      const ok = resultado === "ok";
      let objetoActo = vista.objeto ?? null;
      // kb/review.request no nombra ninguno: su objeto es la solicitud que abre.
      if (objetoActo === null && vista.acto === "request" && ok)
        objetoActo = identificador(hecho?.["request_id"]);
      registro.anotar({
        evento: "acto",
        acto: vista.acto,
        kb: vista.kb,
        objeto: objetoActo,
        // Solo si salió bien en el demonio (con la regla de arriba, también sin navegador): una
        // respuesta que no es un éxito no da un id en que fiarse.
        idActo: ok ? identificador(hecho?.["event_id"]) : null,
        // Solo de una negativa: una respuesta buena no tiene kind que decir.
        tipo: ok ? null : tipoParaRegistro(vista.respuesta),
        req,
        sesion: vista.de?.id ?? null,
        quien: vista.de?.quien ?? null,
        resultado,
        estado,
        demonio: vista.demonio ?? null,
      });
    };
    alAcabar(res, () => {
      cerrada = true;
      if (!res.writableFinished) seFueAntes = true;
      if (!reenviado) escribir();
    });
    return {
      // seFue además del aviso: un socket ya destruido avisa de su cierre en una fase posterior del
      // bucle, y una espera (el token) que acaba antes ya vería la conexión cortada.
      cerrada: () => cerrada || seFue(res),
      reenviado: (arriba) => {
        reenviado = true;
        o.pendientes?.add(escribir);
        // En la vuelta siguiente: cuando el demonio corta su respuesta a medias, el «close» de la
        // petición llega antes que el «error» de la respuesta, que es el que manda el 502.
        arriba.once("close", () => {
          setImmediate(escribir);
        });
      },
    };
  };

  /** Las guardas comunes; null si ya se contestó. */
  const guardas = (
    req: IncomingMessage,
    res: ServerResponse,
    tipo: RegExp,
    vista: Vista,
  ): { origen: string; token: () => Promise<string | null> } | null => {
    if (req.method !== "POST") {
      responderJson(res, 405);
      return null;
    }
    const origen = req.headers.origin;
    if (origen === undefined || !desdeElEditor(req, origenes)) {
      responderJson(res, 403);
      return null;
    }
    if (!tipo.test(req.headers["content-type"] ?? "")) {
      responderJson(res, 415);
      return null;
    }
    const id = o.idDeSesion(req);
    const sesion = o.sesiones.de(id);
    if (sesion === null) {
      responderJson(res, 401);
      return null;
    }
    vista.de = { id, quien: sesion.quien };
    if (!cubos.de(sesion.quien.sub).tomar()) {
      responderJson(res, 429);
      return null;
    }
    return { origen, token: () => sesion.token() };
  };

  /**
   * Lo que contesta el demonio a `arriba`, al navegador: solo un objeto JSON con un estado final. Con
   * `cortarSiSeVa` (la subida), si el navegador se va mientras el cuerpo aún va, se corta: el demonio
   * recibe una petición a medias y no guarda nada. Sin él (un acto, ya mandado entero), se espera al demonio:
   * cortar no deshace el acto, solo perdería lo que contestó.
   */
  const contestar = (
    arriba: ClientRequest,
    res: ServerResponse,
    vista: Vista,
    cortarSiSeVa = false,
  ): void => {
    vista.demonio = SIN_RESPUESTA;
    if (cortarSiSeVa)
      alAcabar(res, () => {
        // Solo mientras el cuerpo aún va: entero, el demonio ya lo tiene, y cortar solo perdería lo
        // que contesta.
        if (!res.writableFinished && !arriba.writableFinished) arriba.destroy();
      });
    arriba.on("timeout", () => {
      arriba.destroy(new Error("sin respuesta"));
    });
    arriba.on("error", () => {
      if (!res.headersSent) responderJson(res, 502);
    });
    arriba.on("response", (r) => {
      vista.demonio = dichoDemonio(r.headers);
      const trozos: Buffer[] = [];
      let largo = 0;
      r.on("data", (t: Buffer) => {
        largo += t.length;
        if (largo > MAX_RESPUESTA) {
          r.destroy();
          if (!res.headersSent) responderJson(res, 502);
          return;
        }
        trozos.push(t);
      });
      // Una respuesta cortada a medias no es una respuesta.
      r.on("error", () => {
        if (!res.headersSent) responderJson(res, 502);
      });
      r.on("end", () => {
        if (res.headersSent) return;
        const estado = r.statusCode ?? 0;
        const respuesta = objeto(Buffer.concat(trozos));
        // Solo un estado final de éxito o de negativa (ni 1xx ni redirecciones) con un objeto JSON.
        if (
          estado < 200 ||
          (estado >= 300 && estado < 400) ||
          estado > 599 ||
          !/^application\/json\s*(?:;|$)/i.test(r.headers["content-type"] ?? "") ||
          respuesta === null
        ) {
          responderJson(res, 502);
          return;
        }
        vista.respuesta = respuesta;
        vista.estadoDemonio = estado;
        // Tal cual: las negativas también (kind y sus datos), y mfa_required y
        // reauthentication_required con ellas, para que el editor pida lo que falte.
        responderJson(res, estado, respuesta);
      });
    });
  };

  const revisar = (req: IncomingMessage, res: ServerResponse): void => {
    const vista: Vista = {};
    const linea = alCerrar(req, res, vista);
    const g = guardas(req, res, /^application\/json\s*(?:;|$)/i, vista);
    if (g === null) return;
    void (async () => {
      const crudo = await leerCuerpo(req, MAX_REVISION);
      if (crudo === null) {
        responderJson(res, 413);
        return;
      }
      const cuerpo = objeto(crudo);
      if (cuerpo === null) {
        responderJson(res, 400);
        return;
      }
      const metodo = cuerpo["method"];
      if (typeof metodo !== "string" || !METODOS_REVISION.has(metodo)) {
        responderJson(res, 403);
        return;
      }
      // Todos llevan kb_id (ADR-113, E9): sin uno que valga, nada al demonio. Salvo los SIN_KB, que
      // no llevan más que limit y cursor.
      const params = cuerpo["params"];
      // Solo con los parámetros que manda el editor (src/comun/parametros-revision.ts): con otro, 400 sin
      // preguntar al demonio.
      if (!esObjeto(params) || !paramsRevisionValen(metodo, params)) {
        responderJson(res, 400);
        return;
      }
      let kb: string | null = null;
      if (SIN_KB.has(metodo)) {
        if (!paramsSinKbValen(params)) {
          responderJson(res, 400);
          return;
        }
      } else {
        const k = params["kb_id"];
        if (typeof k !== "string" || !esKbId(k)) {
          responderJson(res, 400);
          return;
        }
        kb = k;
      }
      const acto = ACTOS.get(metodo);
      if (acto !== undefined) {
        // Un acto es siempre de una KB (ninguno es SIN_KB; lo dice una prueba).
        const objetoActo = objetoDe(params);
        if (objetoActo === undefined || kb === null) {
          responderJson(res, 400);
          return;
        }
        vista.acto = acto;
        vista.kb = kb;
        vista.objeto = objetoActo;
      }
      const token = await g.token();
      if (token === null) {
        responderJson(res, 401);
        return;
      }
      if (linea.cerrada()) return;
      // Vuelto a escribir con lo comprobado y nada más: otra clave del cuerpo no llega al demonio.
      const salida = Buffer.from(
        JSON.stringify({
          jsonrpc: "2.0",
          ...(Object.hasOwn(cuerpo, "id") ? { id: cuerpo["id"] } : {}),
          method: metodo,
          params,
        }),
      );
      const arriba = pedir({
        ...alDemonio(o.demonio, "/"),
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          Origin: g.origen,
          "Content-Type": "application/json",
          "Content-Length": String(salida.length),
        },
      });
      linea.reenviado(arriba);
      contestar(arriba, res, vista);
      arriba.end(salida);
    })().catch((e: unknown) => {
      avisarFallo("revisiones", e);
      if (!res.headersSent) responderJson(res, 502);
    });
  };

  const subir = (req: IncomingMessage, res: ServerResponse, kb: string): void => {
    const digest = digestDe(req.headers["content-digest"]);
    // Toda subida va al registro, también las que se niegan antes de ver la sesión (sin persona).
    const vista: Vista = { acto: "subir_pdf", kb, objeto: digest?.hex ?? null };
    const linea = alCerrar(req, res, vista);
    // Una conexión por subida: lo que no se lea de un cuerpo (una negativa antes de leerlo, o
    // pasado el tope) no se lee después para seguir con la conexión.
    res.setHeader("Connection", "close");
    const g = guardas(req, res, /^application\/pdf\s*(?:;|$)/i, vista);
    if (g === null) return;
    if (digest === null) {
      responderJson(res, 400);
      return;
    }
    const declarado = req.headers["content-length"];
    if (declarado !== undefined && !/^\d{1,15}$/.test(declarado)) {
      responderJson(res, 400);
      return;
    }
    /** Pasado el tope: 413 (y la conexión se cierra: lo que quede del cuerpo no se lee). */
    const demasiado = () => {
      if (!res.headersSent) responderJson(res, 413);
    };
    if (declarado !== undefined && Number(declarado) > MAX_PDF) {
      demasiado();
      return;
    }
    void (async () => {
      const token = await g.token();
      if (token === null) {
        responderJson(res, 401);
        return;
      }
      if (linea.cerrada()) return;
      const arriba = pedir({
        ...alDemonio(o.demonio, `/kb/${kb}/blobs`),
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          Origin: g.origen,
          "Content-Type": "application/pdf",
          "Content-Digest": digest.cabecera,
          // Normalizado: «0010» llega como «10».
          ...(declarado === undefined ? {} : { "Content-Length": String(Number(declarado)) }),
        },
      });
      linea.reenviado(arriba);
      contestar(arriba, res, vista, true);
      // El cuerpo, a trozos y contado: pasado MAX_PDF, el demonio recibe una petición cortada (no
      // guarda nada: le faltan bytes) y el navegador, 413.
      let llevados = 0;
      let cortado = false;
      const plazo = setTimeout(() => {
        if (cortado) return;
        cortado = true;
        if (!res.headersSent) responderJson(res, 408);
        arriba.destroy();
        req.destroy();
      }, o.plazoSubidaMs ?? PLAZO_SUBIDA_MS);
      plazo.unref();
      req.on("data", (t: Buffer) => {
        if (cortado) return;
        llevados += t.length;
        if (llevados > MAX_PDF) {
          cortado = true;
          demasiado();
          arriba.destroy();
          return;
        }
        if (!arriba.write(t)) {
          req.pause();
          arriba.once("drain", () => req.resume());
        }
      });
      req.on("end", () => {
        clearTimeout(plazo);
        if (!cortado) arriba.end();
      });
      req.on("error", () => {
        clearTimeout(plazo);
        arriba.destroy();
      });
    })().catch((e: unknown) => {
      avisarFallo("subida", e);
      if (!res.headersSent) responderJson(res, 502);
    });
  };

  /** Las descargas en curso de cada persona (MAX_DESCARGAS_POR_PERSONA). */
  const enCurso = new Map<string, number>();
  /** Las imágenes en curso de cada persona (MAX_IMAGENES_POR_PERSONA). */
  const imagenesEnCurso = new Map<string, number>();

  /**
   * Un adjunto, del demonio al navegador: solo un PDF (lo dice su tipo y lo dicen sus primeros
   * bytes), en flujo, con tope (MAX_DESCARGA) y plazo (PLAZO_DESCARGA_MS), con las cabeceras de aquí:
   * una descarga, en un sandbox, y que no se guarda (son documentos aprobados: tras salir, o tras
   * perder el acceso, no queda una copia en la caché del navegador). Del demonio pasa su tamaño; sus
   * negativas, con su estado (401, 403, 404, 405) y su objeto JSON; lo demás, 502. La página lo pide
   * con fetch (X-Mae-Web).
   *
   * Sin X-Mae-Web, lo que enlaza una página: el navegador tiene que decir que la pide esta misma
   * página (Sec-Fetch-Site: same-origin; sin la cabecera, no). Un <img> (Sec-Fetch-Dest image), solo
   * una imagen; un enlace que se abre (document), una imagen o un PDF: downloadKind. Una
   * imagen, con cabecerasDeImagen; un PDF, como el del editor (una descarga, y sus primeros bytes, los
   * de un PDF). Un 403 (quien no puede leer la KB), un 404, un 405 u otro tipo, un 404 igual y vacío:
   * quien no puede leer la KB no sabe si el adjunto existe. Un enlace de otro sitio no pasa. Con el token de la persona,
   * como todo: el demonio decide con él si puede leer la KB (y lo publicado, ADR-113 enmienda 5).
   */
  const descargar = (
    req: IncomingMessage,
    res: ServerResponse,
    kb: string,
    huella: string,
  ): void => {
    const vista: { de?: { id: string | null; quien: Quien }; demonio?: DichoDemonio } = {};
    /** El cuerpo se cortó a medias (el demonio, el tope o el plazo): la descarga no está entera. */
    let cortada = false;
    /** Una imagen que el demonio negó (403) y se contestó como una que no existe: al registro, negada. */
    let negadaComoNoExiste = false;
    const max = o.maxDescarga ?? MAX_DESCARGA;
    alAcabar(res, () => {
      const registro = o.registro;
      if (registro === undefined) return;
      const enviado = res.headersSent;
      registro.anotar({
        evento: "lectura",
        req,
        sesion: vista.de?.id ?? null,
        quien: vista.de?.quien ?? null,
        kb,
        objeto: huella,
        pagina: "adjunto",
        resultado: negadaComoNoExiste
          ? "denegado"
          : !enviado || cortada || !res.writableFinished
            ? "error"
            : resultadoDe(res.statusCode),
        estado: enviado ? res.statusCode : null,
        demonio: vista.demonio ?? null,
      });
    });
    if (req.method !== "GET" && req.method !== "HEAD") {
      responderJson(res, 405);
      return;
    }
    // Una petición GET del mismo origen no lleva Origin: si lo lleva, tiene que ser uno de los del
    // editor. X-Mae-Web obliga a la comprobación previa de CORS a quien pida desde otro origen.
    const origen = req.headers.origin;
    const sitio = req.headers["sec-fetch-site"];
    const destino = req.headers["sec-fetch-dest"];
    // Quién la pide: el editor con fetch (X-Mae-Web: un PDF, con sus negativas); o, sin X-Mae-Web,
    // esta misma página (Sec-Fetch-Site: same-origin): un <img> (una imagen) o un enlace que se abre
    // (una imagen, o un PDF que se descarga). Lo que no dice el navegador, no pasa.
    const mode: DownloadMode | null =
      req.headers["x-mae-web"] === "1"
        ? "editor"
        : sitio !== "same-origin"
          ? null
          : destino === "image"
            ? "image"
            : destino === "document"
              ? "link"
              : null;
    if (
      (origen !== undefined && !origenes.has(origen)) ||
      (sitio !== undefined && sitio !== "same-origin") ||
      mode === null
    ) {
      responderJson(res, 403);
      return;
    }
    const id = o.idDeSesion(req);
    // Una imagen no cuenta como actividad: el navegador la pide solo al repintar la página (también
    // con los cambios de otros) y un <img> no puede poner cabeceras; lo de la persona, se avisa aparte.
    const sesion = o.sesiones.de(id, { actividad: mode !== "image" });
    if (sesion === null) {
      responderJson(res, 401);
      return;
    }
    vista.de = { id, quien: sesion.quien };
    if (!cubos.de(sesion.quien.sub).tomar()) {
      responderJson(res, 429);
      return;
    }
    const sub = sesion.quien.sub;
    // Las imágenes, con su cuenta y su tope: una página llena de ellas no deja sin descargas.
    const [cuenta, tope] =
      mode === "image"
        ? [imagenesEnCurso, MAX_IMAGENES_POR_PERSONA]
        : [enCurso, MAX_DESCARGAS_POR_PERSONA];
    if ((cuenta.get(sub) ?? 0) >= tope) {
      responderJson(res, 429);
      return;
    }
    cuenta.set(sub, (cuenta.get(sub) ?? 0) + 1);
    alAcabar(res, () => {
      const n = (cuenta.get(sub) ?? 1) - 1;
      if (n <= 0) cuenta.delete(sub);
      else cuenta.set(sub, n);
    });
    void (async () => {
      const token = await sesion.token();
      if (token === null) {
        responderJson(res, 401);
        return;
      }
      if (seFue(res)) return;
      const arriba = pedir({
        ...alDemonio(o.demonio, `/kb/${kb}/blobs/${huella}`),
        method: req.method,
        headers: { Authorization: `Bearer ${token}` },
      });
      vista.demonio = SIN_RESPUESTA;
      /**
       * Cortar la descarga: antes de mandar nada, un 502; ya empezada, el navegador ve una descarga
       * rota y el registro un error.
       */
      const cortar = () => {
        arriba.destroy();
        if (res.writableEnded) return;
        if (!res.headersSent) {
          responderJson(res, 502);
          return;
        }
        cortada = true;
        res.destroy();
      };
      // Si el navegador se va, no se espera al demonio.
      alAcabar(res, () => {
        if (!res.writableFinished) arriba.destroy();
      });
      arriba.on("timeout", () => {
        arriba.destroy(new Error("sin respuesta"));
      });
      arriba.on("error", cortar);
      arriba.on("response", (r) => {
        vista.demonio = dichoDemonio(r.headers);
        const estado = r.statusCode ?? 0;
        const tipo = (r.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
        const kind = downloadKind(mode, tipo);
        // Sin X-Mae-Web, la negativa no dice nada: ni si la KB existe, ni si el adjunto está.
        const opaque = mode !== "editor";
        if (opaque && (estado !== 200 || kind === null)) {
          r.destroy();
          // 401: el token de la persona ya no vale (el demonio lo mira antes que la KB: no dice
          // nada de ella). Lo que dice algo del adjunto o de la KB, un 404 igual para todo.
          if (estado === 401) responderJson(res, 401);
          else if (estado === 200 || estado === 403 || estado === 404 || estado === 405) {
            negadaComoNoExiste = estado === 403;
            responderJson(res, 404);
          } else responderJson(res, 502);
          return;
        }
        if (estado === 200) {
          const largo = r.headers["content-length"];
          if (
            kind === null ||
            (largo !== undefined && (!/^\d{1,15}$/.test(largo) || Number(largo) > max))
          ) {
            r.destroy();
            responderJson(res, 502);
            return;
          }
          const asImage = kind === "image";
          const cabeceras = asImage
            ? cabecerasDeImagen(tipo, huella, largo)
            : {
                "Content-Type": "application/pdf",
                ...(largo === undefined ? {} : { "Content-Length": String(Number(largo)) }),
                "Content-Disposition": `attachment; filename="${huella}.pdf"`,
                "Cache-Control": "private, no-store",
                "X-Content-Type-Options": "nosniff",
                "Content-Security-Policy": "sandbox; default-src 'none'",
                "Referrer-Policy": "no-referrer",
                "Cross-Origin-Resource-Policy": "same-origin",
                Vary: "Cookie",
              };
          if (req.method === "HEAD") {
            r.resume();
            res.writeHead(200, cabeceras).end();
            return;
          }
          // Desde aquí cuenta el plazo de toda la descarga, no la inactividad del socket: un navegador
          // que lee despacio (la contrapresión para al demonio) no la corta, uno que no acaba, sí.
          arriba.setTimeout(0);
          const plazo = setTimeout(cortar, o.plazoDescargaMs ?? PLAZO_DESCARGA_MS);
          plazo.unref();
          alAcabar(res, () => {
            clearTimeout(plazo);
          });
          /** Los primeros bytes, hasta ver si empiezan como un PDF (una imagen no los espera). */
          let principio: Buffer | null = asImage ? null : Buffer.alloc(0);
          if (asImage) res.writeHead(200, cabeceras);
          let llevados = 0;
          const pasar = (t: Buffer) => {
            if (!res.write(t)) {
              r.pause();
              res.once("drain", () => r.resume());
            }
          };
          r.on("data", (t: Buffer) => {
            if (cortada) return;
            llevados += t.length;
            if (llevados > max) {
              cortar();
              return;
            }
            if (principio === null) {
              pasar(t);
              return;
            }
            principio = Buffer.concat([principio, t]);
            if (principio.length < FIRMA_PDF.length) return;
            if (!principio.subarray(0, FIRMA_PDF.length).equals(FIRMA_PDF)) {
              r.destroy();
              responderJson(res, 502);
              return;
            }
            res.writeHead(200, cabeceras);
            const b = principio;
            principio = null;
            pasar(b);
          });
          r.on("end", () => {
            if (cortada) return;
            // Menos bytes que la firma de un PDF: no es un PDF.
            if (principio !== null) {
              if (!res.headersSent) responderJson(res, 502);
              return;
            }
            res.end();
          });
          r.on("error", cortar);
          return;
        }
        // Una negativa: su estado si es una de las que el editor entiende, con su objeto JSON (corto).
        const negativa =
          estado === 401 || estado === 403 || estado === 404 || estado === 405 ? estado : 502;
        const trozos: Buffer[] = [];
        let largo = 0;
        r.on("data", (t: Buffer) => {
          largo += t.length;
          if (largo > MAX_REVISION) {
            r.destroy();
            if (!res.headersSent) responderJson(res, 502);
            return;
          }
          trozos.push(t);
        });
        r.on("error", () => {
          if (!res.headersSent) responderJson(res, 502);
        });
        r.on("end", () => {
          if (res.headersSent) return;
          const cuerpo = negativa === 502 ? null : objeto(Buffer.concat(trozos));
          responderJson(res, negativa, cuerpo ?? undefined);
        });
      });
      arriba.end();
    })().catch((e: unknown) => {
      avisarFallo("descarga", e);
      if (!res.headersSent) responderJson(res, 502);
    });
  };

  const atender = (req: IncomingMessage, res: ServerResponse): boolean => {
    // La dirección, ya (registro.ts): la línea puede escribirse con el socket destruido.
    recordarDireccion(req);
    const url = req.url ?? "";
    if (url === RUTA_REVISION) {
      revisar(req, res);
      return true;
    }
    const descarga = /^\/_\/kb\/([^/?#]+)\/blobs\/([^/?#]+)$/.exec(url);
    if (descarga !== null) {
      const [, kbD = "", huella = ""] = descarga;
      if (!esKbId(kbD) || !HUELLA.test(huella)) return false;
      descargar(req, res, kbD, huella);
      return true;
    }
    const kb = /^\/_\/kb\/([^/?#]+)\/blobs$/.exec(url)?.[1];
    if (kb === undefined || !esKbId(kb)) return false;
    subir(req, res, kb);
    return true;
  };
  return { atender };
}
