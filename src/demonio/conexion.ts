// SPDX-License-Identifier: GPL-3.0-or-later
// Una sesión con mae-daemon en modo `key` con mTLS (la única que usamos: ADR-0004, enmienda). La
// clave del cliente es una identidad desechable del entorno de desarrollo; la del demonio va fijada
// por su huella y se comprueba antes de enviar ningún mensaje (el saludo TLS, con el certificado del
// cliente, va antes por fuerza). El sobre (JSON-RPC 2.0 con marcos Content-Length) pasa tal cual:
// este módulo no interpreta métodos.
//
// `pedir` usa identificadores de texto con un prefijo propio; `enviar`, que lleva mensajes ajenos
// (los del puente), rechaza ese prefijo: las respuestas nunca se cruzan.
//
// Ojo: en TLS 1.3 el cliente da por hecho el saludo antes de que el demonio compruebe su certificado.
// Que el demonio aceptó la clave solo se sabe con la primera respuesta.
import { connect, type TLSSocket } from "node:tls";
import { clavePublicaCruda, huella } from "./identidad.ts";
import { enmarcar, LectorMarcos } from "./marcos.ts";

export interface OpcionesConexion {
  host: string;
  puerto: number;
  /** PKCS#8 en PEM. */
  clave: string;
  /** X.509 en PEM. */
  certificado: string;
  /** La huella ("SHA256:…") de la clave Ed25519 del demonio. */
  huellaDemonio: string;
  /** Plazo para el saludo TLS, en milisegundos. */
  plazoMs?: number;
  /** Los temporizadores del plazo (las pruebas dan unos de mentira para no depender del reloj). */
  temporizador?: Temporizador;
}

export interface Temporizador {
  poner(f: () => void, ms: number): unknown;
  quitar(t: unknown): void;
}

const RELOJ: Temporizador = {
  poner: (f, ms) => setTimeout(f, ms),
  quitar: (t) => {
    clearTimeout(t as ReturnType<typeof setTimeout>);
  },
};

export class HuellaDemonioDistinta extends Error {
  override name = "HuellaDemonioDistinta";
}

export class ErrorDemonio extends Error {
  override name = "ErrorDemonio";
  readonly codigo: number;
  /** El tipo que da MAE en error.data.kind, si lo da: se decide por él, nunca por el texto. */
  readonly tipo: string | undefined;
  /** error.data, si es un objeto (por ejemplo, el parámetro que falló en un -32602). */
  readonly datos: Record<string, unknown> | undefined;
  constructor(codigo: number, mensaje: string, datos?: Record<string, unknown>) {
    super(mensaje);
    this.codigo = codigo;
    this.datos = datos;
    this.tipo = typeof datos?.["kind"] === "string" ? datos["kind"] : undefined;
  }
}

type Mensaje = Record<string, unknown>;

/** El prefijo de los identificadores de `pedir`. */
export const PREFIJO_PEDIR = "mae-web/";

export class ConexionDemonio {
  private readonly lector = new LectorMarcos();
  private readonly pendientes = new Map<
    string,
    { ok: (r: unknown) => void; mal: (e: Error) => void }
  >();
  private readonly oyentes: ((m: Mensaje) => void)[] = [];
  private readonly alCerrar: ((e: Error) => void)[] = [];
  private siguiente = 1;
  private muerto: Error | undefined;
  private readonly socket: TLSSocket;

