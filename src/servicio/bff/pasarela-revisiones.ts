// SPDX-License-Identifier: GPL-3.0-or-later
// La revisión de documentos de MAE (ADR-113, enmienda 4: revisiones, aprobaciones, entrada en
// vigor, PDF firmados) a través del servidor, con el token de la persona (ADR-0005, enmienda del
// 2026-11-25). El navegador no ve nunca un token.
//
// - POST /_/kb/review: un objeto JSON-RPC de kb/review.* (una lista cerrada, METODOS_REVISION), al
//   demonio en POST /, como /_/kb/query (pasarela.ts). Las lecturas (status, pending, in_force,
//   events) pasan sin más; cada acto (ACTOS) pasa igual y además va al registro de actividad
//   (evento «acto»).
// - POST /_/kb/<kb-id>/blobs: los bytes de un PDF, al demonio en POST /kb/<kb-id>/blobs (ADR-115),
//   con su Content-Digest (sha-256) tal cual, sin guardarlos enteros en memoria y con un tope
//   (MAX_PDF). También va al registro (acto «subir_pdf», con la huella que declara Content-Digest).
//
// Las dos, con las guardas de /_/kb/query: una página del editor (el Origin exacto, Sec-Fetch-Site
// y X-Mae-Web), una sesión viva y un tope de peticiones por persona. Lo que vuelve del demonio pasa
// con su estado solo si es un objeto JSON (nunca su HTML ni sus cabeceras); si no, 502. Sus
// negativas pasan sin tocar: el editor decide con error.data.kind, también con mfa_required y
// reauthentication_required (pedir un segundo factor reciente antes de un acto aún no está:
// docs/despliegue.org, «Lo siguiente»).
//
// Al registro no va nunca texto libre: ni un comentario, ni un motivo, ni el nombre de un conjunto,
// ni nada de lo que conteste el demonio salvo un identificador con forma de identificador
// (IDENTIFICADOR).
import type { ClientRequest, IncomingMessage, ServerResponse } from "node:http";
import { request as pedirHttp } from "node:http";
import { request as pedirHttps } from "node:https";
import {
  alDemonio,
  Cubos,
  desdeElEditor,
  leerCuerpo,
  responderJson,
  type FuenteDeSesiones,
} from "./guardas.ts";
import { objeto, PETICIONES_POR_MINUTO, resultadoDe } from "./pasarela.ts";
import {
  dichoDemonio,
  SIN_RESPUESTA,
  type Acto,
  type DichoDemonio,
  type Registro,
  type Resultado,
} from "./registro.ts";
import { esKbId } from "./rutas.ts";
import type { Quien } from "../../editor/oidc.ts";

export const RUTA_REVISION = "/_/kb/review";

/** Los métodos que solo leen: pasan al demonio sin ir al registro. */
export const LECTURAS: ReadonlySet<string> = new Set([
  "kb/review.status",
  "kb/review.pending",
  "kb/review.in_force",
  "kb/review.events",
]);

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
 * (attach_rendered_pdf, attach_controlled_copy, delete_attachment…) no pasan hasta que haya un caso
 * de uso que los pida. annul_attachment sí: es la única forma de corregir un PDF adjuntado por
 * error.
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

/**
 * Un identificador para el registro (revision_id, request_id, node_id, event_id: opacos para MAE):
 * de 1 a 128 caracteres de una lista corta, sin espacios. Lo que no tenga esta forma no va al
 * registro.
 */
export const IDENTIFICADOR = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
/** Un kind de MAE: solo un identificador, nunca texto. */
const TIPO = /^[a-z][a-z0-9_]{0,63}$/;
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
]);
/** Las que dicen que lo nombrado no existe: «no_existe». Las demás, «error». */
export const TIPOS_NO_EXISTE: ReadonlySet<string> = new Set([
  "unknown_request",
  "unknown_revision",
  "node_not_in_kb",
  "blob_missing",
]);

export interface OpcionesRevisiones {
  demonio: URL;
  origenes: readonly string[];
  sesiones: FuenteDeSesiones;
  idDeSesion(req: IncomingMessage): string | null;
  peticionesPorMinuto?: number;
  /** El registro de actividad (registro.ts): un «acto» por cada acto y por cada subida. */
  registro?: Registro;
  /** El plazo del cuerpo de una subida (PLAZO_SUBIDA_MS): un cuerpo que llega a gotas no la retiene más. */
  plazoSubidaMs?: number;
}

type Objeto = Record<string, unknown>;

