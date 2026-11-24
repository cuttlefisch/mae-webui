// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que comparten las rutas del editor en el servidor (ws.ts, pasarela.ts): de dónde viene una
// petición, los topes por persona, cómo se contesta y cómo se le pide al demonio.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { RequestOptions } from "node:https";
import type { SesionViva } from "../sesion/sesiones.ts";

/** Lo que necesitan de las sesiones (sesiones.ts las da; las pruebas, de mentira). */
export interface FuenteDeSesiones {
  de(id: string | null): SesionViva | null;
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
}

/** Los cubos de cada persona: duran aunque se cierren sus sockets (reconectar no los llena). */
export class Cubos {
  private readonly cubos = new Map<string, Cubo>();
  private readonly porSegundo: number;
  private readonly max: number;
  constructor(porSegundo: number, max: number) {
    this.porSegundo = porSegundo;
    this.max = max;
  }
  de(sub: string): Cubo {
    let c = this.cubos.get(sub);
    if (c === undefined) {
      c = new Cubo(this.porSegundo, this.max);
      this.cubos.set(sub, c);
    }
    return c;
  }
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
