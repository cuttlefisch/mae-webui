// SPDX-License-Identifier: GPL-3.0-or-later
// El transporte C en el entorno de desarrollo (MAE 0.14.151; ADR-099, enmienda 1): el escucha HTTPS del
// demonio con /ws/ticket y /ws, y los tokens del propio demonio. Todo cliente de aquí fija el
// certificado del entorno (desarrollo/tls-ws.ts): es la única autoridad que acepta, y nunca se pasa
// por alto un error de TLS.
//
//   node desarrollo/ws.ts esperar               # hasta que el escucha contesta (lo usa entorno.sh)
//   node desarrollo/ws.ts token IDENTIDAD [TTL] # un token para esa identidad, a la salida estándar
//
// Un token es un secreto: sale por una tubería (la salida de `docker exec`), nunca en los argumentos
// de un proceso ni en un registro.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { request, type RequestOptions } from "node:https";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import {
  DIR_TLS_WS,
  huellaEditor,
  IDENTIDADES,
  type Identidad,
  puertoVite,
  puertoWs,
} from "./entorno.ts";

/** El certificado del escucha, en PEM. */
export function certificadoWs(): string {
  return readFileSync(join(DIR_TLS_WS, "ws.crt"), "utf8");
}

/** El origen de las páginas del servidor de Vite: el que manda el navegador. */
export function origenVite(): string {
  return `http://127.0.0.1:${String(puertoVite())}`;
}

/** Lo de TLS de todo cliente: el certificado del entorno como única autoridad, y el nombre comprobado. */
function tls(): { ca: string; rejectUnauthorized: true } {
  // Explícito: NODE_TLS_REJECT_UNAUTHORIZED=0 en el entorno no apaga el certificado fijado.
  return { ca: certificadoWs(), rejectUnauthorized: true };
}

export interface RespuestaHttp {
  estado: number;
  /** Las cabeceras, en minúsculas. */
  cabeceras: Record<string, string | string[] | undefined>;
  /** La línea de estado y las cabeceras como llegaron, sin Date: lo que dos negativas iguales comparten. */
  huella: string;
  cuerpo: string;
}

export interface Destino {
  /** Otro puerto que el del escucha del entorno (las pruebas del certificado fijado). */
  puerto?: number;
  /** El tiempo para todo, en milisegundos (15 s si no). */
  plazoMs?: number;
}

function huellaDe(m: IncomingMessage): string {
  const lineas = [`${String(m.statusCode)} ${m.statusMessage ?? ""}`];
  for (let i = 0; i + 1 < m.rawHeaders.length; i += 2) {
    const k = m.rawHeaders[i] ?? "";
    if (k.toLowerCase() !== "date") lineas.push(`${k}: ${m.rawHeaders[i + 1] ?? ""}`);
  }
  return lineas.join("\n");
}

/** Una petición HTTPS al escucha, sin cuerpo o con `cuerpo` (kb/query.*: JSON-RPC por POST). */
export function pedirHttps(
  metodo: string,
  ruta: string,
  cabeceras: Record<string, string> = {},
  destino: Destino = {},
  cuerpo = "",
): Promise<RespuestaHttp> {
  const op: RequestOptions = {
    host: "127.0.0.1",
    port: destino.puerto ?? puertoWs(),
    method: metodo,
    path: ruta,
    headers: { ...cabeceras, "Content-Length": String(Buffer.byteLength(cuerpo)) },
    agent: false,
    timeout: destino.plazoMs ?? 15_000,
    ...tls(),
  };
  return new Promise((bien, mal) => {
    const pet = request(op, (r) => {
      const trozos: Buffer[] = [];
      r.on("data", (t: Buffer) => trozos.push(t));
      r.on("end", () => {
        bien({
          estado: r.statusCode ?? 0,
          cabeceras: r.headers,
          huella: huellaDe(r),
          cuerpo: Buffer.concat(trozos).toString("utf8"),
        });
      });
      r.on("error", mal);
    });
    pet.on("timeout", () => pet.destroy(new Error(`${metodo} ${ruta}: sin respuesta a tiempo`)));
    pet.on("error", mal);
    pet.end(cuerpo);
  });
}

