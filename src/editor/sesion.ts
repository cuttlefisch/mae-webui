// SPDX-License-Identifier: GPL-3.0-or-later
// La sesión OIDC entre las pestañas y el SharedWorker (ADR-0004, enmienda del 2026-11-15): lo que se
// dicen por el mismo puerto que el editor (mensajes «sesion/…», aparte de los de mensajes.ts), el
// lado del SharedWorker (ControlSesion, dueño de la SesionOidc de oidc.ts) y el de la pestaña
// (ClienteSesion, que abre la ventana para entrar y lleva la vuelta al SharedWorker).
//
// Los tokens no salen del SharedWorker: a las pestañas solo llega el estado de la sesión, quién es, y
// lo que dice MAE (kb/query.my_kbs). Lo que va de la pestaña al SharedWorker es la vuelta de la
// autorización (el código, que sin el verificador PKCE no sirve, y el state).
//
// La vinculación de la clave (la página de la clave, ADR-0017): el SharedWorker pide el reto
// (POST /identity/challenge) y presenta la prueba (POST /identity/bind) con el token de su sesión; la
// pestaña firma el reto con la clave, que nunca llega aquí. Con el reto, el SharedWorker dice el emisor
// y el sujeto de SU sesión (la configuración y su token de identidad), nunca los que trae el reto: son
// los que la pestaña firma como suyos.
//
// La sesión del SharedWorker (SesionDelTrabajador) es una de dos: la del servidor (sesion-servidor.ts;
// ADR-0005, enmienda del 2026-11-21), en la que el token no llega nunca al navegador y todo va por las
// rutas /_/ del servidor con la cookie, o la OIDC de este SharedWorker (oidc.ts), con su token.
import type { Estado } from "./oidc.ts";
import type { PedirHttp } from "./transporte-c.ts";

/** Una KB de kb/query.my_kbs (MAE 0.14.152). */
export interface KbDeLaLista {
  kb_id: string;
  title: string | null;
  role: string;
  encryption: string;
}

export type ASesion =
  | { t: "sesion/hola" }
  | { t: "sesion/entrar" }
  | { t: "sesion/vuelta"; code?: string; state?: string; error?: string }
  | { t: "sesion/salir" }
  | { t: "sesion/mis-kbs" }
  | { t: "sesion/reto"; n: number; huella: string }
  | { t: "sesion/vincular"; n: number; cuerpo: CuerpoVincular };

export type DeSesion =
  | { t: "sesion/estado"; estado: Estado }
  | { t: "sesion/autorizar"; url: string }
  /** `url`: la salida del proveedor; `csrf`: salir por el servidor (POST /_/salir) con ese token. */
  | { t: "sesion/salida"; url?: string; csrf?: string }
  | { t: "sesion/mis-kbs"; kbs: KbDeLaLista[] }
  | ({ t: "sesion/reto"; n: number } & RetoDeLaSesion)
  | ({ t: "sesion/vinculada"; n: number } & Vinculacion)
  | {
      t: "sesion/error";
      que: "entrar" | "vuelta" | "salir" | "mis-kbs";
      mensaje: string;
    }
  | {
      t: "sesion/error";
      que: "reto" | "vincular";
      n: number;
      mensaje: string;
      /** El tipo de la negativa del demonio (kind, o error), si la hubo. */
      tipo?: string;
      /** El campo de una negativa binding_conflict (subject o fingerprint). */
      campo?: string;
      /** El estado HTTP, si la hubo. */
      estado?: number;
      /** El demonio no contestó a tiempo (PLAZO_IDENTIDAD_MS). */
      sinRespuesta?: true;
    };

/** El cuerpo de POST /identity/bind: el de mae-crypto signChallenge (base64 con relleno). */
export interface CuerpoVincular {
  challenge_id: string;
  public_key: string;
  signature: string;
}

/**
 * Un reto del demonio para la pestaña: su texto, su identificador, y el emisor y el sujeto de la
 * sesión del SharedWorker (no los del reto).
 */
export interface RetoDeLaSesion {
  reto: string;
  id: string;
  iss: string;
  sub: string;
  /** La audiencia del demonio, de la sesión (la del servidor: /_/yo), si la da: tampoco del reto. */
  aud?: string;
}

/** Lo que dice el demonio de una vinculación hecha. */
export interface Vinculacion {
  principal: string;
  kind: string;
  bound_by: string;
}

/** Lo que se usa de un MessagePort (las pruebas ponen el suyo). */
export interface PuertoSesion {
  postMessage(m: unknown): void;
  addEventListener(tipo: "message", f: (e: MessageEvent) => void): void;
}

