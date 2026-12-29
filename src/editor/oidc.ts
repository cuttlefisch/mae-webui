// SPDX-License-Identifier: GPL-3.0-or-later
// La fuente de tokens de verdad (ADR-0004, enmienda del 2026-11-15; ADR-0005, enmienda del
// 2026-11-21): una sesión OIDC con el proveedor de identidad (authentik), con el código de autorización
// y PKCE (S256). Vive en el servidor, una por sesión (src/servicio/sesion/sesiones.ts, cliente
// confidencial), y es una FuenteDeToken (transporte-c.ts). El editor no tiene OIDC propio en el
// navegador (src/editor/identidad.ts).
//
// - Entrar: `iniciar` da la URL de autorización (con state, nonce y el reto PKCE, nuevos cada vez);
//   la vuelta (la del servidor, /_/vuelta) trae el código y el state; `completar` comprueba el state
//   (de un solo uso), cambia el código por los tokens con el verificador, y comprueba el token de
//   identidad: emisor, audiencias, nonce, plazos y el segundo factor (amr con "mfa"). Sin segundo
//   factor no hay sesión: se pide volver a entrar.
// - Los tokens: solo en la memoria de este objeto. Nunca en localStorage, sessionStorage, IndexedDB,
//   cookies, una URL ni un registro; nunca a las pestañas (ellas solo ven el estado y quién es).
// - token(): cada token de acceso se da una sola vez. El primero, el de la entrada; después, cada
//   llamada renueva (refresh_token) y da uno recién emitido. Así cada conexión y cada session/renew
//   llevan uno nuevo (un /ws con un token del proveedor dura como mucho 15 min: ADR-099 enmienda 2 de
//   MAE), y los grupos del token están al día (authentik los vuelve a mirar al renovar). Las
//   renovaciones van de una en una: con la rotación, dos a la vez con el mismo token de renovación
//   harían que authentik rechazara la segunda.
// - Salir: se revoca el token de renovación en el proveedor y se olvida todo.
//
// El token de identidad no se verifica con la firma: llega directamente del punto de token del
// emisor, por la conexión que abre este cliente (OIDC Core 3.1.3.7, 6). Lo que da acceso a MAE lo
// verifica el demonio con el JWKS. La comprobación del segundo factor aquí es para quien edita (que
// sepa por qué no entra), no una frontera: la frontera es el flujo de entrada del proveedor, y el
// demonio cuando mire amr.
import type { FuenteDeToken } from "./transporte-c.ts";
import { esIdentificadorMae } from "../comun/ids.ts";

export interface ConfiguracionOidc {
  /** El emisor, exacto (el «iss» de los tokens y el «issuer» del descubrimiento). */
  emisor: string;
  /** El client_id (cliente público). */
  cliente: string;
  /** La audiencia del demonio: la única otra que se admite en «aud» del token de identidad. */
  audienciaDemonio: string;
  /** La URI de vuelta, absoluta (la del servidor: <origen>/_/vuelta). */
  vuelta: string;
  /**
   * Solo en el servidor (cliente confidencial, ADR-0005, enmienda del 2026-11-21): el secreto del
   * cliente. Va en la cabecera Authorization (client_secret_basic, RFC 6749 2.3.1), nunca en el cuerpo
   * ni en una URL; y entonces client_id tampoco va en el cuerpo (un solo método de autenticación).
   */
  secreto?: string;
  /**
   * Si un token de acceso se puede dar más de una vez mientras le quede vida (el lector, que pide una
   * página por petición). Sin esto, cada uno se da una sola vez (el editor: cada conexión, uno nuevo).
   */
  reutilizarAcceso?: boolean;
}

/** Los alcances que se piden: identidad, perfil (con los grupos), renovación y la audiencia del demonio. */
export const ALCANCES = ["openid", "profile", "offline_access", "mae-daemon"] as const;

/** Margen para los relojes, en segundos. */
const MARGEN_S = 60;
/** Cuánto vale una entrada empezada (de `iniciar` a `completar`). */
const PLAZO_ENTRADA_MS = 10 * 60_000;
/** Un token de acceso que vence antes de esto no se da: se renueva. */
const VIDA_MINIMA_S = 60;

