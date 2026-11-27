// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que el editor pide al demonio por HTTP, a través del servidor y con el token de la persona
// (ADR-0005, enmienda del 2026-11-21): el navegador no ve nunca un token.
//
// - POST /_/kb/query: un objeto JSON-RPC de una lista cerrada de métodos (el editor solo usa
//   kb/query.my_kbs), al demonio en POST /.
// - POST /_/identity/challenge y /_/identity/bind: la vinculación de la clave (la página de la clave),
//   un objeto JSON, al demonio en la misma ruta.
//
// - GET /_/yo: quién es la sesión (el emisor, el sujeto y su nombre), la audiencia del demonio y su token
//   anti-CSRF (para «Salir»):
//   lo que el SharedWorker del editor necesita para su estado y para el reto de la vinculación, que la
//   pestaña firma con el emisor y el sujeto de la sesión. Sin sesión, 401.
//
// Las tres de POST, como el ticket (ws.ts): una página del editor (el Origin exacto, Sec-Fetch-Site y X-Mae-Web),
// una sesión viva, un tope de peticiones por persona y un cuerpo pequeño. Al demonio va el objeto ya leído
// y vuelto a escribir (nada de lo que traiga el cuerpo además de un objeto JSON), con Authorization:
// Bearer y el Origin del navegador. La respuesta del demonio vuelve con su estado si es JSON y cabe (sus
// negativas dicen kind y field, y el editor los lee); si no, 502.
import { request as pedirHttp, type IncomingMessage, type ServerResponse } from "node:http";
import { request as pedirHttps } from "node:https";
import {
  alDemonio,
  Cubos,
  desdeElEditor,
  leerCuerpo,
  responderJson,
  type FuenteDeSesiones,
} from "./guardas.ts";
import type { Quien } from "../../editor/oidc.ts";
import {
  dichoDemonio,
  SIN_RESPUESTA,
  type DichoDemonio,
  type Registro,
  type Resultado,
} from "./registro.ts";

/**
 * Los métodos de kb/query.* que el editor puede pedir: mis KB, y para el almacén de documentos
 * controlados las revisiones de un nodo (kb/query.revisions) y una revisión con sus actos y sus
 * adjuntos (kb/query.get con params.revision; consultaPermitida).
 */
export const METODOS_CONSULTA: ReadonlySet<string> = new Set([
  "kb/query.my_kbs",
  "kb/query.revisions",
  "kb/query.get",
]);

/**
 * Si una consulta pasa: un método de METODOS_CONSULTA y, en kb/query.get, solo la de una revisión
 * (params.revision, un texto). El texto vivo de un nodo no va por aquí: el editor lo tiene por /ws.
 */
export function consultaPermitida(cuerpo: Record<string, unknown>): boolean {
  const metodo = cuerpo["method"];
  if (typeof metodo !== "string" || !METODOS_CONSULTA.has(metodo)) return false;
  if (metodo !== "kb/query.get") return true;
  const params = cuerpo["params"];
  return (
    typeof params === "object" &&
    params !== null &&
    !Array.isArray(params) &&
    typeof (params as Record<string, unknown>)["revision"] === "string" &&
    (params as Record<string, unknown>)["revision"] !== ""
  );
}
export const PETICIONES_POR_MINUTO = 120;
export const RUTA_YO = "/_/yo";
const MAX_CONSULTA = 64 * 1024;
const MAX_IDENTIDAD = 16 * 1024;
const MAX_RESPUESTA = 256 * 1024;

/** Las rutas: la del editor → la del demonio, y lo más que puede traer el cuerpo. */
const RUTAS: ReadonlyMap<string, { demonio: string; max: number }> = new Map([
  ["/_/kb/query", { demonio: "/", max: MAX_CONSULTA }],
  ["/_/identity/challenge", { demonio: "/identity/challenge", max: MAX_IDENTIDAD }],
  ["/_/identity/bind", { demonio: "/identity/bind", max: MAX_IDENTIDAD }],
]);

export interface OpcionesPasarela {
  demonio: URL;
  /** El emisor OIDC de las sesiones (el iss de sus tokens). */
  emisor: string;
  /**
   * La audiencia del demonio (su canonical_resource_uri, la de los tokens): la que la página de la
   * clave firma con el reto. De la configuración del servidor, nunca de lo que diga el demonio.
   */
  audiencia: string;
  origenes: readonly string[];
  /** Las KB en las que el editor firma cada edición: van en /_/yo («firmar»). */
  firmar?: readonly string[];
  sesiones: FuenteDeSesiones;
  idDeSesion(req: IncomingMessage): string | null;
  peticionesPorMinuto?: number;
  /**
   * El registro de actividad (registro.ts): una «vinculacion» por cada /_/identity/bind de una sesión
   * viva, con el estado que se mandó. Nada del cuerpo (ni la huella de la clave ni la firma).
   */
  registro?: Registro;
}