/** La ruta de kb/query.* en el mismo origen, con un token (desarrollo/pasarela-c.ts). */
export const RUTA_CONSULTA = "/mae/kb/query";
/** Las de la vinculación (POST /identity/challenge e /identity/bind del escucha), igual. */
export const RUTA_RETO = "/mae/identity/challenge";
export const RUTA_VINCULAR = "/mae/identity/bind";
/** Las mismas por el servidor, con la cookie de la sesión (src/servicio/bff/pasarela.ts). */
export const RUTA_CONSULTA_SERVIDOR = "/_/kb/query";
export const RUTA_RETO_SERVIDOR = "/_/identity/challenge";
export const RUTA_VINCULAR_SERVIDOR = "/_/identity/bind";
/** Salir por el servidor: un formulario con el token anti-CSRF (src/servicio/sesion/rutas.ts). */
export const RUTA_SALIR_SERVIDOR = "/_/salir";

/**
 * Lo que ControlSesion necesita de la sesión del SharedWorker. La de oidc.ts lo cumple tal cual; la del
 * servidor (sesion-servidor.ts) no tiene token (null): sus peticiones van por /_/ con la cookie.
 */
export interface SesionDelTrabajador {
  readonly estado: Estado;
  /** El emisor de la sesión: el iss que la pestaña firma con el reto. */
  readonly emisor: string;
  /** La audiencia del demonio, si la sesión la sabe (la del servidor): la que se firma con el reto. */
  readonly audiencia?: string | undefined;
  alCambiar(f: (e: Estado) => void): void;
  /** La URL que abre la pestaña para entrar. */
  iniciar(): Promise<string>;
  completar(vuelta: { code?: string; state?: string; error?: string }): Promise<unknown>;
  /** Sale; la URL de salida del proveedor, si la hay. */
  salir(): Promise<string | undefined>;
  /** El token para el demonio; null si las peticiones van por el servidor. */
  token(): Promise<string | null>;
  /** Vuelve a mirar la sesión (cada vez que una pestaña saluda). */
  refrescar?(): Promise<void>;
  /** Con el servidor: el token anti-CSRF de la sesión, para salir. */
  readonly csrf?: string | undefined;
}

/**
 * Cómo va una petición al demonio: con `token`, «Authorization: Bearer» y sin cookies; sin él (null),
 * por el servidor, con la cookie y la cabecera propia (X-Mae-Web: 1).
 */
function autorizacion(token: string | null): {
  headers: Record<string, string>;
  credentials: "omit" | "same-origin";
} {
  return token === null
    ? { headers: { "X-Mae-Web": "1" }, credentials: "same-origin" }
    : { headers: { Authorization: `Bearer ${token}` }, credentials: "omit" };
}

const texto = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 && v.length <= 4096 ? v : undefined;

/**
 * Una llamada kb/query.* al escucha HTTPS del demonio, por el mismo origen, con el token de quien
 * pregunta. El error no lleva el cuerpo: el estado, y el código y el tipo de MAE si los hay.
 */
export async function consultarKb(
  url: string,
  token: string | null,
  metodo: string,
  params: Record<string, unknown>,
  pedir: PedirConsulta = (u, i) => fetch(u, i),
): Promise<unknown> {
  const a = autorizacion(token);
  const r = await pedir(url, {
    method: "POST",
    headers: { ...a.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: metodo, params }),
    cache: "no-store",
    credentials: a.credentials,
    redirect: "error",
  });
  let v: unknown;
  try {
    v = JSON.parse(await r.text());
  } catch {
    v = undefined;
  }
  const o = typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
  if (r.status !== 200) {
    // El tipo de MAE (kind: group_required, identity_not_bound…) si lo hay; si no, error (un 401
    // invalid_token no lleva kind). Como /ws/ticket (transporte-c.ts). Nada más del cuerpo.
    const e = typeof o["kind"] === "string" ? o["kind"] : o["error"];
    const codigo = typeof e === "string" && /^[a-z_]{1,64}$/.test(e) ? ` ${e}` : "";
    throw new Error(`${metodo}: ${String(r.status)}${codigo}`);
  }
  const error = o["error"] as { code?: unknown; data?: { kind?: unknown } } | undefined;
  if (error !== undefined) {
    // data.kind, con la misma guarda que el código del escucha: solo un identificador, nunca texto
    // libre de la respuesta (llega a la pestaña como mensaje).
    const k = error.data?.kind;
    const tipo = typeof k === "string" && /^[a-z_]{1,64}$/.test(k) ? ` ${k}` : "";
    throw new Error(
      `${metodo}: ${typeof error.code === "number" ? String(error.code) : "?"}${tipo}`,
    );
  }
  return o["result"];
}