/** Lo que llega por un WebSocket abierto: una trama JSON (texto) o el cierre. */
export type EventoWs =
  | { t: "trama"; v: Record<string, unknown> }
  | { t: "binaria" }
  | { t: "cierre"; codigo: number; motivo: string };

const esObjeto = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Un WebSocket abierto, con todo lo que llega guardado en orden desde el primer byte (los oyentes se
 * ponen antes de abrir: nada se pierde entre la subida y quien lo usa). `hasta` toma la primera trama
 * que cumple algo y deja las demás.
 */
export class SesionWs {
  private readonly cola: EventoWs[] = [];
  private avisar: (() => void)[] = [];
  private id = 1000;
  /** Cuántas tramas han llegado en total. */
  recibidas = 0;

  readonly ws: WebSocket;

  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on("message", (datos: Buffer, binaria: boolean) => {
      this.recibidas++;
      if (binaria) {
        this.meter({ t: "binaria" });
        return;
      }
      const v: unknown = JSON.parse(datos.toString("utf8"));
      this.meter(esObjeto(v) ? { t: "trama", v } : { t: "binaria" });
    });
    ws.on("close", (codigo: number, motivo: Buffer) => {
      this.meter({ t: "cierre", codigo, motivo: motivo.toString("utf8") });
    });
  }

  private meter(e: EventoWs): void {
    this.cola.push(e);
    for (const f of this.avisar.splice(0)) f();
  }

  /** Espera a que llegue algo nuevo, o hasta `limite` (un instante, en ms). */
  private algoNuevo(limite: number): Promise<boolean> {
    return new Promise((bien) => {
      const plazo = setTimeout(
        () => {
          bien(false);
        },
        Math.max(0, limite - Date.now()),
      );
      this.avisar.push(() => {
        clearTimeout(plazo);
        bien(true);
      });
    });
  }

  /** Lo primero de la cola, sin saltar nada. */
  async siguiente(plazoMs = 15_000): Promise<EventoWs> {
    const limite = Date.now() + plazoMs;
    for (;;) {
      const e = this.cola.shift();
      if (e) return e;
      if (!(await this.algoNuevo(limite))) throw new Error(`nada en ${String(plazoMs)} ms`);
    }
  }

  /** La primera trama de la cola que cumple `que`, si ya llegó; las demás se quedan. */
  tomar(que: (v: Record<string, unknown>) => boolean): Record<string, unknown> | undefined {
    const i = this.cola.findIndex((e) => e.t === "trama" && que(e.v));
    const e = i >= 0 ? this.cola.splice(i, 1)[0] : undefined;
    return e?.t === "trama" ? e.v : undefined;
  }

  /** La primera trama que cumple `que`, esperándola; falla si antes se cierra o pasa el plazo. */
  async hasta(
    que: (v: Record<string, unknown>) => boolean,
    plazoMs = 15_000,
  ): Promise<Record<string, unknown>> {
    const limite = Date.now() + plazoMs;
    for (;;) {
      const v = this.tomar(que);
      if (v) return v;
      const cierre = this.cola.find((e) => e.t === "cierre");
      if (cierre?.t === "cierre") {
        throw new Error(`se cerró (${String(cierre.codigo)} ${cierre.motivo}) antes de la trama`);
      }
      if (!(await this.algoNuevo(limite)))
        throw new Error(`la trama no llegó en ${String(plazoMs)} ms`);
    }
  }

  /** El cierre, cuando llegue; las tramas de antes se quedan. */
  async cierre(plazoMs = 15_000): Promise<{ codigo: number; motivo: string }> {
    const limite = Date.now() + plazoMs;
    for (;;) {
      const e = this.cola.find((x) => x.t === "cierre");
      if (e?.t === "cierre") return { codigo: e.codigo, motivo: e.motivo };
      if (!(await this.algoNuevo(limite))) throw new Error(`no se cerró en ${String(plazoMs)} ms`);
    }
  }

  /** Espera a que lleguen `n` tramas más que ahora, o al plazo. */
  async otras(n: number, plazoMs: number): Promise<void> {
    const meta = this.recibidas + n;
    const limite = Date.now() + plazoMs;
    while (this.recibidas < meta && (await this.algoNuevo(limite)));
  }

  enviar(v: unknown): void {
    this.ws.send(JSON.stringify(v));
  }

  enviarTexto(t: string): void {
    this.ws.send(t);
  }

  /** Una petición JSON-RPC y su respuesta (la que lleva su id y no es una notificación). */
  async llamar(
    metodo: string,
    params: unknown,
    plazoMs = 15_000,
  ): Promise<Record<string, unknown>> {
    const id = this.id++;
    this.enviar({ jsonrpc: "2.0", id, method: metodo, params });
    return this.hasta((v) => v["id"] === id && !("method" in v), plazoMs);
  }

  /** Deja de leer del socket (lo que no se lee se acumula en el demonio). */
  pausar(): void {
    this.ws.pause();
  }

  reanudar(): void {
    this.ws.resume();
  }

  cerrar(): void {
    this.ws.terminate();
  }
}

