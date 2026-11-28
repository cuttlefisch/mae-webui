// SPDX-License-Identifier: GPL-3.0-or-later
// La sesión del servidor, vista desde el SharedWorker del editor (ADR-0005, enmienda del 2026-11-21):
// el servidor es el cliente OIDC y guarda los tokens; el navegador solo lleva la cookie de la sesión
// (HttpOnly: este código no la ve). Lo que el SharedWorker sabe de la sesión sale de GET /_/yo: quién es,
// el emisor (el iss que la pestaña firma con el reto de la vinculación) y el token anti-CSRF para salir.
//
// - Entrar: la pestaña va a /_/entrar?a=<su ruta> y el servidor la trae de vuelta (en ella misma; en
//   una ventana aparte si hay cambios sin mandar: sesion.ts, ClienteSesion.entrar). Al volver, la
//   pestaña saluda otra vez al SharedWorker, y este mira /_/yo (refrescar).
// - Salir: la pestaña manda el formulario de /_/salir con el token anti-CSRF (sesion.ts).
// - Lo del demonio por HTTP va por /_/ (sesion.ts, sin token); el WebSocket, con los tickets del
//   servidor (transporte-c.ts, ticketsDelServidor).
import { cuentaDe } from "./copias-dispositivo.ts";
import type { Estado, Quien } from "./oidc.ts";
import type { SesionDelTrabajador } from "./sesion.ts";

/** Quién es la sesión (src/servicio/bff/pasarela.ts). */
export const RUTA_YO = "/_/yo";
/** Donde se entra (src/servicio/sesion/rutas.ts). */
export const RUTA_ENTRAR = "/_/entrar";

export const MENSAJE_FUERA = "No has entrado. Entra para conectar.";
export const MENSAJE_SIN_SERVIDOR = "No se pudo saber si has entrado: el servidor no contesta.";

/** Lo que se usa de fetch para /_/yo (las pruebas ponen el suyo). */
export type PedirYo = (
  url: string,
  init: {
    method: "GET";
    headers: Record<string, string>;
    cache: "no-store";
    credentials: "same-origin";
    redirect: "error";
  },
) => Promise<{ status: number; text(): Promise<string> }>;

/** Lo que dice /_/yo, comprobado. */
export interface Yo {
  iss: string;
  /** La audiencia del demonio, la que se firma con el reto (de la configuración del servidor). */
  aud: string;
  quien: Quien;
  csrf: string;
  /**
   * Las KB en las que el editor firma cada edición (MAE_WEB_FIRMAR_KBS del servidor; ADR-0017). Sin el
   * campo (un servidor que no lo dice), no se sabe: se firma en todas.
   */
  firmar?: string[];
}

/**
 * Un emisor o una audiencia: https, o http solo en el propio puesto (localhost o 127.0.0.1, como la
 * excepción de OAuth para lo local: el authentik y el demonio de desarrollo); sin espacios.
 */
const URL_DE_CONFIANZA =
  /^(?:https:\/\/[^\s/]|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?(?:\/|$))[^\s]{0,2048}$/;

const textoCorto = (v: unknown): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= 256;

/** El cuerpo de /_/yo, o un error si no tiene su forma. */
export function leerYo(texto: string): Yo {
  let o: Record<string, unknown> | null;
  try {
    o = JSON.parse(texto) as Record<string, unknown> | null;
  } catch {
    o = null;
  }
  const iss = o?.["iss"];
  const aud = o?.["aud"];
  const sub = o?.["sub"];
  const csrf = o?.["csrf"];
  const nombre = o?.["nombre"];
  const usuario = o?.["usuario"];
  const firmar = o?.["firmar"];
  if (
    typeof iss !== "string" ||
    !URL_DE_CONFIANZA.test(iss) ||
    typeof aud !== "string" ||
    !URL_DE_CONFIANZA.test(aud) ||
    !textoCorto(sub) ||
    typeof csrf !== "string" ||
    !/^[A-Za-z0-9_-]{16,256}$/.test(csrf) ||
    (nombre !== undefined && !textoCorto(nombre)) ||
    (usuario !== undefined && !textoCorto(usuario)) ||
    (firmar !== undefined &&
      (!Array.isArray(firmar) ||
        !firmar.every((k) => typeof k === "string" && /^[a-z0-9][a-z0-9-]{0,62}$/.test(k))))
  ) {
    throw new Error("/_/yo no tiene su forma");
  }
  return {
    iss,
    aud,
    csrf,
    ...(firmar === undefined ? {} : { firmar: firmar as string[] }),
    quien: {
      sub,
      grupos: [],
      ...(nombre === undefined ? {} : { nombre }),
      ...(usuario === undefined ? {} : { usuario }),
    },
  };
}