  private constructor(socket: TLSSocket) {
    this.socket = socket;
    socket.on("data", (trozo: Buffer) => {
      let mensajes: unknown[];
      try {
        mensajes = this.lector.empujar(trozo);
      } catch (e) {
        this.morir(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      for (const m of mensajes) {
        if (this.muerto) return;
        this.recibir(m);
      }
    });
    socket.on("error", (e) => {
      this.morir(e);
    });
    socket.on("close", () => {
      this.morir(new Error("el demonio cerró la conexión"));
    });
  }

  static abrir(op: OpcionesConexion): Promise<ConexionDemonio> {
    return new Promise((resolver, rechazar) => {
      const socket = connect({
        host: op.host,
        port: op.puerto,
        servername: "mae-daemon",
        key: op.clave,
        cert: op.certificado,
        minVersion: "TLSv1.3",
        // El certificado del demonio es autofirmado: la confianza es la huella fijada, que se
        // comprueba abajo antes de devolver la conexión. Sin esa comprobación esto aceptaría a
        // cualquiera.
        rejectUnauthorized: false,
      });
      const reloj = op.temporizador ?? RELOJ;
      const plazo = reloj.poner(() => {
        socket.destroy();
        rechazar(new Error("el saludo TLS con el demonio no terminó a tiempo"));
      }, op.plazoMs ?? 10_000);
      socket.once("error", (e) => {
        reloj.quitar(plazo);
        rechazar(e);
      });
      socket.once("secureConnect", () => {
        reloj.quitar(plazo);
        let vista: string;
        try {
          const cert = socket.getPeerX509Certificate();
          if (cert === undefined) throw new Error("el demonio no presentó certificado");
          vista = huella(clavePublicaCruda(cert.publicKey));
        } catch (e) {
          socket.destroy();
          rechazar(e instanceof Error ? e : new Error(String(e)));
          return;
        }
        if (vista !== op.huellaDemonio) {
          socket.destroy();
          rechazar(
            new HuellaDemonioDistinta(`el demonio presenta ${vista}, no ${op.huellaDemonio}`),
          );
          return;
        }
        resolver(new ConexionDemonio(socket));
      });
    });
  }

  /** Envía un mensaje tal cual (petición o notificación). */
  enviar(mensaje: Mensaje): void {
    const id = mensaje["id"];
    if (typeof id === "string" && id.startsWith(PREFIJO_PEDIR)) {
      throw new Error(`el identificador ${id} está reservado para pedir()`);
    }
    this.escribir(mensaje);
  }

  private escribir(mensaje: Mensaje): void {
    if (this.muerto) throw this.muerto;
    this.socket.write(enmarcar(mensaje));
  }

  /** Una petición con id propio; resuelve con `result` o rechaza con ErrorDemonio. */
  pedir(metodo: string, params?: unknown): Promise<unknown> {
    if (this.muerto) return Promise.reject(this.muerto);
    const id = `${PREFIJO_PEDIR}${String(this.siguiente++)}`;
    return new Promise((ok, mal) => {
      this.pendientes.set(id, { ok, mal });
      try {
        this.escribir({
          jsonrpc: "2.0",
          id,
          method: metodo,
          ...(params === undefined ? {} : { params }),
        });
      } catch (e) {
        this.pendientes.delete(id);
        mal(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  /** Todo lo que llega y no es respuesta a `pedir` (notificaciones y respuestas a `enviar`). */
  alRecibir(oyente: (m: Mensaje) => void): void {
    this.oyentes.push(oyente);
  }

  /** Se llama una vez cuando la conexión muere, con el motivo. */
  alMorir(oyente: (e: Error) => void): void {
    if (this.muerto) oyente(this.muerto);
    else this.alCerrar.push(oyente);
  }

  cerrar(): void {
    this.morir(new Error("conexión cerrada"));
  }

  private recibir(m: unknown): void {
    if (typeof m !== "object" || m === null || Array.isArray(m)) {
      this.morir(new Error("el demonio envió algo que no es un objeto JSON-RPC"));
      return;
    }
    const msg = m as Mensaje;
    const id = msg["id"];
    const p = typeof id === "string" ? this.pendientes.get(id) : undefined;
    if (p && typeof id === "string" && !("method" in msg)) {
      this.pendientes.delete(id);
      const error = msg["error"] as
        { code?: unknown; message?: unknown; data?: unknown } | null | undefined;
      if (error) {
        const codigo = typeof error.code === "number" ? error.code : 0;
        const datos =
          typeof error.data === "object" && error.data !== null && !Array.isArray(error.data)
            ? (error.data as Record<string, unknown>)
            : undefined;
        p.mal(
          new ErrorDemonio(
            codigo,
            typeof error.message === "string" ? error.message : "error del demonio",
            datos,
          ),
        );
      } else {
        p.ok(msg["result"]);
      }
      return;
    }
    for (const o of this.oyentes) {
      try {
        o(msg);
      } catch (e) {
        // Un oyente roto deja el flujo a medias: se corta la conexión, con su error.
        this.morir(e instanceof Error ? e : new Error(String(e)));
        return;
      }
    }
  }

  private morir(e: Error): void {
    if (this.muerto) return;
    this.muerto = e;
    this.socket.destroy();
    for (const p of this.pendientes.values()) p.mal(e);
    this.pendientes.clear();
    for (const o of this.alCerrar.splice(0)) o(e);
  }
}
