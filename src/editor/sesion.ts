// SPDX-License-Identifier: GPL-3.0-or-later
// La sesión entre las pestañas y el SharedWorker (ADR-0004, enmienda del 2026-11-15; ADR-0005,
// enmienda del 2026-11-21): lo que se dicen por el mismo puerto que el editor (mensajes «sesion/…»,
// aparte de los de mensajes.ts), el lado del SharedWorker (ControlSesion, con la sesión del servidor
// de sesion-servidor.ts) y el de la pestaña (ClienteSesion, que va a entrar, en ella misma o en una
// ventana aparte si hay cambios sin mandar, ADR-0005 enmienda del 2026-11-27, y manda el formulario
// para salir).
//
// El servidor es el cliente OIDC y guarda los tokens: en el navegador no hay ninguno. Lo del demonio
// por HTTP (kb/query.*, /identity/*) va por las rutas /_/ del servidor, con la cookie de la sesión y
// la cabecera X-Mae-Web: 1, nunca con «Authorization». A las pestañas solo llega el estado de la
// sesión, quién es, y lo que dice MAE (kb/query.my_kbs).
//
// La vinculación de la clave (la página de la clave, ADR-0017): el SharedWorker pide el reto
// (POST /_/identity/challenge) y presenta la prueba (POST /_/identity/bind); la pestaña firma el reto
// con la clave, que nunca llega aquí. Con el reto, el SharedWorker dice el emisor, el sujeto y la
// audiencia de SU sesión (/_/yo), nunca los que trae el reto: son los que la pestaña firma como suyos.
import { rpcRequest } from "./rpc.ts";
import type { Language } from "./idioma.ts";
import type { Estado } from "./oidc.ts";
import { CONTROLS_TEXT, sessionMessageIn } from "./textos-controles.ts";
import { pageHasUnsentText } from "./texto-sin-mandar.ts";
import type { PedirHttp } from "./transporte-c.ts";
import { esHuella, esIdentificadorMae } from "../comun/ids.ts";

/** Una KB de kb/query.my_kbs (MAE 0.14.152). */
export interface KbDeLaLista {
  kb_id: string;
  title: string | null;
  role: string;
  encryption: string;
  /** Si la lee por un grupo del directorio (MAE): solo «directory»; otro valor no se toma. */
  via?: "directory";
}

export type ASesion =
  | { t: "sesion/hola" }
  /** `volver`: la ruta de la pestaña, a la que se vuelve al entrar (el servidor la comprueba). */
  | { t: "sesion/entrar"; volver?: string }
  | { t: "sesion/salir" }
  /** `fondo`: la pide la aplicación sola (no cuenta como actividad de la sesión). */
  | { t: "sesion/mis-kbs"; fondo?: boolean }
  /** La persona usa la página (vigilarActividad): la sesión del servidor cuenta actividad. */
  | { t: "sesion/actividad" }
  | { t: "sesion/reto"; n: number; huella: string }
  | { t: "sesion/vincular"; n: number; cuerpo: CuerpoVincular }
  /** La vinculación de la cuenta (GET /identity/binding): su huella, para sustituirla. */
  | { t: "sesion/mi-vinculacion"; n: number }
  /** Quitar la clave propia de huella `huella` (POST /identity/unbind): MAE la revoca. */
  | { t: "sesion/desvincular"; n: number; huella: string };

