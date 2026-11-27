// SPDX-License-Identifier: GPL-3.0-or-later
// El servidor del lector (ADR-0005, enmienda del 2026-11-21): la
// sesión bajo /_/ y el lector en lo demás (/kb/…, /site-assets/…), con la sesión de la cookie.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createServerTls } from "node:https";
import type { Duplex } from "node:stream";
import { COOKIE_SESION, atenderSesion, cookie } from "../sesion/rutas.ts";
import { Sesiones, type OpcionesSesiones } from "../sesion/sesiones.ts";
import { atenderLector, comprobarLector, paginaClaveDe, type OpcionesLector } from "./lector.ts";
import { crearEstaticos, rutaDelEditor } from "./estaticos.ts";
import { crearPasarela } from "./pasarela.ts";
import { crearRevisiones } from "./pasarela-revisiones.ts";
import { crearRegistro, type OpcionesRegistro } from "./registro.ts";
import { RUTA_PROPIA, volverA } from "./volver.ts";
import { PLAZO_CIERRE_MS, crearWs, rechazarSubida } from "./ws.ts";

export interface OpcionesServidor {
  /** El origen del demonio (de la configuración). */
  demonio: URL;
  /** El origen de este servidor, exacto (el de las páginas, y el único Origin de un POST). */
  origen: string;
  /** Las sesiones: la configuración OIDC del cliente confidencial. */
  sesiones: OpcionesSesiones;
  /** Adónde se va al entrar (una ruta propia). */
  inicio?: string;
  plazoMs?: number;
  /**
   * TLS en el propio servidor (el de desarrollo, desarrollo/bff.ts: las cookies __Host- piden un origen
   * https). Sin esto, HTTP: desplegado, TLS lo pone el proxy de delante.
   */
  tls?: { key: string | Buffer; cert: string | Buffer };
  /**
   * El editor a través del servidor (ws.ts, pasarela.ts, pasarela-revisiones.ts): los orígenes
   * exactos de sus páginas. Sin esto, ninguna subida a WebSocket (un 404) y ninguna ruta del editor
   * bajo /_/. Con `construccion` (la carpeta de npm run construir:editor), el servidor sirve también
   * sus páginas (estaticos.ts), leídas al arrancar.
   */
  editor?: {
    origenes: readonly string[];
    construccion?: string;
    /** Las KB en las que el editor firma cada edición (/_/yo, «firmar»; ADR-0017). */
    firmar?: readonly string[];
  };
  /**
   * El registro de actividad (registro.ts): una línea JSON por evento en la salida
   * estándar. Sin esto, ninguna (el servidor de desarrollo, salvo que se pida). En producción, la
   * configuración lo pone siempre que no se apague (MAE_WEB_REGISTRO=0).
   */
  registro?: OpcionesRegistro;
}

/** Una ruta de este mismo servidor (volver.ts). */
export { RUTA_PROPIA } from "./volver.ts";