/**
 * Lo más que el SharedWorker espera al demonio en /identity/* (cada petición, con su cuerpo). El reto
 * y la vinculación son una consulta y una escritura del demonio, sin nada pesado: lo más lento medido
 * contra el demonio de desarrollo cargado fue un saludo TLS, 4,7 s (vite.config.ts); 15 s son más de
 * tres veces eso. Menos que PLAZO_TRABAJADOR_MS, para que la pestaña reciba el «no contestó» del
 * SharedWorker antes de rendirse ella.
 */
export const PLAZO_IDENTIDAD_MS = 15_000;

/**
 * Lo más que la pestaña espera al SharedWorker por un reto o una vinculación: el token (que puede
 * renovarse) y PLAZO_IDENTIDAD_MS. Pasado, la petición se rechaza aunque el SharedWorker no conteste
 * nunca (colgado o muerto): la página de la clave no se queda esperando con la clave dentro.
 */
export const PLAZO_TRABAJADOR_MS = 30_000;

/** Nadie contestó a tiempo: el demonio (en el SharedWorker) o el SharedWorker (en la pestaña). */
export class SinRespuesta extends Error {
  override readonly name = "SinRespuesta";
}

/** Por qué se canceló una petición: el motivo de su señal, o un AbortError. */
function motivoDe(senal: AbortSignal | undefined): Error {
  const m: unknown = senal?.reason;
  return m instanceof Error ? m : new DOMException("La petición se canceló.", "AbortError");
}

/** Un identificador de MAE (kind, error, field): nada de texto libre de una respuesta. */
const IDENTIFICADOR = /^[a-z_]{1,64}$/;

/**
 * Una negativa del escucha a /identity/*: el estado HTTP, el tipo (kind de MAE o, si no, error) y,
 * en binding_conflict, el campo. Nunca error_description ni nada más del cuerpo.
 */
export class ErrorDelDemonio extends Error {
  readonly estado: number;
  readonly tipo: string | undefined;
  readonly campo: string | undefined;
  constructor(que: string, estado: number, tipo?: string, campo?: string) {
    super(`${que}: ${String(estado)}${tipo === undefined ? "" : ` ${tipo}`}`);
    this.name = "ErrorDelDemonio";
    this.estado = estado;
    this.tipo = tipo;
    this.campo = campo;
  }
}

/**
 * POST de un cuerpo JSON a /identity/* por el mismo origen, con el token de la sesión. Con plazo
 * (`plazoMs`, PLAZO_IDENTIDAD_MS si no): pasado, la petición se aborta y se rechaza con SinRespuesta,
 * conteste o no `pedir` a la señal. `senal` la cancela antes (la página de la clave, al olvidar).
 */
