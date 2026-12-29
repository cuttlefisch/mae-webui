// SPDX-License-Identifier: GPL-3.0-or-later
// Las sesiones del servidor (ADR-0005, enmienda del 2026-11-21; RFC 10017, el «backend para el
// frontend»). El servidor es un cliente OIDC confidencial: cada sesión es una SesionOidc (la misma
// que la del editor, con su secreto), y sus tokens no salen nunca de aquí. El navegador solo lleva
// un identificador opaco en una cookie.
//
// - Una entrada empezada (de /_/entrar a /_/vuelta) es aparte, con su propio identificador; al
//   completarse, la sesión recibe uno nuevo (nunca el de antes de entrar: contra la fijación).
// - Plazos: 15 minutos sin actividad de la persona (de()) y 12 horas como mucho (los de la clave para firmar, ADR-0017).
//   Una sesión caducada se borra y su token de renovación se revoca.
// - Topes de memoria: de entradas a medias y de sesiones; la más vieja sale primero.
// - Cada sesión tiene su token anti-CSRF, para lo que no es GET.
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  CacheOidc,
  comprobarConfiguracion,
  SesionOidc,
  ProveedorSinRespuesta,
  SinSesion,
  type ConfiguracionOidc,
  type DependenciasOidc,
  type Quien,
} from "../../editor/oidc.ts";
import type {
  MotivoCaducidad,
  MotivoEntradaFallida,
  Registro as RegistroActividad,
} from "../bff/registro.ts";

export const INACTIVA_MS = 15 * 60_000;
export const MAXIMA_MS = 12 * 3600_000;
export const ENTRADA_MS = 10 * 60_000;

/** Un identificador opaco: 32 bytes al azar, en base64url (43 caracteres). */
export const ID = /^[A-Za-z0-9_-]{43}$/;
const nuevoId = () => randomBytes(32).toString("base64url");

interface Registro {
  oidc: SesionOidc;
  quien: Quien;
  creada: number;
  ultima: number;
  csrf: string;
}

interface Entrada {
  oidc: SesionOidc;
  desde: number;
  /** El state de su URL de autorización: una vuelta con otro no la gasta. */
  state: string;
  /**
   * Adónde se vuelve al entrar: una ruta ya comprobada (bff/volver.ts), guardada aquí y no en la URL
   * de la vuelta, que escribe cualquiera.
   */
  volver?: string;
}

/** Cuando ya hay demasiadas entradas a medias: se rechaza la nueva, no se echa a otra. */
export class Lleno extends Error {
  constructor() {
    super("demasiadas entradas a medias");
    this.name = "Lleno";
  }
}

/** Cuántas sesiones puede tener una persona a la vez (cada una, un dispositivo o una pestaña nueva). */
export const MAX_POR_PERSONA = 10;

export interface OpcionesSesiones {
  /** La configuración OIDC del servidor: con secreto (cliente confidencial). */
  oidc: ConfiguracionOidc & { secreto: string };
  /** Para las pruebas: fetch, la hora… (las de SesionOidc). */
  dependencias?: DependenciasOidc;
  maxSesiones?: number;
  maxEntradas?: number;
  /**
   * El registro de actividad (bff/registro.ts): aquí, lo que el servidor ve sin una petición de la
   * persona (sesion_caducada, renovacion_fallida). La entrada y la salida las anota rutas.ts, que
   * tiene la petición.
   */
  registro?: RegistroActividad;
}

/** Lo que se sabe de una sesión viva. */
export interface SesionViva {
  readonly quien: Quien;
  readonly csrf: string;
  /** Su token para el demonio, renovado si hace falta; null si la sesión terminó (y ya se borró). */
  token(): Promise<string | null>;
}

export class Sesiones {
  private readonly o: OpcionesSesiones;
  private readonly sesiones = new Map<string, Registro>();
  private readonly entradas = new Map<string, Entrada>();
  /** Las que están empezando (aún sin guardar): ocupan su sitio en el tope. */
  private empezando = 0;
  private readonly ahora: () => number;
  /** El descubrimiento, uno para todas: cada entrada no lo vuelve a pedir al proveedor. */
  private readonly cache = new CacheOidc();
  /** A quién se avisa cuando se borra una sesión (los WebSocket del editor que la usan, ws.ts). */
  private readonly oyentes = new Set<(id: string) => void>();

  constructor(o: OpcionesSesiones) {
    this.o = o;
    this.ahora = o.dependencias?.ahora ?? (() => Date.now());
    // Un cliente confidencial, siempre: sin secreto no arranca.
    if (o.oidc.secreto === "") throw new Error("el servidor necesita el secreto del cliente");
    comprobarConfiguracion(o.oidc);
  }

  /** Con secreto y reutilizando el token de acceso: el lector pide una página por petición. */
  private nuevaOidc(): SesionOidc {
    return new SesionOidc(
      { ...this.o.oidc, reutilizarAcceso: true },
      { ...this.o.dependencias, cache: this.cache },
    );
  }

