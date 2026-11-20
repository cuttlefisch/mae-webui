// SPDX-License-Identifier: GPL-3.0-or-later
// El transporte C en el servidor de Vite de desarrollo (ADR-0004, enmienda del 2026-11-14): lo que en
// producción hará el proxy de delante del demonio. La página y su SharedWorker hablan solo con su
// propio origen; esto lo pasa al escucha HTTPS del demonio del entorno (127.0.0.1, MAE_WEB_PUERTO_WS):
//
//   POST /mae/ws/ticket   → POST /ws/ticket (Authorization y Origin tal cual)
//   POST /mae/kb/query    → POST / (kb/query.*: Authorization, Origin y el cuerpo JSON tal cual,
//                           hasta 1 MiB)
//   POST /mae/identity/challenge → POST /identity/challenge, y /mae/identity/bind → /identity/bind
//                           (la vinculación de la página de la clave, ADR-0017), como kb/query.*
//   GET  /mae/ws          → GET /ws, la subida a WebSocket (Origin y Sec-WebSocket-Protocol tal cual)
//   POST /__desarrollo/token?editor=E → un token del demonio para la identidad E del entorno
//
// Al demonio, con su certificado fijado (desarrollo/tls-ws.ts) como única autoridad: nunca se pasa por
// alto un error de TLS. El Origin de la página llega al demonio sin tocar: es el demonio quien decide
// qué orígenes valen (ws_allowed_origins), aquí solo se exige que lo haya. De la página no pasa nada
// más que lo que hace falta (ni sus cookies); la consulta (el editor y la KB, para las pruebas) se
// queda aquí: el demonio no admite ninguna.
//
// El token es un secreto de una identidad desechable: solo se da en el bucle local, a una página del
// propio Vite (Origin), con el Host del propio Vite (contra el cambio de DNS a 127.0.0.1), por POST (así
// el navegador manda Origin), y nunca se escribe en un registro. Ni el ticket.
//
// Para las pruebas del navegador (no hay otra forma de cortar la red de un SharedWorker), un fichero
// en el directorio de control corta las conexiones de una KB mientras está (cortes/<kb>), y otro
// cuenta las sesiones abiertas de cada KB y editor (sesiones/<kb>@<editor>). Nada de eso tiene puerto:
// una página no lo puede tocar.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse, STATUS_CODES } from "node:http";
import { request } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import type { Plugin } from "vite";
import { DIR_ENTORNO, EDITORES, type Editor, puertoWs } from "./entorno.ts";
import { certificadoWs, token as tokenDelDemonio } from "./ws.ts";

/** Los orígenes de las páginas del servidor de Vite del entorno, en su puerto. */
export function origenesDeVite(puertoVite: number): string[] {
  return [`http://127.0.0.1:${String(puertoVite)}`, `http://localhost:${String(puertoVite)}`];
}

/** Las rutas del mismo origen. */
export const RUTA_WS = "/mae/ws";
export const RUTA_TICKET = "/mae/ws/ticket";
export const RUTA_CONSULTA = "/mae/kb/query";
/**
 * Las de la vinculación (ADR-0017), y adónde van en el escucha del demonio. Un Map: una ruta solo es
 * de la vinculación si está aquí, sin nada heredado.
 */
export const RUTAS_IDENTIDAD: ReadonlyMap<string, string> = new Map([
  ["/mae/identity/challenge", "/identity/challenge"],
  ["/mae/identity/bind", "/identity/bind"],
]);
/** Lo más que pasa de un cuerpo de kb/query.* (el max_request_body_bytes de omisión de MAE). */
export const MAX_CUERPO_CONSULTA = 1_048_576;
export const RUTA_TOKEN = "/__desarrollo/token";

/** Cada cuánto se miran los cortes de las KB con conexiones abiertas. */
const CADA_CORTE_MS = 200;