export async function pedirIdentidad(
  url: string,
  token: string | null,
  cuerpo: Record<string, unknown>,
  pedir: PedirConsulta = (u, i) => fetch(u, i),
  op: { plazoMs?: number | undefined; senal?: AbortSignal | undefined } = {},
): Promise<Record<string, unknown>> {
  const que = new URL(url).pathname.replace(/^\/(?:mae|_)\//, "/");
  if (op.senal?.aborted === true) throw motivoDe(op.senal);
  // La petición se aborta al pasar el plazo o al cancelarla `senal`; y se rechaza en ese momento,
  // la oiga `pedir` o no.
  const corte = new AbortController();
  let reloj: ReturnType<typeof setTimeout> | undefined;
  let cancelar: () => void = () => undefined;
  const corta = new Promise<never>((_ok, mal) => {
    reloj = setTimeout(() => {
      corte.abort();
      mal(new SinRespuesta(`${que}: sin respuesta`));
    }, op.plazoMs ?? PLAZO_IDENTIDAD_MS);
    cancelar = () => {
      corte.abort();
      mal(motivoDe(op.senal));
    };
    op.senal?.addEventListener("abort", cancelar, { once: true });
  });
  const leer = (async () => {
    const a = autorizacion(token);
    const r = await pedir(url, {
      method: "POST",
      headers: { ...a.headers, "Content-Type": "application/json" },
      body: JSON.stringify(cuerpo),
      cache: "no-store",
      credentials: a.credentials,
      redirect: "error",
      signal: corte.signal,
    });
    return { status: r.status, texto: await r.text() };
  })();
  // Si se corta antes, lo que acabe después (la petición abortada) no queda sin atender.
  leer.catch(() => undefined);
  let r: { status: number; texto: string };
  try {
    r = await Promise.race([leer, corta]);
  } finally {
    clearTimeout(reloj);
    op.senal?.removeEventListener("abort", cancelar);
  }
  let v: unknown;
  try {
    v = JSON.parse(r.texto);
  } catch {
    v = undefined;
  }
  const o =
    typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  if (r.status !== 200) {
    const k = typeof o["kind"] === "string" ? o["kind"] : o["error"];
    const tipo = typeof k === "string" && IDENTIFICADOR.test(k) ? k : undefined;
    const f = o["field"];
    const campo = typeof f === "string" && IDENTIFICADOR.test(f) ? f : undefined;
    throw new ErrorDelDemonio(que, r.status, tipo, campo);
  }
  return o;
}

/** Lo más largo que se admite de un reto (MAX_CHALLENGE_BYTES de MAE es menor). */
const MAX_RETO = 4096;

/**
 * La respuesta de /identity/challenge: challenge_id, challenge (el texto que se firma) y expires_in.
 * Con la vinculación apagada, MAE contesta 200 con la sonda del portador, sin challenge_id: eso no es
 * un reto, y se dice.
 */
export function leerReto(o: Record<string, unknown>): { id: string; reto: string } {
  const id = o["challenge_id"];
  const reto = o["challenge"];
  if (
    typeof id !== "string" ||
    !/^[A-Za-z0-9_-]{8,128}$/.test(id) ||
    typeof reto !== "string" ||
    reto.length === 0 ||
    reto.length > MAX_RETO ||
    typeof o["expires_in"] !== "number"
  ) {
    throw new ErrorDelDemonio("/identity/challenge", 200, "binding_unavailable");
  }
  return { id, reto };
}

/** Lo que dice /identity/bind al vincular: principal, kind y bound_by, solo identificadores. */
export function leerVinculacion(o: Record<string, unknown>): Vinculacion {
  const { principal, kind, bound_by } = o;
  if (
    typeof principal !== "string" ||
    !/^SHA256:[A-Za-z0-9+/]{43}$/.test(principal) ||
    typeof kind !== "string" ||
    !IDENTIFICADOR.test(kind) ||
    typeof bound_by !== "string" ||
    !IDENTIFICADOR.test(bound_by)
  ) {
    throw new ErrorDelDemonio("/identity/bind", 200, "unexpected_answer");
  }
  return { principal, kind, bound_by };
}

export type PedirConsulta = (
  url: string,
  init: {
    method: "POST";
    headers: Record<string, string>;
    body: string;
    cache: "no-store";
    credentials: "omit" | "same-origin";
    redirect: "error";
    signal?: AbortSignal;
  },
) => ReturnType<PedirHttp>;

/** Las KB de kb/query.my_kbs, con la forma de MAE; si no la tiene, un error. */
export function leerMisKbs(r: unknown): KbDeLaLista[] {
  const kbs = (r as { kbs?: unknown } | null | undefined)?.kbs;
  if (!Array.isArray(kbs)) throw new Error("kb/query.my_kbs no dio una lista");
  return kbs.map((k: unknown) => {
    const o = k as Record<string, unknown> | null;
    if (
      typeof o?.["kb_id"] !== "string" ||
      !(typeof o["title"] === "string" || o["title"] === null) ||
      typeof o["role"] !== "string" ||
      typeof o["encryption"] !== "string"
    ) {
      throw new Error("kb/query.my_kbs dio una KB sin su forma");
    }
    return { kb_id: o["kb_id"], title: o["title"], role: o["role"], encryption: o["encryption"] };
  });
}

/** El lado del SharedWorker: atiende los mensajes «sesion/…» de cada pestaña. */
export class ControlSesion {
  private readonly sesion: SesionDelTrabajador;
  private readonly origen: string;
  private readonly pedir: PedirConsulta | undefined;
  private readonly puertos = new Set<PuertoSesion>();

  constructor(sesion: SesionDelTrabajador, origen: string, pedir?: PedirConsulta) {
    this.sesion = sesion;
    this.origen = origen;
    this.pedir = pedir;
    sesion.alCambiar((estado) => {
      for (const p of this.puertos) this.enviar(p, { t: "sesion/estado", estado });
    });
  }

  conectar(p: PuertoSesion): void {
    p.addEventListener("message", (e) => {
      const m = e.data as { t?: unknown } | null;
      if (typeof m?.t !== "string") return;
      if (m.t === "adios") {
        this.puertos.delete(p);
        return;
      }
      if (!m.t.startsWith("sesion/")) return;
      void this.atender(p, m as ASesion);
    });
  }

  /** La URL de una petición al demonio: por el servidor sin token, por /mae/… con él. */
  private url(token: string | null, que: "consulta" | "reto" | "vincular"): string {
    const ruta =
      token === null
        ? {
            consulta: RUTA_CONSULTA_SERVIDOR,
            reto: RUTA_RETO_SERVIDOR,
            vincular: RUTA_VINCULAR_SERVIDOR,
          }
        : { consulta: RUTA_CONSULTA, reto: RUTA_RETO, vincular: RUTA_VINCULAR };
    return new URL(ruta[que], this.origen).href;
  }

  private enviar(p: PuertoSesion, m: DeSesion): void {
    try {
      p.postMessage(m);
    } catch (e) {
      console.error("no se pudo mandar a una pestaña:", e);
    }
  }

  private async atender(p: PuertoSesion, m: ASesion): Promise<void> {
    if (m.t === "sesion/reto" || m.t === "sesion/vincular") {
      await this.atenderVinculacion(p, m);
      return;
    }
    const que = m.t.slice("sesion/".length) as "hola" | "entrar" | "vuelta" | "salir" | "mis-kbs";
    try {
      switch (m.t) {
        case "sesion/hola":
          this.puertos.add(p);
          // Con el servidor, la sesión pudo empezar o acabar en otra ventana: se mira otra vez.
          await this.sesion.refrescar?.();
          this.enviar(p, { t: "sesion/estado", estado: this.sesion.estado });
          return;
        case "sesion/entrar":
          this.enviar(p, { t: "sesion/autorizar", url: await this.sesion.iniciar() });
          return;
        case "sesion/vuelta": {
          // Solo lo que se espera, y como texto.
          const code = texto(m.code);
          const state = texto(m.state);
          const error = texto(m.error);
          await this.sesion.completar({
            ...(code === undefined ? {} : { code }),
            ...(state === undefined ? {} : { state }),
            ...(error === undefined ? {} : { error }),
          });
          return;
        }
        case "sesion/salir": {
          // Con el servidor, sale la pestaña (un formulario a /_/salir con el token anti-CSRF).
          const csrf = this.sesion.csrf;
          const url = await this.sesion.salir();
          this.enviar(p, {
            t: "sesion/salida",
            ...(url === undefined ? {} : { url }),
            ...(csrf === undefined ? {} : { csrf }),
          });
          return;
        }
        case "sesion/mis-kbs": {
          const token = await this.sesion.token();
          const url = this.url(token, "consulta");
          const r = await consultarKb(url, token, "kb/query.my_kbs", {}, this.pedir);
          this.enviar(p, { t: "sesion/mis-kbs", kbs: leerMisKbs(r) });
          return;
        }
      }
    } catch (e) {
      if (que === "hola") return;
      this.enviar(p, {
        t: "sesion/error",
        que,
        mensaje: e instanceof Error ? e.message : String(e),
      });
    }
  }

  /** El reto y la prueba de la vinculación, con el token de la sesión (ADR-0017). */
  private async atenderVinculacion(
    p: PuertoSesion,
    m: Extract<ASesion, { t: "sesion/reto" | "sesion/vincular" }>,
  ): Promise<void> {
    const n = typeof m.n === "number" && Number.isSafeInteger(m.n) ? m.n : -1;
    const que = m.t === "sesion/reto" ? "reto" : "vincular";
    try {
      if (m.t === "sesion/reto") {
        if (typeof m.huella !== "string" || !/^SHA256:[A-Za-z0-9+/]{43}$/.test(m.huella)) {
          throw new Error("no es la huella de una clave de miembro");
        }
        const token = await this.sesion.token();
        // El emisor y el sujeto de ESTA sesión, de la configuración y de su token de identidad, con el
        // token con que se pide el reto: nunca los que diga el reto.
        const quien = this.sesion.estado.quien;
        if (this.sesion.estado.estado !== "dentro" || quien === undefined) {
          throw new Error("no hay sesión");
        }
        const r = leerReto(
          await pedirIdentidad(
            this.url(token, "reto"),
            token,
            { fingerprint: m.huella },
            this.pedir,
          ),
        );
        this.enviar(p, {
          t: "sesion/reto",
          n,
          reto: r.reto,
          id: r.id,
          iss: this.sesion.emisor,
          sub: quien.sub,
          ...(this.sesion.audiencia === undefined ? {} : { aud: this.sesion.audiencia }),
        });
        return;
      }
      const c = m.cuerpo as Partial<CuerpoVincular> | null | undefined;
      const b64 = /^[A-Za-z0-9+/]{1,256}={0,2}$/;
      if (
        typeof c?.challenge_id !== "string" ||
        typeof c.public_key !== "string" ||
        typeof c.signature !== "string" ||
        !b64.test(c.public_key) ||
        !b64.test(c.signature)
      ) {
        throw new Error("la prueba no tiene la forma de /identity/bind");
      }
      const token = await this.sesion.token();
      const r = await pedirIdentidad(
        this.url(token, "vincular"),
        token,
        { challenge_id: c.challenge_id, public_key: c.public_key, signature: c.signature },
        this.pedir,
      );
      this.enviar(p, { t: "sesion/vinculada", n, ...leerVinculacion(r) });
    } catch (e) {
      this.enviar(p, {
        t: "sesion/error",
        que,
        n,
        mensaje: e instanceof Error ? e.message : String(e),
        ...(e instanceof SinRespuesta ? { sinRespuesta: true as const } : {}),
        ...(e instanceof ErrorDelDemonio
          ? {
              estado: e.estado,
              ...(e.tipo === undefined ? {} : { tipo: e.tipo }),
              ...(e.campo === undefined ? {} : { campo: e.campo }),
            }
          : {}),
      });
    }
  }
}

/** El mensaje de vuelta.html a la página que abrió la ventana. */
export const TIPO_VUELTA = "mae-web-oidc-vuelta";
/** El canal por el que llega si la ventana perdió a quien la abrió (Cross-Origin-Opener-Policy). */
export const CANAL_VUELTA = "mae-web-oidc-vuelta";

const NOMBRE_VENTANA_SALIR = "mae-web-salir";

/** El lado de la pestaña. */
export class ClienteSesion {
  private readonly puerto: PuertoSesion;
  private ventana: Window | null = null;
  estado: Estado | undefined;
  alEstado: (e: Estado) => void = () => undefined;
  alError: (que: string, mensaje: string) => void = () => undefined;
  /** El proveedor cerró su sesión (la ventana de salida volvió). */
  alSalida: () => void = () => undefined;
  private esperandoKbs: { ok: (k: KbDeLaLista[]) => void; mal: (e: Error) => void }[] = [];
  private n = 0;
  private readonly esperando = new Map<
    number,
    { ok: (v: RetoDeLaSesion | Vinculacion) => void; mal: (e: Error) => void }
  >();
  private readonly plazoMs: number;

  /** `plazoMs`: lo que se espera al SharedWorker por un reto o una vinculación (PLAZO_TRABAJADOR_MS). */
  constructor(puerto: PuertoSesion, op: { plazoMs?: number } = {}) {
    this.puerto = puerto;
    this.plazoMs = op.plazoMs ?? PLAZO_TRABAJADOR_MS;
    puerto.addEventListener("message", (e) => {
      this.recibir(e.data as DeSesion);
    });
    // La vuelta, de la ventana que abrió esta página (o por el canal, si la perdió).
    addEventListener("message", (e: MessageEvent) => {
      if (e.origin !== location.origin || this.ventana === null || e.source !== this.ventana)
        return;
      this.vuelta(e.data);
    });
    if (typeof BroadcastChannel !== "undefined") {
      new BroadcastChannel(CANAL_VUELTA).onmessage = (e: MessageEvent) => {
        if (this.ventana !== null) this.vuelta(e.data);
      };
    }
    puerto.postMessage({ t: "sesion/hola" } satisfies ASesion);
    // Al volver a esta pestaña (de la ventana de entrar o salir, o de otra), se saluda otra vez: con la
    // sesión del servidor, el SharedWorker mira si cambió.
    const otraVez = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      puerto.postMessage({ t: "sesion/hola" } satisfies ASesion);
    };
    addEventListener("focus", otraVez);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", otraVez);
  }

  /**
   * Sale por el servidor: el formulario de /_/salir con el token anti-CSRF, en la ventana de salir (o
   * en esta pestaña, si el navegador no la dejó abrir). El servidor cierra la sesión y lleva a la salida
   * del proveedor.
   */
  private salirPorElServidor(csrf: string): void {
    const f = document.createElement("form");
    f.method = "post";
    f.action = RUTA_SALIR_SERVIDOR;
    f.target = this.ventana !== null && !this.ventana.closed ? NOMBRE_VENTANA_SALIR : "_self";
    const campo = document.createElement("input");
    campo.type = "hidden";
    campo.name = "csrf";
    campo.value = csrf;
    f.append(campo);
    document.body.append(f);
    f.submit();
    f.remove();
    this.ventana = null;
  }

  private vuelta(d: unknown): void {
    const o = d as Record<string, unknown> | null;
    if (o?.["t"] !== TIPO_VUELTA) return;
    // La vuelta de la salida: la sesión del proveedor está cerrada.
    if (o["salida"] === "1") {
      this.ventana = null;
      this.alSalida();
      return;
    }
    const m: ASesion = { t: "sesion/vuelta" };
    for (const k of ["code", "state", "error"] as const) {
      const v = texto(o[k]);
      if (v !== undefined) m[k] = v;
    }
    this.ventana = null;
    this.puerto.postMessage(m);
  }

  private recibir(m: DeSesion): void {
    switch (m.t) {
      case "sesion/estado":
        this.estado = m.estado;
        this.alEstado(m.estado);
        return;
      case "sesion/autorizar":
        if (this.ventana && !this.ventana.closed) this.ventana.location.href = m.url;
        return;
      case "sesion/salida":
        if (m.csrf !== undefined) {
          this.salirPorElServidor(m.csrf);
          return;
        }
        if (this.ventana && !this.ventana.closed) {
          if (m.url !== undefined) this.ventana.location.href = m.url;
          else this.ventana.close();
        }
        return;
      case "sesion/mis-kbs":
        for (const w of this.esperandoKbs.splice(0)) w.ok(m.kbs);
        return;
      case "sesion/reto":
      case "sesion/vinculada": {
        const w = this.esperando.get(m.n);
        this.esperando.delete(m.n);
        if (m.t === "sesion/reto") {
          w?.ok({
            reto: m.reto,
            id: m.id,
            iss: m.iss,
            sub: m.sub,
            ...(typeof m.aud === "string" ? { aud: m.aud } : {}),
          });
        } else {
          w?.ok({ principal: m.principal, kind: m.kind, bound_by: m.bound_by });
        }
        return;
      }
      case "sesion/error":
        if (m.que === "mis-kbs") {
          for (const w of this.esperandoKbs.splice(0)) w.mal(new Error(m.mensaje));
        } else if (m.que === "reto" || m.que === "vincular") {
          const w = this.esperando.get(m.n);
          this.esperando.delete(m.n);
          w?.mal(
            m.sinRespuesta === true
              ? new SinRespuesta(m.mensaje)
              : m.estado === undefined
                ? new Error(m.mensaje)
                : new ErrorDelDemonio(`/${m.que}`, m.estado, m.tipo, m.campo),
          );
        } else {
          this.alError(m.que, m.mensaje);
        }
        return;
    }
  }

  /**
   * Una petición al SharedWorker, que acaba siempre: con su respuesta, con la negativa, al pasar el
   * plazo (SinRespuesta), al cancelarla `senal` (su motivo) o si el SharedWorker cae (`caido`).
   */
  private pedirAlTrabajador<T>(m: ASesion & { n: number }, senal?: AbortSignal): Promise<T> {
    return new Promise<T>((ok, mal) => {
      if (senal?.aborted === true) {
        mal(motivoDe(senal));
        return;
      }
      let reloj: ReturnType<typeof setTimeout> | undefined = undefined;
      const acabar = () => {
        clearTimeout(reloj);
        senal?.removeEventListener("abort", alCancelar);
        this.esperando.delete(m.n);
      };
      const alCancelar = () => {
        acabar();
        mal(motivoDe(senal));
      };
      reloj = setTimeout(() => {
        acabar();
        mal(new SinRespuesta(`${m.t}: el SharedWorker no contestó a tiempo`));
      }, this.plazoMs);
      senal?.addEventListener("abort", alCancelar, { once: true });
      this.esperando.set(m.n, {
        ok: (v) => {
          acabar();
          ok(v as T);
        },
        mal: (e) => {
          acabar();
          mal(e);
        },
      });
      this.puerto.postMessage(m);
    });
  }

  /**
   * El SharedWorker cayó, o no se pudo leer lo que mandó (el error del SharedWorker, messageerror o
   * close del puerto, donde el navegador lo da): lo que se le pidió y no contestó, rechazado.
   */
  caido(): void {
    for (const w of [...this.esperando.values()]) {
      w.mal(new SinRespuesta("el SharedWorker no contesta"));
    }
  }

  /** Un reto del demonio para la clave de huella `huella`, con el emisor y el sujeto de la sesión. */
  reto(huella: string, senal?: AbortSignal): Promise<RetoDeLaSesion> {
    return this.pedirAlTrabajador({ t: "sesion/reto", n: ++this.n, huella }, senal);
  }

  /** Presenta la prueba firmada (POST /identity/bind) con el token de la sesión. */
  vincular(cuerpo: CuerpoVincular, senal?: AbortSignal): Promise<Vinculacion> {
    return this.pedirAlTrabajador({ t: "sesion/vincular", n: ++this.n, cuerpo }, senal);
  }

  /** Abre la ventana para entrar (desde un clic: si no, el navegador la bloquea). */
  entrar(): void {
    this.ventana = open("about:blank", "mae-web-entrar", "popup,width=520,height=760");
    if (this.ventana === null) {
      this.alError("entrar", "el navegador no dejó abrir la ventana para entrar");
      return;
    }
    this.puerto.postMessage({ t: "sesion/entrar" } satisfies ASesion);
  }

  /** Sale: el SharedWorker olvida los tokens y revoca la renovación; la ventana cierra la del proveedor. */
  salir(): void {
    this.ventana = open("about:blank", NOMBRE_VENTANA_SALIR, "popup,width=520,height=520");
    this.puerto.postMessage({ t: "sesion/salir" } satisfies ASesion);
  }

  /** Las KB de quien entró (kb/query.my_kbs, con su token, en el SharedWorker). */
  misKbs(): Promise<KbDeLaLista[]> {
    return new Promise((ok, mal) => {
      this.esperandoKbs.push({ ok, mal });
      this.puerto.postMessage({ t: "sesion/mis-kbs" } satisfies ASesion);
    });
  }
}