const esObjeto = (v: unknown): v is Objeto =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** El kind de una negativa del demonio: el de JSON-RPC (error.data.kind) o el de la ruta de blobs. */
export function tipoDe(cuerpo: Objeto): string | null {
  const e = cuerpo["error"];
  let k: unknown;
  if (esObjeto(e)) {
    const datos = e["data"];
    k = esObjeto(datos) ? datos["kind"] : undefined;
  } else k = cuerpo["kind"];
  return typeof k === "string" && TIPO.test(k) ? k : null;
}

/** El resultado de un kind, para el registro. */
export function resultadoDeTipo(tipo: string): Resultado {
  if (TIPOS_DENEGADO.has(tipo)) return "denegado";
  if (TIPOS_NO_EXISTE.has(tipo)) return "no_existe";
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
  /** La respuesta del demonio que pasó al navegador. */
  respuesta?: Objeto;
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
   * Al cerrarse la respuesta: el acto al registro, si ya se sabe cuál (con lo que se mandó, o como
   * un error sin estado si el navegador se fue antes). Devuelve si la respuesta ya se cerró:
   * entonces no se pide nada al demonio (un acto sin su línea).
   */
  const alCerrar = (req: IncomingMessage, res: ServerResponse, vista: Vista): (() => boolean) => {
    let cerrada = false;
    res.once("close", () => {
      cerrada = true;
      const registro = o.registro;
      if (registro === undefined || vista.acto === undefined || vista.kb === undefined) return;
      const estado = res.headersSent ? res.statusCode : null;
      const resultado = resultadoDeRespuesta(estado, vista.respuesta);
      const r = vista.respuesta?.["result"];
      const hecho = esObjeto(r) ? r : undefined;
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
        idActo: ok ? identificador(hecho?.["event_id"]) : null,
        req,
        sesion: vista.de?.id ?? null,
        quien: vista.de?.quien ?? null,
        resultado,
        estado,
        demonio: vista.demonio ?? null,
      });
    });
    return () => cerrada;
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

  /** Lo que contesta el demonio a `arriba`, al navegador: solo un objeto JSON con un estado final. */
  const contestar = (arriba: ClientRequest, res: ServerResponse, vista: Vista): void => {
    vista.demonio = SIN_RESPUESTA;
    // Si el navegador se va, no se espera al demonio.
    res.on("close", () => {
      if (!res.writableFinished) arriba.destroy();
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
        // Tal cual: las negativas también (kind y sus datos), y mfa_required y
        // reauthentication_required con ellas, para que el editor pida lo que falte.
        responderJson(res, estado, respuesta);
      });
    });
  };

  const revisar = (req: IncomingMessage, res: ServerResponse): void => {
    const vista: Vista = {};
    const cerrada = alCerrar(req, res, vista);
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
      // Todos llevan kb_id (ADR-113, E9): sin uno que valga, nada al demonio.
      const params = cuerpo["params"];
      if (!esObjeto(params) || typeof params["kb_id"] !== "string" || !esKbId(params["kb_id"])) {
        responderJson(res, 400);
        return;
      }
      const acto = ACTOS.get(metodo);
      if (acto !== undefined) {
        const objetoActo = objetoDe(params);
        if (objetoActo === undefined) {
          responderJson(res, 400);
          return;
        }
        vista.acto = acto;
        vista.kb = params["kb_id"];
        vista.objeto = objetoActo;
      }
      const token = await g.token();
      if (token === null) {
        responderJson(res, 401);
        return;
      }
      if (cerrada()) return;
      const salida = Buffer.from(JSON.stringify(cuerpo));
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
      contestar(arriba, res, vista);
      arriba.end(salida);
    })().catch(() => {
      if (!res.headersSent) responderJson(res, 502);
    });
  };

  const subir = (req: IncomingMessage, res: ServerResponse, kb: string): void => {
    const digest = digestDe(req.headers["content-digest"]);
    // Toda subida va al registro, también las que se niegan antes de ver la sesión (sin persona).
    const vista: Vista = { acto: "subir_pdf", kb, objeto: digest?.hex ?? null };
    const cerrada = alCerrar(req, res, vista);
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
      if (cerrada()) return;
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
      contestar(arriba, res, vista);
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
    })().catch(() => {
      if (!res.headersSent) responderJson(res, 502);
    });
  };

  const atender = (req: IncomingMessage, res: ServerResponse): boolean => {
    const url = req.url ?? "";
    if (url === RUTA_REVISION) {
      revisar(req, res);
      return true;
    }
    const kb = /^\/_\/kb\/([^/?#]+)\/blobs$/.exec(url)?.[1];
    if (kb === undefined || !esKbId(kb)) return false;
    subir(req, res, kb);
    return true;
  };
  return { atender };
}