export interface OpcionesPasarela {
  /** El puerto de este servidor (el Host que se admite, y los orígenes del token). */
  puerto: () => number;
  /** El escucha del demonio: puerto y certificado fijado (PEM). */
  destino?: () => { puerto: number; ca: string };
  /** Un token para un editor (por omisión, `mae-daemon token mint` en el contenedor del demonio). */
  token?: (editor: Editor) => Promise<string>;
  /** El directorio de control de las pruebas (cortes y sesiones). */
  dirControl?: string;
  /** Lo más que se espera al demonio, en milisegundos (15 s si no). */
  plazoMs?: number;
}

export interface Pasarela {
  /** Atiende una petición HTTP si es suya; si no, llama a `siguiente`. */
  http(req: IncomingMessage, res: ServerResponse, siguiente: () => void): void;
  /** Atiende una subida a WebSocket si es suya (true); si no, no la toca (false). */
  subida(req: IncomingMessage, socket: Duplex, cabeza: Buffer): boolean;
  /** Corta las conexiones abiertas y deja de mirar los cortes. */
  cerrar(): void;
}

/** El directorio de control de las pruebas para un servidor de Vite en `puerto`. */
export function dirControlDe(puerto: number): string {
  return join(DIR_ENTORNO, `pasarela-${String(puerto)}`);
}

const NOMBRE = /^[A-Za-z0-9._-]{1,128}$/;

/** La KB y el editor de la consulta (lo que pone parametros.ts), si son nombres que caben en un fichero. */
export function etiquetaDe(url: URL): { kb: string; editor: string } | undefined {
  const kb = url.searchParams.get("kb");
  const editor = url.searchParams.get("editor");
  if (kb === null || editor === null || !NOMBRE.test(kb) || !NOMBRE.test(editor)) return undefined;
  if (kb.startsWith(".") || editor.startsWith(".")) return undefined;
  return { kb, editor };
}

/** Si una petición viene del propio servidor: Host suyo (127.0.0.1 o localhost con su puerto). */
export function hostPropio(cabeceras: IncomingMessage["headers"], puerto: number): boolean {
  const host = cabeceras.host;
  return host === `127.0.0.1:${String(puerto)}` || host === `localhost:${String(puerto)}`;
}

/** Si la dirección del otro lado es la del bucle local. */
export function deBucleLocal(direccion: string | undefined): boolean {
  return direccion === "127.0.0.1" || direccion === "::1" || direccion === "::ffff:127.0.0.1";
}