export type Apertura =
  | { abierto: true; sesion: SesionWs; cabeceras: Record<string, string | string[] | undefined> }
  | { abierto: false; respuesta: RespuestaHttp };

/**
 * Abre un WebSocket con el escucha: abierto (101), o la negativa entera (estado, cabeceras y
 * cuerpo), que llega antes de la subida de protocolo.
 */
export function abrirWs(
  ruta: string,
  protocolos: string[],
  cabeceras: Record<string, string> = {},
  destino: Destino = {},
): Promise<Apertura> {
  const { Origin: origen, ...otras } = cabeceras;
  const url = `wss://127.0.0.1:${String(destino.puerto ?? puertoWs())}${ruta}`;
  return new Promise((bien, mal) => {
    const ws = new WebSocket(url, protocolos, {
      ...tls(),
      ...(origen !== undefined ? { origin: origen } : {}),
      headers: otras,
      handshakeTimeout: destino.plazoMs ?? 15_000,
      // Sin comprimir: el tamaño de una trama es el que se escribe (el demonio no comprime).
      perMessageDeflate: false,
      // Lo que llegue, sea lo que sea: el tope lo decide el demonio, y aquí se mira qué manda.
      maxPayload: 64 * 1024 * 1024,
    });
    const sesion = new SesionWs(ws);
    let resuelto = false;
    let cabecerasSubida: Record<string, string | string[] | undefined> = {};
    ws.on("upgrade", (r) => {
      cabecerasSubida = r.headers;
    });
    ws.once("open", () => {
      resuelto = true;
      bien({ abierto: true, sesion, cabeceras: cabecerasSubida });
    });
    ws.on("unexpected-response", (pet, r) => {
      const trozos: Buffer[] = [];
      r.on("data", (t: Buffer) => trozos.push(t));
      r.on("end", () => {
        resuelto = true;
        bien({
          abierto: false,
          respuesta: {
            estado: r.statusCode ?? 0,
            cabeceras: r.headers,
            huella: huellaDe(r),
            cuerpo: Buffer.concat(trozos).toString("utf8"),
          },
        });
        pet.destroy();
      });
    });
    // Después de abrir, los errores se ven en el cierre (1006): aquí no se lanzan.
    ws.on("error", (e) => {
      if (!resuelto) {
        resuelto = true;
        mal(e);
      }
    });
  });
}

/**
 * Lo más que puede vivir un token de aquí: 24 horas. Es una herramienta de desarrollo: un token sirve
 * para una sesión de trabajo, y la sesión lo renueva (session/renew) antes de que caduque; uno que se
 * quede en un fichero o en un registro deja de valer al día siguiente, como mucho.
 */