export type DeSesion =
  | { t: "sesion/estado"; estado: Estado }
  /**
   * La URL de entrar. `pendiente`: hay cambios sin mandar en el SharedWorker, que se perderían si esta
   * pestaña es la última y se va: entonces se entra en una ventana aparte.
   */
  | { t: "sesion/autorizar"; url: string; pendiente: boolean }
  /** `csrf`: salir por el servidor (POST /_/salir) con ese token; sin él, no hay sesión de la que salir. */
  | { t: "sesion/salida"; csrf?: string }
  | { t: "sesion/mis-kbs"; kbs: KbDeLaLista[] }
  | ({ t: "sesion/reto"; n: number } & RetoDeLaSesion)
  | ({ t: "sesion/vinculada"; n: number } & Vinculacion)
  | { t: "sesion/mi-vinculacion"; n: number; huella: string }
  | { t: "sesion/desvinculada"; n: number; huella: string }
  | {
      t: "sesion/error";
      que: "entrar" | "salir" | "mis-kbs";
      mensaje: string;
    }
  | {
      t: "sesion/error";
      que: QueIdentidad;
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

/**
 * kb/query.* y la vinculación (POST /identity/challenge e /identity/bind del escucha), por el
 * servidor, con la cookie de la sesión (src/servicio/bff/pasarela.ts).
 */
export const RUTA_CONSULTA_SERVIDOR = "/_/kb/query";
export const RUTA_RETO_SERVIDOR = "/_/identity/challenge";
export const RUTA_VINCULAR_SERVIDOR = "/_/identity/bind";
/** Sustituir mi clave (ADR-0017, enmienda del 2026-12-14): quitar la propia, y leer cuál es. */
export const RUTA_DESVINCULAR_SERVIDOR = "/_/identity/unbind";
export const RUTA_MI_VINCULACION_SERVIDOR = "/_/identity/binding";

/** Lo que se pide al demonio sobre la identidad, por el SharedWorker. */
export type QueIdentidad = "reto" | "vincular" | "mi-vinculacion" | "desvincular";
/** Salir por el servidor: un formulario con el token anti-CSRF (src/servicio/sesion/rutas.ts). */
export const RUTA_SALIR_SERVIDOR = "/_/salir";

/**
 * Lo que ControlSesion necesita de la sesión del SharedWorker (la del servidor, sesion-servidor.ts):
 * sin token; sus peticiones van por /_/ con la cookie.
 */
export interface SesionDelTrabajador {
  readonly estado: Estado;
  /** El emisor de la sesión: el iss que la pestaña firma con el reto. */
  readonly emisor: string;
  /** La audiencia del demonio, si la sesión la sabe (/_/yo): la que se firma con el reto. */
  readonly audiencia?: string | undefined;
  alCambiar(f: (e: Estado) => void): void;
  /** La URL de entrar, que vuelve a `volver` (la ruta de la pestaña). */
  iniciar(volver?: string): Promise<string>;
  /** Sale (la del servidor, nada aquí: sale la pestaña, con el formulario y `csrf`). */
  salir(): Promise<void>;
  /** Vuelve a mirar la sesión (cada vez que una pestaña saluda). */
  refrescar?(fondo?: boolean): Promise<void>;
  /** El token anti-CSRF de la sesión, para salir. */
  readonly csrf?: string | undefined;
}

/**
 * Cómo va toda petición al demonio: por el servidor, con la cookie y la cabecera propia (X-Mae-Web:
 * 1). Nunca «Authorization»: en el navegador no hay token.
 */
const POR_EL_SERVIDOR = {
  headers: { "X-Mae-Web": "1", "Content-Type": "application/json" },
  credentials: "same-origin",
} as const;

/** Una consulta que no contestó 200: su estado, para saber si es que no hay sesión (401). */
export class QueryRefused extends Error {
  override readonly name = "QueryRefused";
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/**
 * Una llamada kb/query.* al escucha HTTPS del demonio, por el servidor (RUTA_CONSULTA_SERVIDOR), con
 * la sesión de quien pregunta. El error no lleva el cuerpo: el estado, y el código y el tipo de MAE si
 * los hay.
 */
export async function consultarKb(
  url: string,
  metodo: string,
  params: Record<string, unknown>,
  pedir: PedirConsulta = (u, i) => fetch(u, i),
  fondo = false,
): Promise<unknown> {
  const r = await pedir(url, {
    method: "POST",
    headers: { ...POR_EL_SERVIDOR.headers, ...(fondo ? { "X-Mae-Web-Fondo": "1" } : {}) },
    body: JSON.stringify(rpcRequest(metodo, params)),
    cache: "no-store",
    credentials: POR_EL_SERVIDOR.credentials,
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
    const codigo = typeof e === "string" && esIdentificadorMae(e) ? ` ${e}` : "";
    throw new QueryRefused(`${metodo}: ${String(r.status)}${codigo}`, r.status);
  }
  const error = o["error"] as { code?: unknown; data?: { kind?: unknown } } | undefined;
  if (error !== undefined) {
    // data.kind, con la misma guarda que el código del escucha: solo un identificador, nunca texto
    // libre de la respuesta (llega a la pestaña como mensaje).
    const k = error.data?.kind;
    const tipo = typeof k === "string" && esIdentificadorMae(k) ? ` ${k}` : "";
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
 * Lo más que la pestaña espera al SharedWorker por un reto o una vinculación: PLAZO_IDENTIDAD_MS y
 * lo que tarde el servidor. Pasado, la petición se rechaza aunque el SharedWorker no conteste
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
 * POST de un cuerpo JSON a /identity/* por el servidor (RUTA_RETO_SERVIDOR, RUTA_VINCULAR_SERVIDOR),
 * con la sesión. Con plazo (`plazoMs`, PLAZO_IDENTIDAD_MS si no): pasado, la petición se aborta y se
 * rechaza con SinRespuesta, conteste o no `pedir` a la señal. `senal` la cancela antes (la página de
 * la clave, al olvidar).
 */
export async function pedirIdentidad(
  url: string,
  cuerpo: Record<string, unknown>,
  pedir: PedirConsulta = (u, i) => fetch(u, i),
  op: { plazoMs?: number | undefined; senal?: AbortSignal | undefined } = {},
): Promise<Record<string, unknown>> {
  const que = new URL(url).pathname.replace(/^\/_\//, "/");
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
    const r = await pedir(url, {
      method: "POST",
      headers: { ...POR_EL_SERVIDOR.headers },
      body: JSON.stringify(cuerpo),
      cache: "no-store",
      credentials: POR_EL_SERVIDOR.credentials,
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
    const tipo = typeof k === "string" && esIdentificadorMae(k) ? k : undefined;
    const f = o["field"];
    const campo = typeof f === "string" && esIdentificadorMae(f) ? f : undefined;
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

/** GET /identity/binding: la huella de la clave vinculada a la cuenta (lo demás no se usa). */
export function leerMiVinculacion(o: Record<string, unknown>): string {
  const f = o["fingerprint"];
  if (typeof f !== "string" || !esHuella(f)) {
    throw new ErrorDelDemonio("/identity/binding", 200, "unexpected_answer");
  }
  return f;
}

/**
 * POST /identity/unbind: que se quitó y revocó la clave que se pidió (`huella`), no otra. Sin
 * «revoked: true», la de antes seguiría valiendo por mTLS: no se da por quitada.
 */
export function leerDesvinculacion(o: Record<string, unknown>, huella: string): string {
  if (o["unbound"] !== huella || o["revoked"] !== true) {
    throw new ErrorDelDemonio("/identity/unbind", 200, "unexpected_answer");
  }
  return huella;
}

/** Lo que dice /identity/bind al vincular: principal, kind y bound_by, solo identificadores. */
export function leerVinculacion(o: Record<string, unknown>): Vinculacion {
  const { principal, kind, bound_by } = o;
  if (
    typeof principal !== "string" ||
    !esHuella(principal) ||
    typeof kind !== "string" ||
    !esIdentificadorMae(kind) ||
    typeof bound_by !== "string" ||
    !esIdentificadorMae(bound_by)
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
    credentials: "same-origin";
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
    return {
      kb_id: o["kb_id"],
      title: o["title"],
      role: o["role"],
      encryption: o["encryption"],
      ...(o["via"] === "directory" ? { via: "directory" as const } : {}),
    };
  });
}

/** El lado del SharedWorker: atiende los mensajes «sesion/…» de cada pestaña. */
export class ControlSesion {
  private readonly sesion: SesionDelTrabajador;
  private readonly origen: string;
  private readonly pedir: PedirConsulta | undefined;
  private readonly puertos = new Set<PuertoSesion>();
  /**
   * Si hay cambios sin mandar (Despachador.hayPendiente, trabajador-compartido.ts). Sin decirlo, que
   * sí: se entra en una ventana aparte, que no pierde nada.
   */
  hayPendiente: () => boolean = () => true;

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

  /** La URL de una petición al demonio: siempre por el servidor. */
  private url(que: "consulta" | QueIdentidad): string {
    const ruta = {
      consulta: RUTA_CONSULTA_SERVIDOR,
      reto: RUTA_RETO_SERVIDOR,
      vincular: RUTA_VINCULAR_SERVIDOR,
      "mi-vinculacion": RUTA_MI_VINCULACION_SERVIDOR,
      desvincular: RUTA_DESVINCULAR_SERVIDOR,
    };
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
    if (
      m.t === "sesion/reto" ||
      m.t === "sesion/vincular" ||
      m.t === "sesion/mi-vinculacion" ||
      m.t === "sesion/desvincular"
    ) {
      await this.atenderVinculacion(p, m);
      return;
    }
    if (m.t === "sesion/actividad") {
      // /_/yo, que cuenta como actividad; sin sesión no hay nada que alargar. Tras un fallo al leerlo
      // («error»: la red, un 502) se vuelve a leer: quien sigue escribiendo no pierde la sesión por eso.
      const { estado } = this.sesion.estado;
      if (estado === "dentro" || estado === "error") await this.sesion.refrescar?.();
      return;
    }
    const que = m.t.slice("sesion/".length) as "hola" | "entrar" | "salir" | "mis-kbs";
    try {
      switch (m.t) {
        case "sesion/hola":
          this.puertos.add(p);
          // Con el servidor, la sesión pudo empezar o acabar en otra ventana: se mira otra vez.
          await this.sesion.refrescar?.();
          this.enviar(p, { t: "sesion/estado", estado: this.sesion.estado });
          return;
        case "sesion/entrar": {
          const volver = typeof m.volver === "string" ? m.volver : undefined;
          const url = await this.sesion.iniciar(volver);
          this.enviar(p, { t: "sesion/autorizar", url, pendiente: this.hayPendiente() });
          return;
        }
        case "sesion/salir": {
          // Sale la pestaña (un formulario a /_/salir con el token anti-CSRF).
          const csrf = this.sesion.csrf;
          await this.sesion.salir();
          this.enviar(p, { t: "sesion/salida", ...(csrf === undefined ? {} : { csrf }) });
          return;
        }
        case "sesion/mis-kbs": {
          const r = await consultarKb(
            this.url("consulta"),
            "kb/query.my_kbs",
            {},
            this.pedir,
            m.fondo === true,
          );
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
      // Sin sesión: se mira /_/yo, y si terminó lo saben todas las pestañas, también la de quien solo
      // lee y no la ha dejado (la lista se pide sola cada REFRESCO_KBS_MS). Solo con un 401: un fallo
      // pasajero no saca a nadie.
      if (e instanceof QueryRefused && e.status === 401)
        await this.sesion.refrescar?.(m.t === "sesion/mis-kbs" && m.fondo === true);
    }
  }

  /** El reto y la prueba de la vinculación, por el servidor, con la sesión (ADR-0017). */
  private async atenderVinculacion(
    p: PuertoSesion,
    m: Extract<
      ASesion,
      { t: "sesion/reto" | "sesion/vincular" | "sesion/mi-vinculacion" | "sesion/desvincular" }
    >,
  ): Promise<void> {
    const n = typeof m.n === "number" && Number.isSafeInteger(m.n) ? m.n : -1;
    const que: QueIdentidad =
      m.t === "sesion/reto"
        ? "reto"
        : m.t === "sesion/vincular"
          ? "vincular"
          : m.t === "sesion/mi-vinculacion"
            ? "mi-vinculacion"
            : "desvincular";
    try {
      if (m.t === "sesion/mi-vinculacion") {
        const r = await pedirIdentidad(this.url("mi-vinculacion"), {}, this.pedir);
        this.enviar(p, { t: "sesion/mi-vinculacion", n, huella: leerMiVinculacion(r) });
        return;
      }
      if (m.t === "sesion/desvincular") {
        if (typeof m.huella !== "string" || !esHuella(m.huella)) {
          throw new Error("no es la huella de una clave de miembro");
        }
        const r = await pedirIdentidad(
          this.url("desvincular"),
          { fingerprint: m.huella },
          this.pedir,
        );
        this.enviar(p, { t: "sesion/desvinculada", n, huella: leerDesvinculacion(r, m.huella) });
        return;
      }
      if (m.t === "sesion/reto") {
        if (typeof m.huella !== "string" || !esHuella(m.huella)) {
          throw new Error("no es la huella de una clave de miembro");
        }
        // El emisor, el sujeto y la audiencia de ESTA sesión (/_/yo), la misma con que se pide el
        // reto: nunca los que diga el reto.
        // Los tres, a la vez y antes de esperar al demonio: si la sesión cambia mientras, el reto
        // sale con los de la sesión que lo pidió, nunca mezclados.
        const quien = this.sesion.estado.quien;
        if (this.sesion.estado.estado !== "dentro" || quien === undefined) {
          throw new Error("no hay sesión");
        }
        const iss = this.sesion.emisor;
        const aud = this.sesion.audiencia;
        const r = leerReto(
          await pedirIdentidad(this.url("reto"), { fingerprint: m.huella }, this.pedir),
        );
        this.enviar(p, {
          t: "sesion/reto",
          n,
          reto: r.reto,
          id: r.id,
          iss,
          sub: quien.sub,
          ...(aud === undefined ? {} : { aud }),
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
      const r = await pedirIdentidad(
        this.url("vincular"),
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

const NOMBRE_VENTANA_SALIR = "mae-web-salir";
const NOMBRE_VENTANA_ENTRAR = "mae-web-entrar";

/** El lado de la pestaña. */
export class ClienteSesion {
  private readonly puerto: PuertoSesion;
  private ventana: Window | null = null;
  /** La ventana de entrar, si se abrió (con cambios sin mandar): se cierra al entrar. */
  private ventanaEntrar: Window | null = null;
  estado: Estado | undefined;
  /**
   * El idioma de lo que dice (sus errores al entrar): el de la barra que lo muestra (montarSesion). El
   * inglés, si no: la página de la clave no lee el idioma elegido (no toca ningún almacén, ADR-0017).
   */
  language: Language = "en";
  alEstado: (e: Estado) => void = () => undefined;
  alError: (que: string, mensaje: string) => void = () => undefined;
  /**
   * Si un formulario de esta pestaña tiene texto sin mandar (texto-sin-mandar.ts): el SharedWorker solo
   * sabe de los cambios del cuerpo de la página. Las pruebas lo cambian.
   */
  unsentText: () => boolean = pageHasUnsentText;
  private esperandoKbs: { ok: (k: KbDeLaLista[]) => void; mal: (e: Error) => void }[] = [];
  private n = 0;
  private readonly esperando = new Map<
    number,
    { ok: (v: RetoDeLaSesion | Vinculacion | string) => void; mal: (e: Error) => void }
  >();
  private readonly plazoMs: number;

  /** `plazoMs`: lo que se espera al SharedWorker por un reto o una vinculación (PLAZO_TRABAJADOR_MS). */
  constructor(puerto: PuertoSesion, op: { plazoMs?: number } = {}) {
    this.puerto = puerto;
    this.plazoMs = op.plazoMs ?? PLAZO_TRABAJADOR_MS;
    puerto.addEventListener("message", (e) => {
      this.recibir(e.data as DeSesion);
    });
    puerto.postMessage({ t: "sesion/hola" } satisfies ASesion);
    // Al volver a esta pestaña (de la ventana de entrar o salir, o de otra), se saluda otra vez: el
    // SharedWorker mira si la sesión del servidor cambió.
    const otraVez = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      puerto.postMessage({ t: "sesion/hola" } satisfies ASesion);
    };
    addEventListener("focus", otraVez);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", otraVez);
      // Escribir y leer van por el WebSocket, que el servidor no mira: sin esto, quien usa la página
      // sin pedir nada por HTTP perdería la sesión a los 15 minutos.
      vigilarActividad(document, () => {
        puerto.postMessage({ t: "sesion/actividad" } satisfies ASesion);
      });
    }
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

  private recibir(m: DeSesion): void {
    switch (m.t) {
      case "sesion/estado":
        this.estado = m.estado;
        // Ya dentro: la ventana de entrar (con cambios sin mandar) sobra.
        if (m.estado.estado === "dentro" && this.ventanaEntrar && !this.ventanaEntrar.closed) {
          this.ventanaEntrar.close();
          this.ventanaEntrar = null;
        }
        this.alEstado(m.estado);
        return;
      case "sesion/autorizar":
        this.irAEntrar(m.url, m.pendiente);
        return;
      case "sesion/salida":
        if (m.csrf !== undefined) {
          this.salirPorElServidor(m.csrf);
          return;
        }
        // Sin sesión de la que salir: la ventana de salir sobra.
        if (this.ventana && !this.ventana.closed) this.ventana.close();
        this.ventana = null;
        return;
      case "sesion/mis-kbs":
        for (const w of this.esperandoKbs.splice(0)) w.ok(m.kbs);
        return;
      case "sesion/mi-vinculacion":
      case "sesion/desvinculada": {
        const w = this.esperando.get(m.n);
        this.esperando.delete(m.n);
        w?.ok(m.huella);
        return;
      }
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
        } else if (
          m.que === "reto" ||
          m.que === "vincular" ||
          m.que === "mi-vinculacion" ||
          m.que === "desvincular"
        ) {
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

  /** Presenta la prueba firmada (POST /identity/bind) por el servidor, con la sesión. */
  vincular(cuerpo: CuerpoVincular, senal?: AbortSignal): Promise<Vinculacion> {
    return this.pedirAlTrabajador({ t: "sesion/vincular", n: ++this.n, cuerpo }, senal);
  }

  /** La huella de la clave vinculada a la cuenta (GET /identity/binding), por el servidor. */
  miVinculacion(senal?: AbortSignal): Promise<string> {
    return this.pedirAlTrabajador({ t: "sesion/mi-vinculacion", n: ++this.n }, senal);
  }

  /** Quita la clave propia de huella `huella` (POST /identity/unbind); MAE la revoca. */
  desvincular(huella: string, senal?: AbortSignal): Promise<string> {
    return this.pedirAlTrabajador({ t: "sesion/desvincular", n: ++this.n, huella }, senal);
  }

  /**
   * Entra (ADR-0005, enmienda del 2026-11-27): pide al SharedWorker la URL de entrar, que vuelve a la
   * ruta de esta pestaña. Sin cambios sin mandar, se va a entrar en esta misma pestaña, como en
   * cualquier sitio. Con ellos, en una ventana aparte: si esta pestaña se fuera y era la última, el
   * SharedWorker se cerraría y se perderían. Esa ventana vuelve a la misma página, que saluda al
   * SharedWorker; él dice a todas que hay sesión, y esta la cierra (recibir, «sesion/estado»).
   * Igual con texto sin mandar en un formulario de esta pestaña (el título de una página nueva, un
   * comentario de revisión): se perdería al irse la pestaña (unsentText).
   * La ventana se abre al llegar la respuesta, unos milisegundos después del clic: dentro de la
   * activación del clic, que dura segundos (HTML, «transient activation»).
   */
  entrar(): void {
    this.puerto.postMessage({ t: "sesion/entrar", volver: location.pathname } satisfies ASesion);
  }

  /** Mira otra vez si hay sesión (el SharedWorker, /_/yo): el estado llega por alEstado. */
  checkAgain(): void {
    this.puerto.postMessage({ t: "sesion/hola" } satisfies ASesion);
  }

  /** A la URL de entrar del SharedWorker, solo si es de este mismo origen. */
  private irAEntrar(url: string, pendiente: boolean): void {
    let u: URL | undefined;
    try {
      u = new URL(url);
    } catch {
      u = undefined;
    }
    if (u?.origin !== location.origin) {
      this.alError("entrar", CONTROLS_TEXT[this.language].session.signInElsewhere);
      return;
    }
    if (!pendiente && !this.unsentText()) {
      location.assign(u.href);
      return;
    }
    // En blanco primero, para cortar su opener antes de que vaya al proveedor (una página de otro
    // sitio no podrá mover esta pestaña) y quedarse con la ventana para cerrarla (con «noopener», open
    // no la devuelve).
    const v = open("about:blank", NOMBRE_VENTANA_ENTRAR, "popup,width=520,height=760");
    if (v === null) {
      this.alError("entrar", CONTROLS_TEXT[this.language].session.popupBlocked);
      return;
    }
    v.opener = null;
    v.location.href = u.href;
    this.ventanaEntrar = v;
  }

  /** Sale: el formulario de /_/salir (salirPorElServidor), en la ventana de salir. */
  salir(): void {
    this.ventana = open("about:blank", NOMBRE_VENTANA_SALIR, "popup,width=520,height=520");
    this.puerto.postMessage({ t: "sesion/salir" } satisfies ASesion);
  }

  /** Las KB de quien entró (kb/query.my_kbs, por el servidor, desde el SharedWorker). */
  misKbs(fondo = false): Promise<KbDeLaLista[]> {
    return new Promise((ok, mal) => {
      this.esperandoKbs.push({ ok, mal });
      this.puerto.postMessage({
        t: "sesion/mis-kbs",
        ...(fondo ? { fondo } : {}),
      } satisfies ASesion);
    });
  }
}

/** Cada cuánto se vuelven a pedir las KB mientras se ve la página (la pertenencia cambia sola). */
export const REFRESCO_KBS_MS = 5 * 60_000;
/** Lo menos entre dos peticiones al volver a la pestaña. */
export const REFRESCO_KBS_FOCO_MS = 60_000;
/** Cada cuánto, a lo más, una pestaña dice que la persona la usa. */
export const AVISO_ACTIVIDAD_MS = 60_000;

/** Lo que hace el temporizador: con la pestaña oculta, nada (al volver a ella se lee otra vez). */
export function refrescoPeriodico(
  doc: { readonly visibilityState: string },
  refrescar: (fondo: boolean) => void,
): () => void {
  return () => {
    if (doc.visibilityState !== "hidden") refrescar(true);
  };
}

/** Donde vigilarActividad escucha: el documento de la pestaña (o, de él, el de un marco). */
export type DocVigilado = Pick<EventTarget, "addEventListener"> & {
  querySelectorAll?: (selector: "iframe") => Iterable<unknown>;
};

/**
 * Llama a `avisar` cuando la persona usa la página (teclado, puntero, rueda; lo que hace un script no
 * cuenta), a lo más una vez cada AVISO_ACTIVIDAD_MS. También en sus marcos (la vista previa): sus
 * eventos no llegan al documento de la pestaña, y se escuchan en el documento de cada uno, en los que
 * ya hay y en los que carguen después (también al recargar).
 */
export function vigilarActividad(
  doc: DocVigilado,
  avisar: () => void,
  ahora: () => number = () => Date.now(),
): void {
  let ultimo = -Infinity;
  const usa = (e: Event) => {
    if (!e.isTrusted || ahora() - ultimo < AVISO_ACTIVIDAD_MS) return;
    ultimo = ahora();
    avisar();
  };
  const escuchar = (d: DocVigilado) => {
    for (const t of ["keydown", "pointerdown", "wheel", "touchstart"])
      d.addEventListener(t, usa, { capture: true, passive: true });
  };
  // El mismo oyente dos veces en un documento no se añade; el de un documento que se fue, se va con él.
  const delMarco = (marco: unknown) => {
    const d = (marco as { contentDocument?: DocVigilado | null } | null)?.contentDocument;
    if (d) escuchar(d);
  };
  escuchar(doc);
  // `load` no sube, pero en captura el documento ve el de cada marco.
  doc.addEventListener(
    "load",
    (e) => {
      delMarco(e.target);
    },
    true,
  );
  for (const marco of doc.querySelectorAll?.("iframe") ?? []) delMarco(marco);
}

export interface OpcionesBarraSesion {
  /** Con el selector de las KB de quien entró (la carcasa). */
  conKbs?: boolean;
  /** La KB de esta página: la que el selector muestra cerrado. */
  kbActual?: string;
  /** La dirección del índice de una KB en el editor (para el selector). */
  enlaceKb?: (kb: string) => string;
  /** Las KB, cada vez que llegan (la carcasa pone con ellas el título de la KB). */
  alKbs?: (kbs: readonly KbDeLaLista[]) => void;
  /** Enlaces de la KB que van también en el menú (en pantalla estrecha, la cabecera no los tiene). */
  enlacesMenu?: readonly { id: string; texto: string; href: string }[];
  /** El selector del idioma (selector-idioma.ts), al final del menú. */
  languageControl?: HTMLElement;
  /** El idioma de sus textos (textos-controles.ts): el inglés, si no se dice. */
  language?: Language;
  /** Quien estaba dentro ya no lo está (true), o vuelve a estarlo (false). Un corte no es ninguno. */
  onEnded?: (ended: boolean) => void;
  /** Entró otra persona que la que estaba en esta página: lo que se ve es de la de antes. */
  onOtherPerson?: () => void;
}

/**
 * La barra de la sesión (la carcasa y la página de la clave): quién ha entrado (o por qué no), Entrar
 * y Salir; con `conKbs`, el selector de las KB de quien entró, que se pide solo: al entrar, cuando la
 * conexión vuelve (refrescarKbs, desde la carcasa), al volver a la pestaña (a lo más una vez por
 * minuto) y cada 5 minutos. Todo con textContent: nada se lee como marcado.
 *
 * Los botones, al final de la barra, y la barra, al final de la cabecera (estilos.css, #sesion): así
 * «Entrar» no se mueve cuando cambia un texto, ni el estado de la sesión, ni su aviso, ni el de la
 * conexión. Antes de la primera respuesta del SharedWorker el estado está vacío; si lo escribiera
 * delante del botón, lo correría justo cuando alguien va a pulsarlo, y el clic caería en la cabecera.
 * El selector abre su lista encima de la página (un desplegable): la cabecera no crece.
 */
export function montarSesion(
  donde: HTMLElement,
  cliente: ClienteSesion,
  op: OpcionesBarraSesion = {},
): { refrescarKbs: () => void } {
  const language = op.language ?? "en";
  const t = CONTROLS_TEXT[language].session;
  const textoRol = (k: { role: string; via?: string }) =>
    `${t.roles[k.role] ?? k.role}${k.via === "directory" ? ` · ${t.viaDirectory}` : ""}`;
  cliente.language = language;
  const barra = document.createElement("div");
  barra.id = "sesion";
  const estado = document.createElement("span");
  estado.id = "sesion-estado";
  const entrar = document.createElement("button");
  entrar.id = "entrar";
  entrar.type = "button";
  entrar.textContent = t.signIn;
  const salir = document.createElement("button");
  salir.id = "salir";
  salir.type = "button";
  salir.textContent = t.signOut;
  // Hasta que el SharedWorker diga que hay sesión: si no, «Salir» ocupa sitio detrás de «Entrar» y,
  // al ocultarse con la primera respuesta, lo corre.
  salir.hidden = true;
  const aviso = document.createElement("span");
  aviso.id = "sesion-aviso";

  // El selector: cerrado, la KB de esta página; abierto, las de quien entró, y «Actualizar».
  const selector = document.createElement("details");
  selector.id = "selector-kb";
  selector.hidden = true;
  const resumen = document.createElement("summary");
  resumen.id = "kb-actual";
  resumen.textContent = t.myKbs;
  const lista = document.createElement("ul");
  lista.id = "mis-kbs";
  const otraVez = document.createElement("button");
  otraVez.id = "mis-kbs-otra-vez";
  otraVez.type = "button";
  otraVez.textContent = t.refreshList;
  const menu = document.createElement("div");
  menu.id = "menu-kb";
  const deLaKb = document.createElement("nav");
  deLaKb.className = "enlaces-menu-kb";
  deLaKb.setAttribute("aria-label", t.thisKb);
  for (const e of op.enlacesMenu ?? []) {
    const a = document.createElement("a");
    a.id = e.id;
    a.textContent = e.texto;
    a.href = e.href;
    deLaKb.append(a);
  }
  menu.append(...(deLaKb.childElementCount > 0 ? [deLaKb] : []), lista, otraVez);
  if (op.languageControl) menu.append(op.languageControl);
  selector.append(resumen, menu);

  barra.append(...(op.conKbs ? [selector, " "] : []), estado, " ", aviso, " ", entrar, " ", salir);
  donde.append(barra);

  let dentro = false;
  let ultima = 0;
  let pidiendo: Promise<void> | undefined;
  const pintarKbs = (fondo: boolean): Promise<void> => {
    if (!op.conKbs || !dentro) return Promise.resolve();
    pidiendo ??= (async () => {
      ultima = Date.now();
      try {
        const kbs = await cliente.misKbs(fondo);
        lista.dataset["estado"] = "lista";
        lista.dataset["veces"] = String(Number(lista.dataset["veces"] ?? "0") + 1);
        delete lista.dataset["error"];
        lista.replaceChildren(
          ...kbs.map((k) => {
            const li = document.createElement("li");
            li.dataset["kb"] = k.kb_id;
            li.dataset["rol"] = k.role;
            const a = document.createElement("a");
            a.textContent = k.title ?? k.kb_id;
            a.title = k.kb_id;
            if (op.enlaceKb) a.href = op.enlaceKb(k.kb_id);
            if (k.kb_id === op.kbActual) a.setAttribute("aria-current", "page");
            const rol = document.createElement("span");
            rol.className = "rol-kb";
            rol.textContent = textoRol(k);
            li.append(a, " ", rol);
            return li;
          }),
        );
        const actual = kbs.find((k) => k.kb_id === op.kbActual);
        resumen.textContent =
          actual !== undefined ? `${actual.title ?? actual.kb_id} · ${textoRol(actual)}` : t.myKbs;
        resumen.title = op.kbActual ?? "";
        op.alKbs?.(kbs);
      } catch (e) {
        lista.dataset["estado"] = "error";
        lista.replaceChildren();
        lista.dataset["error"] = e instanceof Error ? e.message : String(e);
      } finally {
        pidiendo = undefined;
      }
    })();
    return pidiendo;
  };
  /** `fondo`: nadie lo pidió (el temporizador, la conexión que vuelve, un cambio de estado). */
  const refrescarKbs = (fondo = true) => {
    void pintarKbs(fondo);
  };
  if (op.conKbs) {
    setInterval(refrescoPeriodico(document, refrescarKbs), REFRESCO_KBS_MS);
    const alVolver = () => {
      if (document.visibilityState === "hidden") return;
      if (Date.now() - ultima >= REFRESCO_KBS_FOCO_MS) refrescarKbs(false);
    };
    addEventListener("focus", alVolver);
    document.addEventListener("visibilitychange", alVolver);
  }

  let antes: string | undefined;
  /** Alguien estuvo dentro en esta página: sin eso, «fuera» no es una sesión que terminó. */
  let seen = false;
  /** Quién fue la última persona que estuvo dentro en esta página (su sujeto). */
  let person: string | undefined;
  cliente.alEstado = (e) => {
    // Las KB, al entrar (o al cambiar de persona), no con cada aviso.
    const ahora = e.estado === "dentro" ? `dentro:${e.quien?.sub ?? ""}` : e.estado;
    const nuevo = ahora !== antes;
    antes = ahora;
    dentro = e.estado === "dentro";
    if (dentro) {
      seen = true;
      op.onEnded?.(false);
      const now = e.quien?.sub;
      if (person !== undefined && now !== undefined && now !== person) op.onOtherPerson?.();
      person = now ?? person;
    } else if (seen && (e.estado === "fuera" || e.estado === "terminada")) op.onEnded?.(true);
    barra.dataset["estado"] = e.estado;
    estado.textContent = dentro
      ? (e.quien?.nombre ?? e.quien?.usuario ?? e.quien?.sub ?? "")
      : t.states[e.estado as Exclude<Estado["estado"], "dentro">];
    aviso.textContent = e.mensaje === undefined ? "" : sessionMessageIn(e.mensaje, language);
    entrar.hidden = dentro;
    salir.hidden = !dentro;
    selector.hidden = !dentro;
    if (dentro && nuevo) refrescarKbs();
    if (!dentro) {
      lista.replaceChildren();
      delete lista.dataset["estado"];
      selector.open = false;
    }
  };
  cliente.alError = (_que, mensaje) => {
    aviso.textContent = mensaje;
  };
  entrar.addEventListener("click", () => {
    cliente.entrar();
  });
  salir.addEventListener("click", () => {
    cliente.salir();
  });
  otraVez.addEventListener("click", () => {
    refrescarKbs(false);
  });
  // Desde fuera (app.ts, la conexión que vuelve): de fondo.
  return {
    refrescarKbs: () => {
      refrescarKbs();
    },
  };
}