  /**
   * Empieza una entrada (`volver`: adónde se vuelve, ya comprobado): su identificador (para la cookie
   * de entrada) y la URL de autorización. Lanza
   * Lleno si ya hay demasiadas a medias (sin sesión, cualquiera puede empezar una: echar a la más
   * vieja dejaría a otro sin poder terminar la suya).
   */
  async empezar(volver?: string): Promise<{ id: string; url: string }> {
    const max = this.o.maxEntradas ?? 1000;
    if (this.entradas.size + this.empezando >= max) this.barrer();
    if (this.entradas.size + this.empezando >= max) throw new Lleno();
    const oidc = this.nuevaOidc();
    let url;
    // El sitio se toma antes de esperar al proveedor: las que llegan a la vez lo ven.
    this.empezando++;
    try {
      url = await oidc.iniciar();
    } finally {
      this.empezando--;
    }
    const id = nuevoId();
    this.entradas.set(id, {
      oidc,
      desde: this.ahora(),
      state: new URL(url).searchParams.get("state") ?? "",
      ...(volver === undefined ? {} : { volver }),
    });
    return { id, url };
  }

  /**
   * La vuelta de una entrada. Una vuelta con otro state no la gasta (una vuelta falsa, desde otro
   * sitio, no estropea la entrada de nadie); con el suyo, se gasta, valga o no. Devuelve el
   * identificador de la sesión nueva y quién es, o el mensaje de por qué no hay sesión y su motivo
   * para el registro (una palabra fija: nada del proveedor).
   */
  async completar(
    idEntrada: string,
    vuelta: { code?: string; state?: string; error?: string },
  ): Promise<
    | { id: string; quien: Quien; volver?: string }
    | { mensaje: string; motivo: MotivoEntradaFallida; quien?: Quien }
  > {
    const e = this.entradas.get(idEntrada);
    if (e === undefined)
      return { mensaje: "La entrada caducó. Vuelve a entrar.", motivo: "sin_entrada" };
    if (vuelta.state !== e.state)
      return { mensaje: "Esta vuelta no es de tu entrada.", motivo: "otra_vuelta" };
    this.entradas.delete(idEntrada);
    if (this.ahora() - e.desde > ENTRADA_MS)
      return { mensaje: "La entrada caducó. Vuelve a entrar.", motivo: "caducada" };
    let estado;
    try {
      estado = await e.oidc.completar(vuelta);
    } catch (error) {
      // Sin el detalle: puede llevar cualquier cosa del proveedor. Si no contestó, no es de quien entra.
      if (error instanceof ProveedorSinRespuesta)
        return {
          mensaje: "El proveedor de identidad no contesta. Vuelve a probar en un momento.",
          motivo: "proveedor_sin_respuesta",
        };
      return { mensaje: "No se pudo entrar. Vuelve a empezar.", motivo: "token" };
    }
    // Sin segundo factor, quién es: su token de identidad se comprobó como el de una entrada buena
    // (oidc.ts, leerRespuesta), solo le falta mfa. Si el proveedor dijo que no, no hay token: nadie.
    if (estado.estado === "sin-segundo-factor") {
      const quien = e.oidc.quienSinSegundoFactor;
      return {
        mensaje: estado.mensaje ?? "No se pudo entrar.",
        motivo: "sin_segundo_factor",
        ...(quien === undefined ? {} : { quien }),
      };
    }
    if (estado.estado !== "dentro" || estado.quien === undefined)
      return { mensaje: estado.mensaje ?? "No se pudo entrar.", motivo: "proveedor" };
    this.hacerSitio(estado.quien.sub);
    const id = nuevoId();
    const ahora = this.ahora();
    this.sesiones.set(id, {
      oidc: e.oidc,
      quien: estado.quien,
      creada: ahora,
      ultima: ahora,
      csrf: nuevoId(),
    });
    return { id, quien: estado.quien, ...(e.volver === undefined ? {} : { volver: e.volver }) };
  }

