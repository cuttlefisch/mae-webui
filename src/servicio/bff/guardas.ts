// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que comparten las rutas del editor en el servidor (ws.ts, pasarela.ts): de dónde viene una
// petición, los topes por persona, cómo se contesta y cómo se le pide al demonio.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { RequestOptions } from "node:https";
import type { Duplex } from "node:stream";
import type { SesionViva } from "../sesion/sesiones.ts";

/** Lo que necesitan de las sesiones (sesiones.ts las da; las pruebas, de mentira). */
export interface FuenteDeSesiones {
  de(id: string | null, op?: { actividad?: boolean }): SesionViva | null;
  alTerminar(f: (id: string) => void): () => void;
}

/**
 * Si una petición que cambia algo viene de una página del editor: el Origin exacto (uno de
 * `origenes`), Sec-Fetch-Site same-origin si el navegador lo manda, y la cabecera propia X-Mae-Web: 1
 * (ADR-0005, enmienda del 2026-11-21: una cabecera que obliga a la comprobación previa de CORS).
 */
export function desdeElEditor(req: IncomingMessage, origenes: ReadonlySet<string>): boolean {
  const origen = req.headers.origin;
  const sitio = req.headers["sec-fetch-site"];
  return (
    origen !== undefined &&
    origenes.has(origen) &&
    (sitio === undefined || sitio === "same-origin") &&
    req.headers["x-mae-web"] === "1"
  );
}

/**
 * Si la petición cuenta como actividad de la persona: no, si la aplicación dice que la pidió sola
 * (X-Mae-Web-Fondo: 1). La cabecera solo puede hacer que una petición cuente menos, nunca alargar una
 * sesión: falsificarla no da nada.
 */
export function actividadDe(req: IncomingMessage): { actividad: boolean } {
  return { actividad: req.headers["x-mae-web-fondo"] !== "1" };
}

/** Un cubo de fichas: `porSegundo` de media, `max` de golpe. */
export class Cubo {
  private readonly porSegundo: number;
  private readonly max: number;
  private fichas: number;
  private antes: number;
  constructor(porSegundo: number, max: number) {
    this.porSegundo = porSegundo;
    this.max = max;
    this.fichas = max;
    this.antes = Date.now();
  }
  tomar(n = 1): boolean {
    const ahora = Date.now();
    this.fichas = Math.min(this.max, this.fichas + ((ahora - this.antes) / 1000) * this.porSegundo);
    this.antes = ahora;
    if (this.fichas < n) return false;
    this.fichas -= n;
    return true;
  }
  /** Si en `ahora` ya está lleno: igual que uno nuevo. */
  lleno(ahora: number): boolean {
    return this.fichas + ((ahora - this.antes) / 1000) * this.porSegundo >= this.max;
  }
}

/**
 * Los cubos de cada persona: duran aunque se cierren sus sockets (reconectar no los llena). El que ya
 * está lleno se quita (uno nuevo es igual), al pedir otro y como mucho una vez por lo que tarda en
 * llenarse uno vacío. Por eso el cubo no se guarda fuera: se pide con de() cada vez que se gasta.
 */
export class Cubos {
  private readonly cubos = new Map<string, Cubo>();
  private readonly porSegundo: number;
  private readonly max: number;
  private barrido = Date.now();
  constructor(porSegundo: number, max: number) {
    this.porSegundo = porSegundo;
    this.max = max;
  }
  /** Cuántos hay (para las pruebas). */
  get cuantos(): number {
    return this.cubos.size;
  }
  de(sub: string): Cubo {
    const ahora = Date.now();
    if (ahora - this.barrido >= (this.max / this.porSegundo) * 1000) {
      this.barrido = ahora;
      for (const [k, v] of this.cubos) if (v.lleno(ahora)) this.cubos.delete(k);
    }
    let c = this.cubos.get(sub);
    if (c === undefined) {
      c = new Cubo(this.porSegundo, this.max);
      this.cubos.set(sub, c);
    }
    return c;
  }
}

/**
 * Un fallo interno que se contesta con 502, a una línea de estado: dónde y su clase, para no tomarlo
 * por uno del demonio. Nunca su mensaje ni nada de la petición.
 */
export function avisarFallo(donde: string, e: unknown): void {
  console.error(`servidor: ${donde}: ${e instanceof Error ? e.name : "error"}`);
}