export class SesionDelServidor implements SesionDelTrabajador {
  private readonly origen: string;
  private readonly pedir: PedirYo;
  private actual: Estado = { estado: "fuera", mensaje: MENSAJE_FUERA };
  private yo: Yo | undefined;
  private readonly oyentes = new Set<(e: Estado) => void>();
  private enCurso: Promise<void> | undefined;

  constructor(origen: string, pedir: PedirYo = (u, i) => fetch(u, i)) {
    this.origen = origen;
    this.pedir = pedir;
  }

  get estado(): Estado {
    return this.actual;
  }
  get emisor(): string {
    return this.yo?.iss ?? "";
  }
  get audiencia(): string | undefined {
    return this.yo?.aud;
  }
  /**
   * La cuenta de la sesión (el emisor y el sujeto, cuentaDe), o undefined fuera de ella: la clave de la
   * copia recordada en este dispositivo (copias-dispositivo.ts).
   */
  get cuenta(): string | undefined {
    return this.yo === undefined || this.actual.estado !== "dentro"
      ? undefined
      : cuentaDe(this.yo.iss, this.yo.quien.sub);
  }
  /**
   * Si el editor firma en `kb` (/_/yo, «firmar»), o undefined mientras no se sabe: entonces quien lo
   * usa tiene que suponer que sí (trabajador-compartido.ts: lo escrito espera, nunca sale sin firmar).
   */
  firmaEn(kb: string): boolean | undefined {
    return this.yo?.firmar === undefined ? undefined : this.yo.firmar.includes(kb);
  }

  /**
   * Si lo que se escriba en `kb` tiene que salir firmado: lo dice /_/yo y, mientras no se sabe, que sí
   * (lo escrito espera; nunca sale sin firmar en una KB que firma).
   */
  debeFirmar(kb: string): boolean {
    return this.firmaEn(kb) ?? true;
  }

  get csrf(): string | undefined {
    return this.yo?.csrf;
  }

  alCambiar(f: (e: Estado) => void): void {
    this.oyentes.add(f);
  }

  private poner(e: Estado, yo: Yo | undefined): void {
    this.yo = yo;
    if (JSON.stringify(e) === JSON.stringify(this.actual)) return;
    this.actual = e;
    for (const f of this.oyentes) f(e);
  }

  /** Mira /_/yo. Varias a la vez (varias pestañas que saludan) comparten la misma petición. */
  refrescar(): Promise<void> {
    this.enCurso ??= this.mirar().finally(() => {
      this.enCurso = undefined;
    });
    return this.enCurso;
  }

  private async mirar(): Promise<void> {
    let r: { status: number; texto: string };
    try {
      const x = await this.pedir(new URL(RUTA_YO, this.origen).href, {
        method: "GET",
        headers: { "X-Mae-Web": "1" },
        cache: "no-store",
        credentials: "same-origin",
        redirect: "error",
      });
      r = { status: x.status, texto: await x.text() };
    } catch {
      this.poner({ estado: "error", mensaje: MENSAJE_SIN_SERVIDOR }, undefined);
      return;
    }
    if (r.status === 401) {
      this.poner({ estado: "fuera", mensaje: MENSAJE_FUERA }, undefined);
      return;
    }
    let yo: Yo;
    try {
      if (r.status !== 200) throw new Error(String(r.status));
      yo = leerYo(r.texto);
    } catch {
      this.poner({ estado: "error", mensaje: MENSAJE_SIN_SERVIDOR }, undefined);
      return;
    }
    this.poner({ estado: "dentro", quien: yo.quien }, yo);
  }

  /**
   * /_/entrar, con `volver` (la ruta de la pestaña) en ?a=: el servidor la comprueba y la guarda con la
   * entrada (src/servicio/bff/volver.ts); aquí solo se codifica.
   */
  iniciar(volver?: string): Promise<string> {
    const u = new URL(RUTA_ENTRAR, this.origen);
    if (volver !== undefined) u.searchParams.set("a", volver);
    return Promise.resolve(u.href);
  }

  /** Sale la pestaña, con el formulario (ControlSesion le da el token anti-CSRF). */
  salir(): Promise<void> {
    return Promise.resolve();
  }
}