export const TTL_MAXIMO_S = 24 * 60 * 60;
const UNIDAD_S: Record<string, number> = { "": 1, s: 1, m: 60, h: 3600, d: 86_400 };

/**
 * Si `ttl` es un tiempo de vida que se acepta: como lo lee `mae-daemon token mint` (segundos, o con s,
 * m, h o d; sin cero delante), de 1 s a TTL_MAXIMO_S.
 */
export function ttlValido(ttl: string): boolean {
  const m = /^([1-9][0-9]{0,5})([smhd]?)$/.exec(ttl);
  if (!m) return false;
  return Number(m[1]) * (UNIDAD_S[m[2] ?? ""] ?? Infinity) <= TTL_MAXIMO_S;
}

/** Un JWT: tres trozos base64url. */
const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/**
 * Un token del demonio (`mae-daemon token mint`, en su contenedor: MAE_WEB_CONTENEDOR_DEMONIO) para una
 * identidad del entorno: su `sub` es la huella de la identidad, el principal de MAE.
 */
export function token(identidad: Identidad, ttl = "15m"): Promise<string> {
  const contenedor = process.env["MAE_WEB_CONTENEDOR_DEMONIO"];
  if (!contenedor || !/^[0-9a-f]{12,64}$/.test(contenedor)) {
    return Promise.reject(
      new Error("falta MAE_WEB_CONTENEDOR_DEMONIO (lo pone scripts/entorno.sh)"),
    );
  }
  if (!ttlValido(ttl)) {
    return Promise.reject(new Error(`tiempo de vida no válido (de 1 s a 24 h): ${ttl}`));
  }
  const orden = [
    "exec",
    contenedor,
    "mae-daemon",
    "token",
    "mint",
    "--config",
    "/run/mae/daemon.toml",
    "--sub",
    huellaEditor(identidad),
    "--ttl",
    ttl,
  ];
  return new Promise((bien, mal) => {
    execFile("docker", orden, { timeout: 30_000 }, (error, salida, avisos) => {
      // Lo que diga stderr no lleva el token (mae-daemon solo lo escribe en stdout).
      if (error) {
        mal(new Error(`token mint falló: ${avisos.trim() || error.message}`));
        return;
      }
      const t = salida.trim();
      if (!JWT.test(t)) {
        mal(new Error("token mint no devolvió un JWT"));
        return;
      }
      bien(t);
    });
  });
}

/** Espera a que el escucha conteste (`POST /ws/ticket` sin credencial: 401) con el certificado fijado. */
export async function esperarWs(plazoMs = 60_000): Promise<void> {
  const limite = Date.now() + plazoMs;
  let ultimo = "";
  while (Date.now() < limite) {
    try {
      const r = await pedirHttps("POST", "/ws/ticket", {}, { plazoMs: 5_000 });
      if (r.estado === 401) return;
      ultimo = `contestó ${String(r.estado)}`;
    } catch (e) {
      ultimo = e instanceof Error ? e.message : String(e);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(
    `el escucha WebSocket (127.0.0.1:${String(puertoWs())}) no contestó en ${String(plazoMs / 1000)} s: ${ultimo}`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [orden, ...resto] = process.argv.slice(2);
  if (orden === "esperar") {
    await esperarWs();
  } else if (orden === "token" && resto.length >= 1 && resto.length <= 2) {
    const identidad = resto[0] as Identidad;
    if (!IDENTIDADES.includes(identidad)) {
      console.error(`identidad desconocida: ${String(resto[0])} (${IDENTIDADES.join(", ")})`);
      process.exit(2);
    }
    if (process.stdout.isTTY) {
      console.error(
        "el token es un secreto: redirige la salida, a una tubería o a un fichero nuevo con la umask 077",
      );
      process.exit(2);
    }
    process.stdout.write(`${await token(identidad, resto[1])}\n`);
  } else {
    console.error("uso: node desarrollo/ws.ts esperar | token IDENTIDAD [TTL]");
    process.exit(2);
  }
}