/** Una respuesta JSON propia (o vacía), sin caché. */
export function responderJson(res: ServerResponse, estado: number, cuerpo?: unknown): void {
  const b = cuerpo === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(cuerpo));
  res.writeHead(estado, {
    "Content-Type": "application/json",
    "Content-Length": String(b.length),
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    // Ni una página de otro origen la carga como recurso (<script>, <img>…).
    "Cross-Origin-Resource-Policy": "same-origin",
    Vary: "Cookie",
  });
  res.end(b);
}

/**
 * Si el navegador ya se fue (la respuesta se cerró): se mira tras cada espera y antes de pedirle algo
 * al demonio. Su «close» ya pasó: uno que se ponga después no se entera. Una función, y no
 * `res.closed` en el sitio: TypeScript daría por sabida la segunda mirada, y cambia entre esperas.
 */
export const seFue = (res: ServerResponse): boolean =>
  // Y el socket de la petición: con dos en tubería, al cortarse la conexión Node solo cierra la respuesta
  // que lo tiene; la otra no emite «close» y su res.closed sigue en false (medido en Node 22.22).
  res.closed || res.req.socket.destroyed;

/**
 * `fn`, una sola vez, cuando la respuesta acaba: al cerrarse ella o al cerrarse el socket de su
 * petición (con dos en tubería, al cortarse la conexión la segunda no emite «close»: seFue). Si ya se
 * fue, en seguida. Al acabar quita sus oyentes: en una conexión que sigue viva no se acumulan.
 * Ningún «close» suelto en las rutas que anotan o que cuentan: este.
 */
export function alAcabar(res: ServerResponse, fn: () => void): void {
  let hecho = false;
  let soltarDelSocket = (): void => undefined;
  const una = (): void => {
    if (hecho) return;
    hecho = true;
    res.off("close", una);
    soltarDelSocket();
    fn();
  };
  if (seFue(res)) {
    una();
    return;
  }
  res.once("close", una);
  soltarDelSocket = alCerrarseElSocket(res.req.socket, una);
}

/**
 * Lo que espera al cierre de cada socket: un solo oyente por socket, por muchas respuestas en tubería
 * que lo esperen (con uno por respuesta, unas pocas pasarían de los 10 de Node y avisarían de una fuga
 * que no lo es). Devuelve cómo quitar `fn`.
 */
const enElSocket = new WeakMap<Duplex, Set<() => void>>();
function alCerrarseElSocket(socket: Duplex, fn: () => void): () => void {
  let todas = enElSocket.get(socket);
  if (todas === undefined) {
    const nuevas = new Set<() => void>();
    todas = nuevas;
    enElSocket.set(socket, nuevas);
    socket.once("close", () => {
      enElSocket.delete(socket);
      for (const f of [...nuevas]) f();
    });
  }
  const estas = todas;
  estas.add(fn);
  return () => {
    estas.delete(fn);
  };
}

/**
 * Las líneas del registro de lo que se pasó al demonio y aún espera a que acabe esa petición: al parar
 * el servidor (cuentasFinales) se escriben con lo que se sepa, antes de salir. Cada una se quita al
 * escribirse.
 */
export type LineasPendientes = Set<() => void>;

/** Las opciones de una petición al demonio en `ruta`: su origen, y el certificado siempre comprobado. */
export function alDemonio(demonio: URL, ruta: string): RequestOptions {
  return {
    protocol: demonio.protocol,
    hostname: demonio.hostname,
    port: demonio.port,
    path: ruta,
    // Explícito: NODE_TLS_REJECT_UNAUTHORIZED=0 en el entorno no apaga la comprobación del
    // certificado del demonio (la autoridad, la del sistema o NODE_EXTRA_CA_CERTS).
    rejectUnauthorized: true,
    timeout: 10_000,
  };
}

/** Lee el cuerpo de `req` hasta `max` bytes; null si pasa de ahí (y deja de leer). */
export function leerCuerpo(req: IncomingMessage, max: number): Promise<Buffer | null> {
  return new Promise((ok) => {
    const trozos: Buffer[] = [];
    let largo = 0;
    let fuera = false;
    req.on("data", (t: Buffer) => {
      if (fuera) return;
      largo += t.length;
      if (largo > max) {
        fuera = true;
        req.pause();
        ok(null);
        return;
      }
      trozos.push(t);
    });
    req.on("end", () => {
      if (!fuera) ok(Buffer.concat(trozos));
    });
    req.on("error", () => {
      if (!fuera) ok(null);
    });
  });
}