export type EstadoSesion = "fuera" | "dentro" | "sin-segundo-factor" | "terminada" | "error";

export interface Quien {
  sub: string;
  nombre?: string;
  usuario?: string;
  grupos: string[];
}

export interface Estado {
  estado: EstadoSesion;
  /** Para quien edita, en español. */
  mensaje?: string;
  quien?: Quien;
  /** Lo que la página de la clave dice mientras espera el alta (de /_/yo; clave-vista.ts). */
  alta?: Alta;
}

/**
 * Del servidor, para la página de la clave: cuántos minutos esperar el alta tras vincular
 * (MAE_WEB_ESPERA_ALTA_MIN) y a quién escribir si no llega (MAE_WEB_CONTACTO_ACCESO). Lo que no se
 * da, no se sabe.
 */
export interface Alta {
  esperaMin?: number;
  contacto?: string;
}

/**
 * Lo que una página toma de un estado de la sesión para la espera del alta y el buzón: solo de uno de
 * dentro (el de /_/yo). Uno de fuera o de error (un corte, una sesión que acaba) no dice nada: no
 * borra lo que se sabía.
 */
export function altaDeEstado(e: Estado): Alta | undefined {
  return e.estado === "dentro" ? (e.alta ?? {}) : undefined;
}

export const MENSAJE_SIN_SEGUNDO_FACTOR =
  "Esta sesión no se abrió con segundo factor. Vuelve a entrar con tu contraseña y tu código.";
export const MENSAJE_FUERA = "No has entrado. Entra para conectar.";
export const MENSAJE_TERMINADA = "La sesión terminó. Vuelve a entrar.";

/** Un error que pide volver a entrar (sin sesión, sin segundo factor, sesión terminada). */
export class SinSesion extends Error {
  /**
   * Por qué, si se sabe y no es lo de siempre (la renovación ya no vale): «sin_segundo_factor», el
   * token renovado ya no trae el segundo factor (amr ∌ mfa; p. ej., se salió del proveedor y se volvió
   * a entrar sin él). Para el registro de actividad: nunca lo que dijo el proveedor.
   */
  readonly motivo: "sin_segundo_factor" | undefined;
  constructor(mensaje: string, motivo?: "sin_segundo_factor") {
    super(mensaje);
    this.name = "SinSesion";
    this.motivo = motivo;
  }
}

/** Lo que usa del navegador (las pruebas ponen lo suyo). */
export interface DependenciasOidc {
  /** fetch, con lo que hace falta aquí. */
  pedir?: PedirOidc;
  /** Bytes al azar (crypto.getRandomValues). */
  azar?: (n: number) => Uint8Array;
  /** SHA-256 (crypto.subtle). */
  sha256?: (datos: Uint8Array) => Promise<Uint8Array>;
  /** La hora, en milisegundos. */
  ahora?: () => number;
  /**
   * El descubrimiento, compartido entre sesiones del mismo emisor (el servidor tiene una por persona,
   * y una por entrada a medias: sin esto, cada entrada pediría el documento al proveedor).
   */
  cache?: CacheOidc;
}

/** Lo que se comparte entre las SesionOidc de un mismo emisor y cliente. */
export class CacheOidc {
  descubrimiento: Promise<Descubrimiento> | undefined;
}

export type PedirOidc = (
  url: string,
  init: {
    method: "GET" | "POST";
    headers?: Record<string, string>;
    body?: string;
    cache: "no-store";
    credentials: "omit";
    /** «follow» solo con no-cors (Fetch: una petición no-cors no admite otro). */
    redirect: "error" | "follow";
    mode?: "cors" | "no-cors";
  },
) => Promise<{ status: number; text(): Promise<string> }>;

interface Descubrimiento {
  autorizacion: string;
  token: string;
  revocacion?: string;
  salida?: string;
}

interface Pendiente {
  state: string;
  nonce: string;
  verificador: string;
  desde: number;
}

interface Tokens {
  acceso: string;
  /** Si el de acceso ya se dio (cada uno, una vez). */
  dado: boolean;
  /** Su vencimiento, en segundos desde 1970 (expires_in, o su exp). */
  vence: number;
  renovacion: string;
  sub: string;
  /** El nonce de la entrada (un token de identidad renovado, si lo lleva, tiene que ser el mismo). */
  nonce: string;
}