/** El resultado de un estado, para el registro. */
export function resultadoDe(estado: number): Resultado {
  if (estado >= 200 && estado < 300) return "ok";
  if (estado === 401 || estado === 403) return "denegado";
  if (estado === 404) return "no_existe";
  return "error";
}

/** Un objeto JSON, o null si el texto no lo es. */
export function objeto(b: Buffer): Record<string, unknown> | null {
  try {
    const v = JSON.parse(b.toString("utf8")) as unknown;
    return typeof v === "object" && v !== null && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function crearPasarela(o: OpcionesPasarela): {
  /** true si era una de sus rutas (y ya se contestó, o se contestará). */
  atender(req: IncomingMessage, res: ServerResponse): boolean;
} {
  const origenes = new Set(o.origenes);
  const pedir = o.demonio.protocol === "https:" ? pedirHttps : pedirHttp;
  const porMinuto = o.peticionesPorMinuto ?? PETICIONES_POR_MINUTO;
  const cubos = new Cubos(porMinuto / 60, porMinuto);

  const yo = (req: IncomingMessage, res: ServerResponse): void => {
    if (req.method !== "GET") {
      responderJson(res, 405);
      return;
    }
    // Un GET del mismo origen no siempre lleva Origin; la cabecera propia obliga a la comprobación
    // previa de CORS desde otro, y Sec-Fetch-Site lo dice si el navegador lo manda.
    const origen = req.headers.origin;
    const sitio = req.headers["sec-fetch-site"];
    if (
      req.headers["x-mae-web"] !== "1" ||
      (sitio !== undefined && sitio !== "same-origin") ||
      (origen !== undefined && !origenes.has(origen))
    ) {
      responderJson(res, 403);
      return;
    }
    const sesion = o.sesiones.de(o.idDeSesion(req));
    if (sesion === null) {
      responderJson(res, 401);
      return;
    }
    const q = sesion.quien;
    responderJson(res, 200, {
      iss: o.emisor,
      aud: o.audiencia,
      sub: q.sub,
      ...(q.nombre === undefined ? {} : { nombre: q.nombre }),
      ...(q.usuario === undefined ? {} : { usuario: q.usuario }),
      csrf: sesion.csrf,
      firmar: [...(o.firmar ?? [])],
    });
  };

  const atender = (req: IncomingMessage, res: ServerResponse): boolean => {
    if (req.url === RUTA_YO) {
      yo(req, res);
      return true;
    }
    const ruta = RUTAS.get(req.url ?? "");
    if (ruta === undefined) return false;
    // Cada /_/identity/bind va al registro (registro.ts), con lo que se le conteste, al cerrarse la
    // respuesta: también las negativas de antes de ver la sesión (405, 403, 415, 401), sin persona, y
    // si el navegador se fue antes (el demonio puede haberla hecho igual), como un error sin estado.
    const vista: { de?: { id: string | null; quien: Quien }; demonio?: DichoDemonio } = {};
    if (req.url === "/_/identity/bind" && o.registro !== undefined) {
      const registro = o.registro;
      res.once("close", () => {
        const enviado = res.headersSent;
        registro.anotar({
          evento: "vinculacion",
          req,
          sesion: vista.de?.id ?? null,
          quien: vista.de?.quien ?? null,
          resultado: enviado ? resultadoDe(res.statusCode) : "error",
          estado: enviado ? res.statusCode : null,
          demonio: vista.demonio ?? null,
        });
      });
    }
    if (req.method !== "POST") {
      responderJson(res, 405);
      return true;
    }
    const origen = req.headers.origin;
    if (origen === undefined || !desdeElEditor(req, origenes)) {
      responderJson(res, 403);
      return true;
    }
    if (!/^application\/json\s*(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
      responderJson(res, 415);
      return true;
    }
    const id = o.idDeSesion(req);
    const sesion = o.sesiones.de(id);
    if (sesion === null) {
      responderJson(res, 401);
      return true;
    }
    vista.de = { id, quien: sesion.quien };
    if (!cubos.de(sesion.quien.sub).tomar()) {
      responderJson(res, 429);
      return true;
    }
    void (async () => {
      const crudo = await leerCuerpo(req, ruta.max);
      if (crudo === null) {
        responderJson(res, 413);
        return;
      }
      const cuerpo = objeto(crudo);
      if (cuerpo === null) {
        responderJson(res, 400);
        return;
      }
      if (ruta.demonio === "/") {
        if (!consultaPermitida(cuerpo)) {
          responderJson(res, 403);
          return;
        }
      }
      const token = await sesion.token();
      if (token === null) {
        responderJson(res, 401);
        return;
      }
      const salida = Buffer.from(JSON.stringify(cuerpo));
      const arriba = pedir({
        ...alDemonio(o.demonio, ruta.demonio),
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          Origin: origen,
          "Content-Type": "application/json",
          "Content-Length": String(salida.length),
        },
      });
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
          responderJson(res, estado, respuesta);
        });
      });
      arriba.end(salida);
    })().catch(() => {
      if (!res.headersSent) responderJson(res, 502);
    });
    return true;
  };
  return { atender };
}