export function crearServidor(o: OpcionesServidor): {
  servidor: Server;
  sesiones: Sesiones;
  /**
   * Para parar: deja de aceptar, cierra las conexiones sin petición y los WebSocket del editor (1001),
   * corta las subidas a /ws que esperan al demonio (503), y lo que está a medias acaba cerrando su
   * conexión.
   * Con solo servidor.close(), un WebSocket abierto lo tendría abierto para siempre: Node cuenta un
   * socket subido como conexión del servidor, y su «close» no llega hasta que se cierra.
   */
  cerrar: () => void;
  /** Las cuentas del registro de actividad (lo omitido, lo perdido), una sola vez: antes de salir. */
  cuentasFinales: () => void;
} {
  const origen = new URL(o.origen);
  if (origen.origin !== o.origen) throw new Error("origen tiene que ser un origen exacto");
  // Con TLS aquí, el origen es https (y sin TLS, lo pone el proxy de delante: cualquiera de los dos).
  if (o.tls !== undefined && origen.protocol !== "https:")
    throw new Error("con tls, el origen tiene que ser https");
  const inicio = o.inicio ?? "/_/";
  if (!RUTA_PROPIA.test(inicio)) throw new Error("inicio tiene que ser una ruta propia");
  // La vuelta registrada en el proveedor es la de este servidor, exacta.
  if (o.sesiones.oidc.vuelta !== `${o.origen}/_/vuelta`)
    throw new Error("la vuelta OIDC tiene que ser <origen>/_/vuelta");
  const registro =
    o.registro === undefined
      ? undefined
      : crearRegistro({ ...o.registro, emisor: o.sesiones.oidc.emisor });
  const conRegistro = registro === undefined ? {} : { registro };
  const sesiones = new Sesiones({ ...o.sesiones, ...conRegistro });
  const lector: OpcionesLector = {
    demonio: o.demonio,
    // Sin sesión, a entrar (al proveedor), con la página a la que se vuelve; si el demonio no acepta el
    // token de una sesión viva, a la de la sesión.
    entrar: "/_/entrar",
    sesion: "/_/",
    sesionDe: (req) => {
      const id = cookie(req, COOKIE_SESION);
      const s = sesiones.de(id);
      // El id y quién, para el registro (nunca salen de aquí: al registro va la huella del id).
      return s === null || id === null ? null : { token: () => s.token(), quien: s.quien, id };
    },
    ...(o.plazoMs === undefined ? {} : { plazoMs: o.plazoMs }),
    // La pista de la clave en la 404, solo si este servidor sirve el editor (y su página de la clave).
    ...(o.editor === undefined ? {} : { paginaClave: paginaClaveDe, origen: o.origen }),
    ...conRegistro,
  };
  comprobarLector(lector);
  const ws =
    o.editor === undefined
      ? null
      : crearWs({
          demonio: o.demonio,
          origenes: o.editor.origenes,
          sesiones,
          idDeSesion: (req) => cookie(req, COOKIE_SESION),
          ...conRegistro,
        });
  const pasarela =
    o.editor === undefined
      ? null
      : crearPasarela({
          demonio: o.demonio,
          emisor: o.sesiones.oidc.emisor,
          audiencia: o.sesiones.oidc.audienciaDemonio,
          origenes: o.editor.origenes,
          firmar: o.editor.firmar ?? [],
          sesiones,
          idDeSesion: (req) => cookie(req, COOKIE_SESION),
          ...conRegistro,
        });
  const revisiones =
    o.editor === undefined
      ? null
      : crearRevisiones({
          demonio: o.demonio,
          origenes: o.editor.origenes,
          sesiones,
          idDeSesion: (req) => cookie(req, COOKIE_SESION),
          ...conRegistro,
        });
  const conSesion = (req: IncomingMessage) => sesiones.de(cookie(req, COOKIE_SESION)) !== null;
  const estaticos =
    o.editor?.construccion === undefined
      ? null
      : crearEstaticos(o.editor.construccion, { conSesion, entrar: "/_/entrar" });
  // La página a la que se vuelve al entrar: del lector, o del editor si este servidor sirve sus páginas.
  const sirveEditor = estaticos !== null;
  const volver = (a: string) => volverA(a, sirveEditor ? { editor: rutaDelEditor } : {});
  /**
   * «/»: con sesión, a la de inicio (MAE_WEB_INICIO, o /_/); sin ella, a entrar, cuya vuelta sin página
   * lleva a la de inicio. Depende de la cookie: ninguna caché la guarda.
   */
  const raiz = (req: IncomingMessage, res: ServerResponse): boolean => {
    if (req.method !== "GET" && req.method !== "HEAD") return false;
    if ((req.url ?? "").split("?")[0] !== "/") return false;
    res.writeHead(302, {
      Location: conSesion(req) ? inicio : "/_/entrar",
      "Cache-Control": "private, no-store",
      Vary: "Cookie",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Length": "0",
    });
    res.end();
    return true;
  };
  /** Las respuestas a medias: al parar, cierran su conexión (una keep-alive esperaría a su plazo, 5 s). */
  const enCurso = new Set<ServerResponse>();
  const atender = (req: IncomingMessage, res: ServerResponse) => {
    enCurso.add(res);
    res.once("close", () => {
      enCurso.delete(res);
    });
    void (async () => {
      if (ws?.ticket(req, res) === true) return;
      if (pasarela?.atender(req, res) === true) return;
      if (revisiones?.atender(req, res) === true) return;
      if (estaticos?.atender(req, res) === true) return;
      if (
        await atenderSesion(
          { sesiones, origen: o.origen, inicio, volverA: volver, ...conRegistro },
          req,
          res,
        )
      )
        return;
      if (raiz(req, res)) return;
      await atenderLector(lector, req, res);
    })().catch((e: unknown) => {
      console.error("servidor:", e instanceof Error ? e.name : "error");
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Length": "0", "Cache-Control": "private, no-store" });
        res.end();
      } else res.destroy();
    });
  };
  const servidor: Server =
    o.tls === undefined ? createServer(atender) : createServerTls(o.tls, atender);
  // Sin editor, ninguna subida a WebSocket: un 404, no un corte.
  servidor.on("upgrade", (req: IncomingMessage, socket: Duplex, cabeza: Buffer) => {
    if (ws !== null) {
      ws.subida(req, socket, cabeza);
      return;
    }
    rechazarSubida(socket, 404, PLAZO_CIERRE_MS);
    registro?.anotar({
      evento: "edicion_conexion",
      fase: "rechazada",
      req,
      resultado: "denegado",
      estado: 404,
    });
  });
  // Cada minuto: las sesiones caducadas, y las cuentas del registro (lo omitido, lo perdido).
  const barrido = setInterval(() => {
    sesiones.barrer();
    registro?.repasar();
  }, 60_000);
  barrido.unref();
  // Las cuentas del registro al acabar: al cerrarse el servidor y, si se sale antes (el plazo de la
  // parada), al salir (cuentasFinales, desde principal.ts). repasar(true) vacía lo que cuenta: dos
  // veces no repiten nada.
  const cuentasFinales = () => {
    registro?.repasar(true);
  };
  servidor.on("close", () => {
    clearInterval(barrido);
    ws?.cerrarTodo();
    cuentasFinales();
  });
  const cerrar = () => {
    // Las que están a medias acaban, pero con «Connection: close» (writeHead mezcla lo de setHeader).
    for (const r of enCurso) if (!r.headersSent) r.setHeader("Connection", "close");
    servidor.close();
    servidor.closeIdleConnections();
    ws?.cerrarTodo();
  };
  return { servidor, sesiones, cerrar, cuentasFinales };
}
