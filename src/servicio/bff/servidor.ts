// SPDX-License-Identifier: GPL-3.0-or-later
// El servidor del lector (ADR-0005, enmienda del 2026-11-21): la
// sesión bajo /_/ y el lector en lo demás (/kb/…, /site-assets/…), con la sesión de la cookie.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createServerTls } from "node:https";
import type { Duplex } from "node:stream";
import { COOKIE_SESION, atenderSesion, cookie } from "../sesion/rutas.ts";
import { Sesiones, type OpcionesSesiones } from "../sesion/sesiones.ts";
import { atenderLector, comprobarLector, type OpcionesLector } from "./lector.ts";
import { crearEstaticos } from "./estaticos.ts";
import { crearPasarela } from "./pasarela.ts";
import { crearWs } from "./ws.ts";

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
   * El editor a través del servidor (ws.ts, pasarela.ts): los orígenes exactos de sus páginas. Sin
   * esto, ninguna subida a WebSocket (un 404) y ninguna ruta del editor bajo /_/. Con `construccion`
   * (la carpeta de npm run construir:editor), el servidor sirve también sus páginas (estaticos.ts),
   * leídas al arrancar.
   */
  editor?: { origenes: readonly string[]; construccion?: string };
}

export function crearServidor(o: OpcionesServidor): { servidor: Server; sesiones: Sesiones } {
  const origen = new URL(o.origen);
  if (origen.origin !== o.origen) throw new Error("origen tiene que ser un origen exacto");
  // Con TLS aquí, el origen es https (y sin TLS, lo pone el proxy de delante: cualquiera de los dos).
  if (o.tls !== undefined && origen.protocol !== "https:")
    throw new Error("con tls, el origen tiene que ser https");
  const inicio = o.inicio ?? "/_/";
  if (!inicio.startsWith("/") || inicio.startsWith("//"))
    throw new Error("inicio tiene que ser una ruta propia");
  // La vuelta registrada en el proveedor es la de este servidor, exacta.
  if (o.sesiones.oidc.vuelta !== `${o.origen}/_/vuelta`)
    throw new Error("la vuelta OIDC tiene que ser <origen>/_/vuelta");
  const sesiones = new Sesiones(o.sesiones);
  const lector: OpcionesLector = {
    demonio: o.demonio,
    entrar: "/_/entrar",
    sesionDe: (req) => sesiones.de(cookie(req, COOKIE_SESION)),
    ...(o.plazoMs === undefined ? {} : { plazoMs: o.plazoMs }),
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
        });
  const pasarela =
    o.editor === undefined
      ? null
      : crearPasarela({
          demonio: o.demonio,
          emisor: o.sesiones.oidc.emisor,
          audiencia: o.sesiones.oidc.audienciaDemonio,
          origenes: o.editor.origenes,
          sesiones,
          idDeSesion: (req) => cookie(req, COOKIE_SESION),
        });
  const estaticos =
    o.editor?.construccion === undefined ? null : crearEstaticos(o.editor.construccion);
  const atender = (req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      if (ws?.ticket(req, res) === true) return;
      if (pasarela?.atender(req, res) === true) return;
      if (estaticos?.atender(req, res) === true) return;
      if (await atenderSesion({ sesiones, origen: o.origen, inicio }, req, res)) return;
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
    socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
  });
  const barrido = setInterval(() => {
    sesiones.barrer();
  }, 60_000);
  barrido.unref();
  servidor.on("close", () => {
    clearInterval(barrido);
    ws?.cerrarTodo();
  });
  return { servidor, sesiones };
}