/** Una cabecera de un solo valor (las repetidas no valen). */
function una(v: string | string[] | undefined): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function responder(res: ServerResponse, estado: number, texto: string): void {
  res.writeHead(estado, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(texto);
}

/** Una negativa sobre un socket de subida (todavía HTTP): estado, texto y cerrar. */
function negarSubida(socket: Duplex, estado: number, texto: string): void {
  socket.once("finish", () => socket.destroy());
  socket.end(
    `HTTP/1.1 ${String(estado)} ${STATUS_CODES[estado] ?? ""}\r\nConnection: close\r\n` +
      `Content-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\n` +
      `Content-Length: ${String(Buffer.byteLength(texto))}\r\n\r\n${texto}`,
  );
}

/** Las cabeceras de una respuesta del demonio que pasan a la página. */
const DE_VUELTA = new Set(["content-type", "cache-control", "www-authenticate", "vary"]);
/** Y las de la subida a WebSocket (101). */
const DE_VUELTA_SUBIDA = new Set([
  ...DE_VUELTA,
  "sec-websocket-protocol",
  "sec-websocket-accept",
  "upgrade",
  "connection",
]);

/** La línea de estado y las cabeceras (las de `cuales`) de una respuesta del demonio. */
function cabeceraDeVuelta(r: IncomingMessage, cuales: Set<string>, extra: string[] = []): string {
  const lineas = [`HTTP/1.1 ${String(r.statusCode)} ${r.statusMessage ?? ""}`];
  for (let i = 0; i + 1 < r.rawHeaders.length; i += 2) {
    const k = r.rawHeaders[i] ?? "";
    if (cuales.has(k.toLowerCase())) lineas.push(`${k}: ${r.rawHeaders[i + 1] ?? ""}`);
  }
  return `${[...lineas, ...extra].join("\r\n")}\r\n\r\n`;
}

export function crearPasarela(op: OpcionesPasarela): Pasarela {
  const destino = op.destino ?? (() => ({ puerto: puertoWs(), ca: certificadoWs() }));
  const darToken = op.token ?? ((e: Editor) => tokenDelDemonio(e));
  const dir = op.dirControl;
  const plazo = op.plazoMs ?? 15_000;
  /** Las conexiones abiertas de cada KB (los dos sockets de cada una), para los cortes. */
  const abiertas = new Map<string, Set<Duplex>>();
  /** Todos los sockets de las conexiones abiertas (cerrar() los corta). */
  const todos = new Set<Duplex>();
  let reloj: ReturnType<typeof setInterval> | undefined;

  const cortada = (kb: string | undefined): boolean =>
    dir !== undefined && kb !== undefined && existsSync(join(dir, "cortes", kb));

  const mirarCortes = () => {
    for (const [kb, sockets] of abiertas) {
      if (!cortada(kb)) continue;
      for (const s of sockets) s.destroy();
      abiertas.delete(kb);
    }
    if (abiertas.size === 0) {
      clearInterval(reloj);
      reloj = undefined;
    }
  };

  const contarSesion = (kb: string, editor: string) => {
    if (dir === undefined) return;
    const d = join(dir, "sesiones");
    mkdirSync(d, { recursive: true, mode: 0o700 });
    const f = join(d, `${kb}@${editor}`);
    const n = existsSync(f) ? Number(readFileSync(f, "utf8")) || 0 : 0;
    writeFileSync(f, String(n + 1));
  };

  const apuntar = (kb: string, sockets: Duplex[]) => {
    const conjunto = abiertas.get(kb) ?? new Set<Duplex>();
    abiertas.set(kb, conjunto);
    for (const s of sockets) {
      conjunto.add(s);
      s.once("close", () => {
        conjunto.delete(s);
        if (conjunto.size === 0 && abiertas.get(kb) === conjunto) abiertas.delete(kb);
      });
    }
    if (dir !== undefined) reloj ??= setInterval(mirarCortes, CADA_CORTE_MS);
    reloj?.unref();
  };

  async function atenderToken(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const puerto = op.puerto();
    if (req.method !== "POST") {
      responder(res, 405, "solo POST");
      return;
    }
    if (!deBucleLocal(req.socket.remoteAddress) || !hostPropio(req.headers, puerto)) {
      responder(res, 403, "Host no es el de este servidor");
      return;
    }
    const origen = una(req.headers.origin);
    if (origen === undefined || !origenesDeVite(puerto).includes(origen)) {
      responder(res, 403, "Origin no permitido");
      return;
    }
    const editor = EDITORES.find((e) => e === url.searchParams.get("editor"));
    if (editor === undefined) {
      responder(res, 404, "no es un editor del entorno");
      return;
    }
    let t: string;
    try {
      t = await darToken(editor);
    } catch (e) {
      // El error de token() no lleva el token (mae-daemon solo lo escribe en la salida estándar).
      console.error(
        `pasarela C: sin token para ${editor}: ${e instanceof Error ? e.message : String(e)}`,
      );
      responder(res, 503, "no se pudo dar un token");
      return;
    }
    responder(res, 200, t);
  }

  function atenderTicket(req: IncomingMessage, res: ServerResponse, url: URL): void {
    if (req.method !== "POST") {
      responder(res, 405, "solo POST");
      return;
    }
    const origen = una(req.headers.origin);
    if (
      !deBucleLocal(req.socket.remoteAddress) ||
      !hostPropio(req.headers, op.puerto()) ||
      origen === undefined
    ) {
      responder(res, 403, "no es de esta máquina, Host no es el de este servidor, o falta Origin");
      return;
    }
    if (cortada(etiquetaDe(url)?.kb)) {
      responder(res, 503, "cortada (pruebas)");
      return;
    }
    // El cuerpo de la página no se lee ni pasa: /ws/ticket no lleva.
    req.resume();
    const d = destino();
    const autorizacion = una(req.headers.authorization);
    const arriba = request({
      host: "127.0.0.1",
      port: d.puerto,
      method: "POST",
      path: "/ws/ticket",
      ca: d.ca,
      // Explícito: NODE_TLS_REJECT_UNAUTHORIZED=0 en el entorno no apaga el certificado fijado.
      rejectUnauthorized: true,
      agent: false,
      timeout: plazo,
      headers: {
        Host: `127.0.0.1:${String(d.puerto)}`,
        Origin: origen,
        "Content-Length": "0",
        ...(autorizacion === undefined ? {} : { Authorization: autorizacion }),
      },
    });
    arriba.on("timeout", () => arriba.destroy(new Error("el demonio no contestó a tiempo")));
    arriba.on("error", (e) => {
      if (!res.headersSent) responder(res, 502, `el demonio no contestó (${codigoDe(e)})`);
      else res.destroy();
    });
    arriba.on("response", (r) => {
      const cabeceras: Record<string, string> = {};
      for (const [k, v] of Object.entries(r.headers)) {
        if (DE_VUELTA.has(k) && typeof v === "string") cabeceras[k] = v;
      }
      cabeceras["cache-control"] ??= "no-store";
      res.writeHead(r.statusCode ?? 502, cabeceras);
      r.pipe(res);
    });
    arriba.end();
  }

  /**
   * kb/query.* (el escucha HTTPS del demonio, POST /) o /identity/* (`arriba`), con el token de quien
   * pregunta: lo que hará el proxy de delante del demonio. Como el ticket: del bucle local, con el
   * Host propio y con Origin (el demonio no mira el Origin aquí, pero sin él no es una página). Solo
   * JSON, y hasta MAX_CUERPO_CONSULTA (uno más largo se corta aquí, sin llegar al demonio).
   */
  function atenderConsulta(req: IncomingMessage, res: ServerResponse, arriba = "/"): void {
    if (req.method !== "POST") {
      responder(res, 405, "solo POST");
      return;
    }
    const origen = una(req.headers.origin);
    if (
      !deBucleLocal(req.socket.remoteAddress) ||
      !hostPropio(req.headers, op.puerto()) ||
      origen === undefined
    ) {
      responder(res, 403, "no es de esta máquina, Host no es el de este servidor, o falta Origin");
      return;
    }
    if (!/^application\/json(;|$)/.test(una(req.headers["content-type"]) ?? "")) {
      responder(res, 415, "solo application/json");
      return;
    }
    const trozos: Buffer[] = [];
    let largo = 0;
    let cortada = false;
    req.on("data", (t: Buffer) => {
      if (cortada) return;
      largo += t.length;
      if (largo > MAX_CUERPO_CONSULTA) {
        cortada = true;
        responder(res, 413, "el cuerpo pasa del tope");
        req.destroy();
        return;
      }
      trozos.push(t);
    });
    req.on("end", () => {
      if (cortada) return;
      const cuerpo = Buffer.concat(trozos);
      const d = destino();
      const autorizacion = una(req.headers.authorization);
      const peticion = request({
        host: "127.0.0.1",
        port: d.puerto,
        method: "POST",
        path: arriba,
        ca: d.ca,
        // Explícito: NODE_TLS_REJECT_UNAUTHORIZED=0 en el entorno no apaga el certificado fijado.
        rejectUnauthorized: true,
        agent: false,
        timeout: plazo,
        headers: {
          Host: `127.0.0.1:${String(d.puerto)}`,
          Origin: origen,
          "Content-Type": "application/json",
          "Content-Length": String(cuerpo.length),
          ...(autorizacion === undefined ? {} : { Authorization: autorizacion }),
        },
      });
      peticion.on("timeout", () => peticion.destroy(new Error("el demonio no contestó a tiempo")));
      peticion.on("error", (e) => {
        if (!res.headersSent) responder(res, 502, `el demonio no contestó (${codigoDe(e)})`);
        else res.destroy();
      });
      peticion.on("response", (r) => {
        const cabeceras: Record<string, string> = {};
        for (const [k, v] of Object.entries(r.headers)) {
          if (DE_VUELTA.has(k) && typeof v === "string") cabeceras[k] = v;
        }
        cabeceras["cache-control"] ??= "no-store";
        res.writeHead(r.statusCode ?? 502, cabeceras);
        r.pipe(res);
      });
      peticion.end(cuerpo);
    });
  }

  return {
    http(req, res, siguiente) {
      const url = new URL(req.url ?? "/", "http://pasarela");
      if (url.pathname === RUTA_CONSULTA) {
        atenderConsulta(req, res);
        return;
      }
      const identidad = RUTAS_IDENTIDAD.get(url.pathname);
      if (identidad !== undefined) {
        atenderConsulta(req, res, identidad);
        return;
      }
      if (url.pathname === RUTA_TOKEN) {
        void atenderToken(req, res, url);
        return;
      }
      if (url.pathname === RUTA_TICKET) {
        atenderTicket(req, res, url);
        return;
      }
      siguiente();
    },

    subida(req, socket, cabeza) {
      const url = new URL(req.url ?? "/", "http://pasarela");
      if (url.pathname !== RUTA_WS) return false;
      socket.on("error", () => socket.destroy());
      const origen = una(req.headers.origin);
      if (
        !deBucleLocal(req.socket.remoteAddress) ||
        !hostPropio(req.headers, op.puerto()) ||
        origen === undefined
      ) {
        negarSubida(
          socket,
          403,
          "no es de esta máquina, Host no es el de este servidor, o falta Origin",
        );
        return true;
      }
      const etiqueta = etiquetaDe(url);
      if (cortada(etiqueta?.kb)) {
        negarSubida(socket, 503, "cortada (pruebas)");
        return true;
      }
      const d = destino();
      const cabeceras: Record<string, string> = {
        Host: `127.0.0.1:${String(d.puerto)}`,
        Origin: origen,
        Connection: "Upgrade",
        Upgrade: "websocket",
      };
      for (const k of ["sec-websocket-key", "sec-websocket-version", "sec-websocket-protocol"]) {
        const v = una(req.headers[k]);
        if (v !== undefined) cabeceras[k] = v;
      }
      const arriba = request({
        host: "127.0.0.1",
        port: d.puerto,
        method: "GET",
        path: "/ws",
        ca: d.ca,
        // Explícito: NODE_TLS_REJECT_UNAUTHORIZED=0 en el entorno no apaga el certificado fijado.
        rejectUnauthorized: true,
        agent: false,
        timeout: plazo,
        headers: cabeceras,
      });
      let resuelta = false;
      // El plazo es para la subida: después, el socket es el del WebSocket, y se le quita (ver
      // «upgrade»).
      arriba.on("timeout", () => arriba.destroy(new Error("el demonio no contestó a tiempo")));
      arriba.on("error", (e) => {
        if (!resuelta) negarSubida(socket, 502, `el demonio no contestó (${codigoDe(e)})`);
      });
      socket.once("close", () => {
        if (!resuelta) arriba.destroy();
      });
      // Una negativa del demonio (401, 403, 400…): tal cual, con su cuerpo.
      arriba.on("response", (r) => {
        resuelta = true;
        const trozos: Buffer[] = [];
        r.on("data", (t: Buffer) => trozos.push(t));
        r.on("end", () => {
          const cuerpo = Buffer.concat(trozos);
          socket.once("finish", () => socket.destroy());
          socket.end(
            Buffer.concat([
              Buffer.from(
                cabeceraDeVuelta(r, DE_VUELTA, [
                  "Connection: close",
                  `Content-Length: ${String(cuerpo.length)}`,
                ]),
              ),
              cuerpo,
            ]),
          );
        });
      });
      arriba.on("upgrade", (r, otro, cabezaArriba) => {
        resuelta = true;
        // Sin el plazo de la petición: un WebSocket quieto (el demonio manda un ping cada 30 s) no se
        // corta por eso.
        otro.setTimeout(0);
        otro.on("error", () => socket.destroy());
        socket.on("error", () => otro.destroy());
        otro.once("close", () => socket.destroy());
        socket.once("close", () => otro.destroy());
        socket.write(cabeceraDeVuelta(r, DE_VUELTA_SUBIDA));
        if (cabezaArriba.length > 0) socket.write(cabezaArriba);
        if (cabeza.length > 0) otro.write(cabeza);
        otro.pipe(socket);
        socket.pipe(otro);
        for (const s of [socket, otro]) {
          todos.add(s);
          s.once("close", () => todos.delete(s));
        }
        if (etiqueta) {
          apuntar(etiqueta.kb, [socket, otro]);
          contarSesion(etiqueta.kb, etiqueta.editor);
        }
      });
      arriba.end();
      return true;
    },

    cerrar() {
      clearInterval(reloj);
      reloj = undefined;
      for (const s of todos) s.destroy();
      todos.clear();
      abiertas.clear();
    },
  };
}

/** El código de un error de red o de TLS (sin su texto, que puede ser largo). */
function codigoDe(e: Error): string {
  const c = (e as Error & { code?: unknown }).code;
  return typeof c === "string" ? c : e.message.slice(0, 80);
}

/**
 * El plugin de Vite: solo al servir (`vite`, no al construir), con el puerto en el que escucha y el
 * directorio de control de ese puerto.
 */
export function pasarelaC(): Plugin {
  return {
    name: "mae-web-pasarela-c",
    apply: "serve",
    configureServer(servidor) {
      const http = servidor.httpServer;
      if (!http) return;
      const puerto = () => (http.address() as AddressInfo | null)?.port ?? 0;
      let pasarela: Pasarela | undefined;
      const p = () => (pasarela ??= crearPasarela({ puerto, dirControl: dirControlDe(puerto()) }));
      servidor.middlewares.use((req, res, siguiente) => {
        p().http(req, res, siguiente);
      });
      http.on("upgrade", (req: IncomingMessage, socket: Duplex, cabeza: Buffer) => {
        p().subida(req, socket, cabeza);
      });
      http.on("close", () => pasarela?.cerrar());
    },
  };
}

/** Un servidor solo con la pasarela, en 127.0.0.1 (las pruebas de Node, sin Vite). */
export function arrancarPasarela(
  op: Omit<OpcionesPasarela, "puerto"> & { puerto?: number },
): Promise<{ puerto: number; cerrar(): Promise<void> }> {
  let puerto = 0;
  const p = crearPasarela({ ...op, puerto: () => puerto });
  const servidor = createServer((req, res) => {
    p.http(req, res, () => {
      responder(res, 404, "no es de la pasarela");
    });
  });
  servidor.on("upgrade", (req: IncomingMessage, socket: Duplex, cabeza: Buffer) => {
    if (!p.subida(req, socket, cabeza)) negarSubida(socket, 404, "no es de la pasarela");
  });
  return new Promise((bien, mal) => {
    servidor.once("error", mal);
    servidor.listen(op.puerto ?? 0, "127.0.0.1", () => {
      puerto = (servidor.address() as AddressInfo).port;
      bien({
        puerto,
        cerrar: () =>
          new Promise<void>((hecho) => {
            p.cerrar();
            servidor.close(() => {
              hecho();
            });
            servidor.closeAllConnections();
          }),
      });
    });
  });
}
