// SPDX-License-Identifier: GPL-3.0-or-later
// El servidor del lector (ADR-0005, enmienda del 2026-11-21): la
// sesión bajo /_/ y el lector en lo demás (/kb/…, /site-assets/…), con la sesión de la cookie.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createServerTls } from "node:https";
import { COOKIE_SESION, atenderSesion, cookie } from "../sesion/rutas.ts";
import { Sesiones, type OpcionesSesiones } from "../sesion/sesiones.ts";
import { atenderLector, comprobarLector, type OpcionesLector } from "./lector.ts";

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
  const atender = (req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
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
  const barrido = setInterval(() => {
    sesiones.barrer();
  }, 60_000);
  barrido.unref();
  servidor.on("close", () => {
    clearInterval(barrido);
  });
  return { servidor, sesiones };
}