/**
 * La barra de la sesión (indice.html y editor.html, solo con OIDC): el estado, Entrar y Salir; con
 * `conKbs`, también la lista de las KB de quien entró. Todo con textContent: nada se lee como marcado.
 *
 * Los botones, al final de la barra, y la barra, al final de la cabecera (estilos.css, #sesion): así
 * «Entrar» no se mueve cuando cambia un texto, ni el estado de la sesión, ni su aviso, ni el de la
 * conexión. Antes de la primera respuesta del SharedWorker el estado está vacío; si lo escribiera
 * delante del botón, lo correría justo cuando alguien va a pulsarlo, y el clic caería en la cabecera.
 */
export function montarSesion(
  donde: HTMLElement,
  cliente: ClienteSesion,
  op: { conKbs?: boolean } = {},
): void {
  const barra = document.createElement("div");
  barra.id = "sesion";
  const estado = document.createElement("span");
  estado.id = "sesion-estado";
  const entrar = document.createElement("button");
  entrar.id = "entrar";
  entrar.type = "button";
  entrar.textContent = "Entrar";
  const salir = document.createElement("button");
  salir.id = "salir";
  salir.type = "button";
  salir.textContent = "Salir";
  // Hasta que el SharedWorker diga que hay sesión: si no, «Salir» ocupa sitio detrás de «Entrar» y,
  // al ocultarse con la primera respuesta, lo corre.
  salir.hidden = true;
  const otraVez = document.createElement("button");
  otraVez.id = "mis-kbs-otra-vez";
  otraVez.type = "button";
  otraVez.textContent = "Actualizar mis KB";
  otraVez.hidden = true;
  const aviso = document.createElement("span");
  aviso.id = "sesion-aviso";
  barra.append(estado, " ", aviso, " ", ...(op.conKbs ? [otraVez, " "] : []), entrar, " ", salir);
  const lista = document.createElement("ul");
  lista.id = "mis-kbs";
  donde.append(barra);
  if (op.conKbs) donde.append(lista);

  const pintarKbs = async () => {
    try {
      const kbs = await cliente.misKbs();
      lista.dataset["estado"] = "lista";
      lista.dataset["veces"] = String(Number(lista.dataset["veces"] ?? "0") + 1);
      delete lista.dataset["error"];
      lista.replaceChildren(
        ...kbs.map((k) => {
          const li = document.createElement("li");
          li.dataset["kb"] = k.kb_id;
          li.dataset["rol"] = k.role;
          li.textContent = `${k.title ?? k.kb_id} (${k.role})`;
          return li;
        }),
      );
    } catch (e) {
      lista.dataset["estado"] = "error";
      lista.replaceChildren();
      lista.dataset["error"] = e instanceof Error ? e.message : String(e);
    }
  };

  let antes: string | undefined;
  cliente.alEstado = (e) => {
    // Las KB, al entrar (o al cambiar de persona), no con cada aviso.
    const ahora = e.estado === "dentro" ? `dentro:${e.quien?.sub ?? ""}` : e.estado;
    const nuevo = ahora !== antes;
    antes = ahora;
    barra.dataset["estado"] = e.estado;
    if (e.estado === "dentro") delete barra.dataset["proveedor"];
    estado.textContent =
      e.estado === "dentro"
        ? `dentro: ${e.quien?.nombre ?? e.quien?.usuario ?? e.quien?.sub ?? ""}`
        : e.estado;
    aviso.textContent = e.mensaje ?? "";
    entrar.hidden = e.estado === "dentro";
    salir.hidden = e.estado !== "dentro";
    otraVez.hidden = e.estado !== "dentro";
    if (op.conKbs && e.estado === "dentro" && nuevo) void pintarKbs();
    if (e.estado !== "dentro") {
      lista.replaceChildren();
      delete lista.dataset["estado"];
    }
  };
  cliente.alError = (_que, mensaje) => {
    aviso.textContent = mensaje;
  };
  cliente.alSalida = () => {
    barra.dataset["proveedor"] = "fuera";
  };
  entrar.addEventListener("click", () => {
    cliente.entrar();
  });
  salir.addEventListener("click", () => {
    cliente.salir();
  });
  otraVez.addEventListener("click", () => {
    void pintarKbs();
  });
}