// --- base64url, sin dependencias ---

export function base64url(bytes: Uint8Array): string {
  let binario = "";
  for (const b of bytes) binario += String.fromCharCode(b);
  return btoa(binario).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function deBase64url(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("no es base64url");
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

const azarDelNavegador = (n: number): Uint8Array => crypto.getRandomValues(new Uint8Array(n));
const sha256DelNavegador = async (d: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", d as Uint8Array<ArrayBuffer>));

/** Un valor al azar de 256 bits en base64url (43 caracteres): state, nonce y el verificador PKCE. */
export function aleatorio(azar: (n: number) => Uint8Array = azarDelNavegador): string {
  const b = azar(32);
  if (b.length !== 32) throw new Error("el azar no dio 32 bytes");
  return base64url(b);
}

/** El reto PKCE S256 de un verificador (RFC 7636, 4.2): base64url(SHA-256(ASCII(verificador))). */
export async function retoS256(
  verificador: string,
  sha256: (d: Uint8Array) => Promise<Uint8Array> = sha256DelNavegador,
): Promise<string> {
  // RFC 7636, 4.1: 43 a 128 caracteres sin reservar.
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verificador)) throw new Error("verificador PKCE no válido");
  return base64url(await sha256(new TextEncoder().encode(verificador)));
}

/** Las reclamaciones de un JWT (sin verificar la firma: ver arriba). */
export function reclamaciones(jwt: string): Record<string, unknown> {
  const partes = jwt.split(".");
  if (partes.length !== 3 || partes.some((p) => p === "")) throw new Error("no es un JWT");
  const v: unknown = JSON.parse(new TextDecoder().decode(deBase64url(partes[1] ?? "")));
  if (typeof v !== "object" || v === null || Array.isArray(v))
    throw new Error("el JWT no es un objeto");
  return v as Record<string, unknown>;
}

const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/;

/**
 * Comprueba la configuración: el emisor y la vuelta, https, o http solo en el bucle local (el
 * entorno de desarrollo); nada de usuario, contraseña, consulta ni fragmento en el emisor.
 */
export function comprobarConfiguracion(c: ConfiguracionOidc): void {
  for (const [que, url] of [
    ["el emisor", c.emisor],
    ["la vuelta", c.vuelta],
  ] as const) {
    const u = new URL(url);
    const local =
      u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
    if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) {
      throw new Error(`${que} tiene que ser https (o http en el bucle local): ${url}`);
    }
    if (u.username !== "" || u.password !== "" || u.hash !== "") {
      throw new Error(`${que} no puede llevar usuario, contraseña ni fragmento`);
    }
  }
  if (new URL(c.emisor).search !== "") throw new Error("el emisor no puede llevar consulta");
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(c.cliente)) throw new Error("client_id no válido");
  if (c.audienciaDemonio === "" || c.audienciaDemonio === c.cliente) {
    throw new Error("la audiencia del demonio no es válida");
  }
  if (c.secreto !== undefined && (c.secreto.length < 16 || /[\s\p{Cc}]/u.test(c.secreto))) {
    throw new Error("el secreto del cliente no es válido");
  }
}

/** client_secret_basic (RFC 6749 2.3.1): id y secreto, cada uno codificado como formulario. */
export function basica(cliente: string, secreto: string): string {
  const f = (v: string) => new URLSearchParams({ v }).toString().slice(2);
  return `Basic ${btoa(`${f(cliente)}:${f(secreto)}`)}`;
}

/** Un fallo del proveedor: solo su código (error) y el estado HTTP; nunca el cuerpo entero. */
function fallo(que: string, estado: number, cuerpo: Record<string, unknown>): Error {
  const e = cuerpo["error"];
  const codigo = typeof e === "string" && esIdentificadorMae(e) ? ` ${e}` : "";
  return new Error(`${que}: ${String(estado)}${codigo}`);
}