  /**
   * La sesión viva de `id`, o null (no existe, o caducó: entonces se borra). Cuenta como actividad,
   * salvo con `actividad: false`: lo que la aplicación pide sola (un temporizador, el ticket del
   * WebSocket) no alarga la sesión (ADR-0005: 15 minutos sin actividad de la persona).
   */
  de(id: string | null, { actividad = true } = {}): SesionViva | null {
    if (id === null || !ID.test(id)) return null;
    const r = this.sesiones.get(id);
    if (r === undefined) return null;
    const ahora = this.ahora();
    const motivo = this.caducada(r, ahora);
    if (motivo !== null) {
      this.terminar(id, motivo);
      return null;
    }
    if (actividad) r.ultima = ahora;
    return {
      quien: r.quien,
      csrf: r.csrf,
      token: async () => {
        try {
          return await r.oidc.token();
        } catch (e) {
          // La renovación ya no vale (caducó, se revocó, otro sujeto…): como sin sesión.
          if (e instanceof SinSesion || this.sesiones.get(id) !== r) {
            if (this.sesiones.get(id) === r) {
              this.o.registro?.anotar({
                evento: "renovacion_fallida",
                motivo:
                  e instanceof SinSesion && e.motivo === "sin_segundo_factor"
                    ? "sin_segundo_factor"
                    : "rechazada",
                sesion: id,
                quien: r.quien,
                resultado: "denegado",
              });
              this.borrar(id);
            }
            return null;
          }
          // No se pudo renovar (el proveedor no contesta, contesta mal…): la sesión sigue, y quien
          // llama contesta 502. Al registro, que falló; nada del error (puede traer al proveedor).
          this.o.registro?.anotar({
            evento: "renovacion_fallida",
            motivo: "error",
            sesion: id,
            quien: r.quien,
            resultado: "error",
          });
          throw e;
        }
      },
    };
  }

  /**
   * Sitio para una sesión más de `sub`: primero se barren las caducadas; si esa persona ya tiene
   * MAX_POR_PERSONA, sale la suya con menos actividad; si el servidor está lleno, la de menos
   * actividad de todas.
   */
  private hacerSitio(sub: string): void {
    const max = this.o.maxSesiones ?? 10_000;
    if (this.sesiones.size >= max) this.barrer();
    const suyas = [...this.sesiones].filter(([, r]) => r.quien.sub === sub);
    if (suyas.length >= MAX_POR_PERSONA) this.terminar(this.menosActiva(suyas), "tope");
    if (this.sesiones.size >= max) this.terminar(this.menosActiva([...this.sesiones]), "tope");
  }

  /** Si `r` caducó a la hora `ahora`, por qué; si no, null. */
  private caducada(r: Registro, ahora: number): MotivoCaducidad | null {
    if (ahora - r.ultima > INACTIVA_MS) return "inactividad";
    if (ahora - r.creada > MAXIMA_MS) return "maximo";
    return null;
  }

  private menosActiva(de: [string, Registro][]): string {
    let id = "";
    let ultima = Infinity;
    for (const [k, r] of de)
      if (r.ultima < ultima) {
        ultima = r.ultima;
        id = k;
      }
    return id;
  }

  /** Si `token` es el anti-CSRF de la sesión `id`, viva (comparado en tiempo constante). */
  csrfValido(id: string | null, token: string): boolean {
    if (id === null) return false;
    const r = this.sesiones.get(id);
    // La misma regla que de(), sin borrarla: eso lo hace de() o barrer(), que lo anotan.
    if (r === undefined || this.caducada(r, this.ahora()) !== null) return false;
    const a = Buffer.from(r.csrf);
    const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /**
   * Sale: borra la sesión y revoca su renovación. Devuelve quién era (si estaba) y la URL para salir
   * del proveedor, si la hay.
   */
  async salir(id: string): Promise<{ quien?: Quien; url?: string }> {
    const r = this.sesiones.get(id);
    this.borrar(id);
    if (r === undefined) return {};
    const url = await r.oidc.salir();
    return url === undefined ? { quien: r.quien } : { quien: r.quien, url };
  }

  /** Termina una sesión sin que la persona salga (caducó, o sale para hacer sitio): al registro. */
  private terminar(id: string, motivo: MotivoCaducidad): void {
    const r = this.sesiones.get(id);
    if (r === undefined) return;
    this.o.registro?.anotar({ evento: "sesion_caducada", sesion: id, quien: r.quien, motivo });
    this.borrar(id);
    void r.oidc.salir().catch(() => undefined);
  }

  /** Borra la sesión `id`, si está, y lo dice a quien escucha (alTerminar). */
  private borrar(id: string): void {
    if (!this.sesiones.delete(id)) return;
    for (const f of this.oyentes) {
      try {
        f(id);
      } catch {
        // Un oyente que falla no deja la sesión a medio borrar ni calla a los demás.
      }
    }
  }

  /**
   * Avisa a `f` cada vez que se borra una sesión: al salir, al caducar (lo ve el barrido de cada
   * minuto, o la primera petición después) o cuando su renovación ya no vale. Devuelve cómo dejar de
   * avisar.
   */
  alTerminar(f: (id: string) => void): () => void {
    this.oyentes.add(f);
    return () => {
      this.oyentes.delete(f);
    };
  }

  /** Borra las sesiones y las entradas caducadas (cada minuto, desde el servidor). */
  barrer(): void {
    const ahora = this.ahora();
    for (const [id, r] of this.sesiones) {
      const motivo = this.caducada(r, ahora);
      if (motivo !== null) this.terminar(id, motivo);
    }
    for (const [id, e] of this.entradas) if (ahora - e.desde > ENTRADA_MS) this.entradas.delete(id);
  }

  /** Cuántas sesiones hay (para las pruebas). */
  get cuantas(): number {
    return this.sesiones.size;
  }
}