function objeto(texto: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(texto);
    return typeof v === "object" && v !== null && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export class SesionOidc implements FuenteDeToken {
  private readonly c: ConfiguracionOidc;
  private readonly pedir: PedirOidc;
  private readonly azar: (n: number) => Uint8Array;
  private readonly sha256: (d: Uint8Array) => Promise<Uint8Array>;
  private readonly ahora: () => number;
  private readonly cache: CacheOidc;
  private pendiente: Pendiente | undefined;
  private tokens: Tokens | undefined;
  private actual: Estado = { estado: "fuera", mensaje: MENSAJE_FUERA };
  /** Las peticiones de token, de una en una (la cola). */
  private cola: Promise<unknown> = Promise.resolve();
  /** Cuántas veces se entró o se salió: lo que estaba en vuelo de una sesión anterior no cuenta. */
  private epoca = 0;
  private readonly oyentes: ((e: Estado) => void)[] = [];
  private sinSegundoFactorDe: Quien | undefined;

  constructor(c: ConfiguracionOidc, d: DependenciasOidc = {}) {
    comprobarConfiguracion(c);
    this.c = c;
    this.pedir = d.pedir ?? ((u, i) => fetch(u, i));
    this.azar = d.azar ?? azarDelNavegador;
    this.sha256 = d.sha256 ?? sha256DelNavegador;
    this.ahora = d.ahora ?? (() => Date.now());
    this.cache = d.cache ?? new CacheOidc();
  }

  get estado(): Estado {
    return this.actual;
  }

  /**
   * El emisor de esta sesión: el de la configuración, que es exactamente el «iss» de su token de
   * identidad (leerRespuesta lo comprueba). La página de la clave lo firma como el suyo.
   */
  get emisor(): string {
    return this.c.emisor;
  }

  alCambiar(o: (e: Estado) => void): void {
    this.oyentes.push(o);
  }

  private poner(e: Estado): void {
    this.actual = e;
    for (const o of this.oyentes) {
      try {
        o(e);
      } catch (error) {
        console.error("un oyente de la sesión falló:", error);
      }
    }
  }

  /** Termina la sesión (sin tokens) con ese estado. */
  private terminar(estado: EstadoSesion, mensaje: string): void {
    const t = this.tokens;
    this.tokens = undefined;
    this.epoca++;
    if (t) void this.revocar(t.renovacion);
    this.poner({ estado, mensaje });
  }

  /** El documento de descubrimiento del emisor, una vez (si falla, se vuelve a pedir la siguiente). */
  private descubrir(): Promise<Descubrimiento> {
    this.cache.descubrimiento ??= (async () => {
      const r = await pedirAlProveedor(
        this.pedir,
        "el descubrimiento OIDC",
        `${this.c.emisor.replace(/\/?$/, "/")}.well-known/openid-configuration`,
        {
          method: "GET",
          cache: "no-store",
          credentials: "omit",
          redirect: "error",
        },
      );
      if (r.status !== 200) throw new Error(`el descubrimiento OIDC dio ${String(r.status)}`);
      const d = objeto(r.texto);
      // OIDC Discovery 4.3: el emisor del documento es exactamente el configurado.
      if (d["issuer"] !== this.c.emisor) throw new Error("el descubrimiento es de otro emisor");
      const metodos = d["code_challenge_methods_supported"];
      if (!Array.isArray(metodos) || !metodos.includes("S256")) {
        throw new Error("el proveedor no dice que admita PKCE con S256");
      }
      const origen = new URL(this.c.emisor).origin;
      const punto = (clave: string, obligatorio: boolean): string | undefined => {
        const v = d[clave];
        if (v === undefined && !obligatorio) return undefined;
        // Todos los puntos, en el origen del emisor: el código, el verificador y los tokens no van a
        // ningún otro sitio.
        if (typeof v !== "string" || new URL(v).origin !== origen) {
          throw new Error(`${clave} no es del origen del emisor`);
        }
        return v;
      };
      const autorizacion = punto("authorization_endpoint", true) as string;
      const token = punto("token_endpoint", true) as string;
      const revocacion = punto("revocation_endpoint", false);
      const salida = punto("end_session_endpoint", false);
      return {
        autorizacion,
        token,
        ...(revocacion === undefined ? {} : { revocacion }),
        ...(salida === undefined ? {} : { salida }),
      };
    })();
    const d = this.cache.descubrimiento;
    d.catch(() => {
      if (this.cache.descubrimiento === d) this.cache.descubrimiento = undefined;
    });
    return d;
  }

  /**
   * Empieza una entrada: la URL de autorización. Una entrada nueva sustituye a la anterior sin
   * terminar (su vuelta ya no vale).
   */
  async iniciar(): Promise<string> {
    const d = await this.descubrir();
    const verificador = aleatorio(this.azar);
    const p: Pendiente = {
      state: aleatorio(this.azar),
      nonce: aleatorio(this.azar),
      verificador,
      desde: this.ahora(),
    };
    const reto = await retoS256(verificador, this.sha256);
    this.pendiente = p;
    const u = new URL(d.autorizacion);
    for (const [k, v] of Object.entries({
      response_type: "code",
      client_id: this.c.cliente,
      redirect_uri: this.c.vuelta,
      scope: ALCANCES.join(" "),
      state: p.state,
      nonce: p.nonce,
      code_challenge: reto,
      code_challenge_method: "S256",
    })) {
      u.searchParams.set(k, v);
    }
    return u.href;
  }

  /**
   * La vuelta de la autorización (los parámetros de /_/vuelta). Si el state no es el de la entrada
   * en curso, no se hace nada (no se gasta la entrada: una vuelta falsa no la estropea). Si es, la
   * entrada se gasta, valga o no.
   */
  async completar(vuelta: { code?: string; state?: string; error?: string }): Promise<Estado> {
    const p = this.pendiente;
    if (p === undefined || typeof vuelta.state !== "string" || vuelta.state !== p.state) {
      throw new Error("la vuelta no es de la entrada en curso (state)");
    }
    this.sinSegundoFactorDe = undefined;
    this.pendiente = undefined;
    if (this.ahora() - p.desde > PLAZO_ENTRADA_MS) {
      throw new Error("la entrada tardó demasiado: vuelve a empezar");
    }
    if (vuelta.error !== undefined) {
      const codigo = esIdentificadorMae(vuelta.error) ? vuelta.error : "desconocido";
      this.poner({ estado: "fuera", mensaje: `El proveedor no dio acceso (${codigo}).` });
      return this.actual;
    }
    if (typeof vuelta.code !== "string" || vuelta.code === "") {
      throw new Error("la vuelta no trae código");
    }
    // Un código de autorización es ASCII imprimible (RFC 6749 A.11: VSCHAR) y corto. Otro no se canjea:
    // con un NUL, authentik contesta 500, y la entrada fallida se apuntaría como si el
    // proveedor no contestase. Así es una negativa («token»), sin preguntar al proveedor.
    if (!CODIGO_VALIDO.test(vuelta.code)) {
      throw new Error("la vuelta trae un código que no lo es");
    }
    const epoca = ++this.epoca;
    // Una sesión anterior se sustituye: su renovación se revoca.
    if (this.tokens) void this.revocar(this.tokens.renovacion);
    this.tokens = undefined;
    let r: Respuesta;
    let cuerpo: Record<string, unknown> = {};
    try {
      const d = await this.descubrir();
      cuerpo = await this.pedirToken(d.token, {
        grant_type: "authorization_code",
        code: vuelta.code,
        redirect_uri: this.c.vuelta,
        code_verifier: p.verificador,
      });
      if (epoca !== this.epoca) throw new Error("otra entrada o una salida mientras se entraba");
      r = this.leerRespuesta(cuerpo, { nonce: p.nonce });
    } catch (e) {
      // Lo que se dio y no se cree, revocado.
      const renovacion = cuerpo["refresh_token"];
      if (typeof renovacion === "string" && renovacion !== "") void this.revocar(renovacion);
      if (epoca === this.epoca) {
        this.poner({
          estado: "error",
          mensaje: `No se pudo entrar: ${e instanceof Error ? e.message : String(e)}`,
        });
      }
      throw e;
    }
    if (r.sinSegundoFactor) {
      // Lo dado no sirve: fuera, y la renovación, revocada.
      if (r.renovacion !== undefined) void this.revocar(r.renovacion);
      this.sinSegundoFactorDe = r.quien;
      this.poner({ estado: "sin-segundo-factor", mensaje: MENSAJE_SIN_SEGUNDO_FACTOR });
      return this.actual;
    }
    if (r.renovacion === undefined) {
      throw new Error("el proveedor no dio un token de renovación (offline_access)");
    }
    this.tokens = {
      acceso: r.acceso,
      dado: false,
      vence: r.vence,
      renovacion: r.renovacion,
      sub: r.quien.sub,
      nonce: p.nonce,
    };
    this.poner({ estado: "dentro", quien: r.quien });
    return this.actual;
  }

  /**
   * Quién era, si la última vuelta acabó sin segundo factor: el de su token de identidad, comprobado
   * como el de una entrada buena (emisor, audiencia, nonce, plazos, sub). Para el registro de
   * actividad del servidor; el estado no lo lleva (sin segundo factor, nadie ha entrado).
   */
  get quienSinSegundoFactor(): Quien | undefined {
    return this.sinSegundoFactorDe;
  }

  /** Un token de acceso que no se ha dado nunca (FuenteDeToken). */
  token(): Promise<string> {
    const siguiente = this.cola.then(
      () => this.darToken(),
      () => this.darToken(),
    );
    this.cola = siguiente.catch(() => undefined);
    return siguiente;
  }

  private async darToken(): Promise<string> {
    const t = this.tokens;
    if (t === undefined) throw new SinSesion(this.actual.mensaje ?? MENSAJE_FUERA);
    const ahora = this.ahora() / 1000;
    if ((!t.dado || this.c.reutilizarAcceso === true) && t.vence - ahora > VIDA_MINIMA_S) {
      t.dado = true;
      return t.acceso;
    }
    const d = await this.descubrir();
    const epoca = this.epoca;
    let cuerpo: Record<string, unknown>;
    try {
      cuerpo = await this.pedirToken(d.token, {
        grant_type: "refresh_token",
        refresh_token: t.renovacion,
      });
    } catch (e) {
      // Se salió (o se entró otra vez) mientras se renovaba: sin sesión, falle como falle.
      if (epoca !== this.epoca) throw new SinSesion(this.actual.mensaje ?? MENSAJE_FUERA);
      // invalid_grant: la renovación ya no vale (caducó, se revocó, se usó). La sesión terminó.
      if (e instanceof ErrorDeToken && e.codigo === "invalid_grant" && epoca === this.epoca) {
        this.terminar("terminada", MENSAJE_TERMINADA);
        throw new SinSesion(MENSAJE_TERMINADA);
      }
      throw e;
    }
    if (epoca !== this.epoca || this.tokens !== t) {
      // Se salió (o se entró otra vez) mientras se renovaba: lo nuevo no se usa, y su renovación se
      // revoca (si no, quedaría viva en el proveedor).
      const nueva = cuerpo["refresh_token"];
      if (typeof nueva === "string" && nueva !== "") void this.revocar(nueva);
      throw new SinSesion(this.actual.mensaje ?? MENSAJE_FUERA);
    }
    let r: Respuesta;
    try {
      r = this.leerRespuesta(cuerpo, { nonce: t.nonce, sub: t.sub, renovada: true });
    } catch (e) {
      // Una respuesta que no se puede creer (otro sujeto, otro emisor…): nunca se sigue como otro.
      this.terminar(
        "error",
        `La sesión no se pudo renovar: ${e instanceof Error ? e.message : String(e)}`,
      );
      throw e;
    }
    if (r.sinSegundoFactor) {
      if (r.renovacion !== undefined) void this.revocar(r.renovacion);
      this.terminar("sin-segundo-factor", MENSAJE_SIN_SEGUNDO_FACTOR);
      throw new SinSesion(MENSAJE_SIN_SEGUNDO_FACTOR, "sin_segundo_factor");
    }
    t.acceso = r.acceso;
    t.vence = r.vence;
    t.dado = true;
    // Con rotación, la nueva; si el proveedor no da otra, la misma sigue valiendo.
    if (r.renovacion !== undefined) t.renovacion = r.renovacion;
    // Solo si cambió quién es (sus grupos, su nombre): una renovación no es un estado nuevo.
    if (JSON.stringify(r.quien) !== JSON.stringify(this.actual.quien)) {
      this.poner({ estado: "dentro", quien: r.quien });
    }
    return r.acceso;
  }

  /** Sale: revoca la renovación en el proveedor, olvida todo y da la URL para cerrar su sesión. */
  async salir(): Promise<string | undefined> {
    const t = this.tokens;
    this.tokens = undefined;
    this.pendiente = undefined;
    this.epoca++;
    this.poner({ estado: "fuera", mensaje: MENSAJE_FUERA });
    if (t) await this.revocar(t.renovacion);
    try {
      // Sin id_token_hint: el token de identidad no va en una URL (aquí lleva la audiencia del
      // demonio, que lo aceptaría como uno de acceso). Sin él, authentik no vuelve a la página.
      return (await this.descubrir()).salida;
    } catch {
      return undefined;
    }
  }

  /** Revoca un token de renovación (RFC 7009). Sin respuesta que leer: authentik no da CORS ahí. */
  private async revocar(renovacion: string): Promise<void> {
    try {
      const d = await this.descubrir();
      if (d.revocacion === undefined) return;
      await this.pedir(d.revocacion, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", ...this.autorizacion() },
        body: new URLSearchParams({
          token: renovacion,
          token_type_hint: "refresh_token",
          ...this.cliente(),
        }).toString(),
        cache: "no-store",
        credentials: "omit",
        // Fetch: una petición no-cors solo admite «follow» (con «error» falla sin salir).
        redirect: "follow",
        mode: "no-cors",
      });
    } catch (e) {
      // Sin el texto del error (podría ser cualquier cosa): que no se pudo, y ya.
      console.warn(`OIDC: no se pudo revocar la renovación (${e instanceof Error ? e.name : "?"})`);
    }
  }

  /** La cabecera de un cliente confidencial; nada si es público. */
  private autorizacion(): Record<string, string> {
    return this.c.secreto === undefined
      ? {}
      : { Authorization: basica(this.c.cliente, this.c.secreto) };
  }

  /** client_id en el cuerpo, solo si el cliente es público (si no, va en Authorization). */
  private cliente(): Record<string, string> {
    return this.c.secreto === undefined ? { client_id: this.c.cliente } : {};
  }

  private async pedirToken(
    url: string,
    campos: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    const r = await pedirAlProveedor(this.pedir, "el punto de token", url, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        ...this.autorizacion(),
      },
      body: new URLSearchParams({ ...campos, ...this.cliente() }).toString(),
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
    });
    const cuerpo = objeto(r.texto);
    if (r.status !== 200) {
      const e = cuerpo["error"];
      throw new ErrorDeToken(
        fallo("el punto de token", r.status, cuerpo).message,
        typeof e === "string" ? e : "",
      );
    }
    return cuerpo;
  }

  /** Lee y comprueba una respuesta del punto de token (RFC 6749 5.1; OIDC Core 3.1.3.7 y 12.2). */
  private leerRespuesta(
    cuerpo: Record<string, unknown>,
    esperado: { nonce: string; sub?: string; renovada?: boolean },
  ): Respuesta {
    const {
      access_token: acceso,
      id_token: id,
      refresh_token: renovacion,
      token_type: tipo,
    } = cuerpo;
    if (typeof tipo !== "string" || tipo.toLowerCase() !== "bearer")
      throw new Error("token_type no es Bearer");
    if (typeof acceso !== "string" || !JWT.test(acceso)) throw new Error("no hay token de acceso");
    if (typeof id !== "string") throw new Error("no hay token de identidad");
    if (renovacion !== undefined && (typeof renovacion !== "string" || renovacion === "")) {
      throw new Error("el token de renovación no es válido");
    }
    const r = reclamaciones(id);
    const ahora = this.ahora() / 1000;
    if (r["iss"] !== this.c.emisor) throw new Error("el token de identidad es de otro emisor");
    const aud = Array.isArray(r["aud"]) ? (r["aud"] as unknown[]) : [r["aud"]];
    if (!aud.includes(this.c.cliente))
      throw new Error("el token de identidad no es para este cliente");
    // Otra audiencia que no sea la del demonio: se rechaza (OIDC Core 3.1.3.7, 3).
    if (aud.some((a) => a !== this.c.cliente && a !== this.c.audienciaDemonio)) {
      throw new Error("el token de identidad lleva una audiencia que no se espera");
    }
    if (r["azp"] !== undefined && r["azp"] !== this.c.cliente)
      throw new Error("azp no es este cliente");
    const exp = r["exp"];
    if (typeof exp !== "number" || exp <= ahora - MARGEN_S)
      throw new Error("el token de identidad caducó");
    const iat = r["iat"];
    if (typeof iat !== "number" || iat > ahora + MARGEN_S)
      throw new Error("el token de identidad es del futuro");
    // El nonce: el de la entrada. Uno renovado puede no llevarlo; si lo lleva, el mismo (OIDC Core 12.2).
    if (esperado.renovada !== true || r["nonce"] !== undefined) {
      if (r["nonce"] !== esperado.nonce) throw new Error("el nonce no es el de la entrada");
    }
    const sub = r["sub"];
    if (typeof sub !== "string" || sub === "") throw new Error("el token de identidad no trae sub");
    if (esperado.sub !== undefined && sub !== esperado.sub) {
      throw new Error("el token renovado es de otra persona");
    }
    const amr = r["amr"];
    const sinSegundoFactor = !Array.isArray(amr) || !amr.includes("mfa");
    const expiraEn = cuerpo["expires_in"];
    const vence =
      typeof expiraEn === "number" && Number.isFinite(expiraEn) && expiraEn > 0
        ? ahora + expiraEn
        : exp;
    const grupos = Array.isArray(r["groups"])
      ? r["groups"].filter((g) => typeof g === "string")
      : [];
    const quien: Quien = {
      sub,
      grupos,
      ...(typeof r["name"] === "string" ? { nombre: r["name"] } : {}),
      ...(typeof r["preferred_username"] === "string" ? { usuario: r["preferred_username"] } : {}),
    };
    return {
      acceso,
      vence,
      quien,
      sinSegundoFactor,
      ...(typeof renovacion === "string" ? { renovacion } : {}),
    };
  }
}

interface Respuesta {
  acceso: string;
  vence: number;
  renovacion?: string;
  quien: Quien;
  sinSegundoFactor: boolean;
}

/**
 * El proveedor no contestó, o contestó con un fallo suyo: la red (también TLS y DNS), una redirección donde
 * no debía, un corte a mitad del cuerpo, un 5xx, o que no da abasto (408, 429). No dice nada de quien entra
 * (en el registro, «error», no «denegado»). En `cause`, lo de debajo.
 */
export class ProveedorSinRespuesta extends Error {
  constructor(mensaje: string, causa?: unknown) {
    super(mensaje, causa === undefined ? undefined : { cause: causa });
    this.name = "ProveedorSinRespuesta";
  }
}

/** Un código de autorización: VSCHAR de RFC 6749 (A.11), de 1 a 2048. */
const CODIGO_VALIDO = /^[\x20-\x7e]{1,2048}$/;

/** Los estados con los que el proveedor dice que no puede atender ahora (no que niega nada). */
const NO_ATIENDE = (estado: number) => estado >= 500 || estado === 408 || estado === 429;

/**
 * `pedir`, y su cuerpo leído: lo que no llega a una respuesta entera (la red, un corte) o es un fallo del
 * proveedor (NO_ATIENDE), como ProveedorSinRespuesta.
 */
async function pedirAlProveedor(
  pedir: PedirOidc,
  que: string,
  url: string,
  init: Parameters<PedirOidc>[1],
): Promise<{ status: number; texto: string }> {
  let r: Awaited<ReturnType<PedirOidc>>;
  try {
    r = await pedir(url, init);
  } catch (e) {
    throw new ProveedorSinRespuesta(
      `${que} no contestó (${e instanceof Error ? e.name : "error"})`,
      e,
    );
  }
  if (NO_ATIENDE(r.status)) throw new ProveedorSinRespuesta(`${que} dio ${String(r.status)}`);
  try {
    return { status: r.status, texto: await r.text() };
  } catch (e) {
    throw new ProveedorSinRespuesta(`${que} se cortó al contestar`, e);
  }
}

/** Un rechazo del punto de token, con su código (error de RFC 6749 5.2). */
export class ErrorDeToken extends Error {
  readonly codigo: string;
  constructor(mensaje: string, codigo: string) {
    super(mensaje);
    this.name = "ErrorDeToken";
    this.codigo = codigo;
  }
}
