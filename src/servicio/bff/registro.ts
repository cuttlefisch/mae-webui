// SPDX-License-Identifier: GPL-3.0-or-later
// El registro de actividad del servidor (docs/despliegue.org): quién hizo
// qué, cuándo y desde dónde. Un objeto JSON por línea en la salida estándar, aparte de las líneas de
// estado del servidor (que siguen sin rutas ni personas, y nunca empiezan por «{»).
//
// Lo que nunca va a una línea: tokens, cookies, el id de una sesión (solo su huella), tickets, el texto
// de un documento, el destino de un enlace, el nombre de una etiqueta, una consulta (?…) ni nada de una
// cabecera salvo la dirección del cliente. Para que no se cuele nada, cada línea se arma campo a campo
// con nombre: nada de lo que traiga el evento además pasa.
//
// El registro no para ni tumba al servidor (docs/despliegue.org): en el proceso, es de mejor esfuerzo.
// Lo que no se puede escribir (la salida falla, o quien la recoge no lee y la cola llega a su tope) se
// pierde y se cuenta, y la cuenta sale en una línea de estado (repasar); quien recoge el registro tiene
// que avisar de los huecos. Las líneas sin persona (sin «quien»: cualquiera puede provocarlas sin
// entrar) tienen un tope por dirección y minuto; las de más se cuentan en una sola línea.
import { createHash } from "node:crypto";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import { isIP } from "node:net";
import type { Quien } from "../../editor/oidc.ts";

export const SERVICIO = "mae-web";
/** La versión de una construcción sin MAE_WEB_VERSION (la de la máquina). */
export const VERSION_DESARROLLO = "desarrollo";
/** Lo más largo del nombre para leer (preferred_username); el sujeto, que es el que vale, va entero. */
export const MAX_NOMBRE = 128;
/** Cuántas cifras hexadecimales de SHA-256 del id de la sesión: 64 bits, para correlacionar. */
export const CIFRAS_HUELLA = 16;
/**
 * Lo más que espera en memoria para la salida estándar (bytes): unas 2500 líneas, un golpe de
 * peticiones mientras quien recoge la salida se retrasa. Con más, no se retrasa: está parado, y
 * seguir guardando solo acabaría con la memoria del servidor. Lo de más se pierde y se cuenta.
 */
export const TOPE_COLA_BYTES = 1024 * 1024;
/**
 * Cuántas líneas sin persona por dirección y ventana: muchas más que las de una persona que no
 * consigue entrar (una o dos por intento), pocas para llenar el registro desde fuera.
 */
export const ANONIMAS_POR_VENTANA = 30;
export const VENTANA_ANONIMAS_MS = 60_000;
/** Cuántas direcciones se siguen a la vez; con más, las nuevas cuentan juntas (con ip null). */
export const MAX_DIRECCIONES = 4096;

/**
 * El resultado de una línea, la misma regla en cada evento (docs/despliegue.org, «El resultado»; las
 * líneas de una versión de antes, con la de antes):
 * ok, hecho; denegado, no le toca a quien lo pide (quién es: su sesión, su grupo, su papel, su segundo
 * factor, su origen); no_existe, lo nombrado no está; rechazado, la petición se entendió y no se hace
 * por sí misma (su forma, su método, su tamaño, el tope de peticiones, el estado de lo que nombra); error,
 * algo falló de nuestro lado, el navegador se fue, o una negativa de MAE que aún no se conoce.
 */
export type Resultado = "ok" | "denegado" | "no_existe" | "rechazado" | "error";

/**
 * El resultado de un estado HTTP que se mandó (sin una negativa de MAE que lo diga antes): hasta 399, ok
 * (101 al abrir /ws, 302 al llevar a la app); 401 y 403, denegado; 404, no_existe; el resto de 4xx
 * (400, 405, 408, 413, 429…), rechazado; 5xx, error.
 */
export function resultadoDeEstado(estado: number): Resultado {
  if (estado < 400) return "ok";
  if (estado === 401 || estado === 403) return "denegado";
  if (estado === 404) return "no_existe";
  if (estado < 500) return "rechazado";
  return "error";
}

/** Por qué no se completó una entrada: una palabra fija, nunca el texto del proveedor. */
export type MotivoEntradaFallida =
  /** Sin la cookie de entrada, o con una que el servidor no conoce. */
  | "sin_entrada"
  /** La vuelta trae otro state (no es de esta entrada). */
  | "otra_vuelta"
  /** La entrada pasó de su plazo (10 min). */
  | "caducada"
  /**
   * El proveedor dijo que no (error=… en la vuelta). Sin quién: no hubo canje, y no hay ningún token
   * que diga quién era (lo que traiga la vuelta lo escribe cualquiera).
   */
  | "proveedor"
  /** El canje del código se negó (un 4xx del punto de token) o los tokens no valen (firma, nonce, audiencia…). */
  | "token"
  /**
   * El proveedor no contestó, o contestó con un fallo suyo (la red, el plazo, un 5xx), al descubrimiento
   * o al canje: no es de quien entra («error», con 502).
   */
  | "proveedor_sin_respuesta"
  /**
   * El token de identidad no trae mfa en amr. Con quién: el token ya se comprobó como el de una
   * entrada buena (del punto de token del emisor, con su nonce, su audiencia y su sub; oidc.ts).
   */
  | "sin_segundo_factor";

/** Por qué se acabó una sesión sin salir. */
export type MotivoCaducidad =
  /** 15 minutos sin actividad. */
  | "inactividad"
  /** 12 horas desde la entrada. */
  | "maximo"
  /** Echada para hacer sitio: la persona o el servidor llegaron a su tope de sesiones. */
  | "tope";

/** Por qué falló una renovación. */
export type MotivoRenovacion =
  /** El proveedor ya no renueva (caducó, se revocó…): la sesión se acaba. */
  | "rechazada"
  /**
   * El proveedor renovó, pero el token nuevo ya no trae el segundo factor (amr ∌ mfa): la sesión se
   * acaba igual. P. ej., la persona salió del proveedor y volvió a entrar sin él.
   */
  | "sin_segundo_factor"
  /** No se pudo renovar (el proveedor no contesta, contesta mal…): la sesión sigue, la petición falla. */
  | "error";

/** Qué página del lector se leyó. */
export type PaginaLeida =
  | "nodo"
  | "portada"
  | "etiquetas"
  | "etiqueta"
  | "explorador"
  | "sitio"
  /** Un adjunto de una revisión (un PDF), por su huella: GET o HEAD /_/kb/<kb>/blobs/<sha256>. */
  | "adjunto";

/**
 * Los actos de ADR-113 que el servidor pasa al demonio (pasarela-revisiones.ts): el nombre del método
 * kb/review.* sin el prefijo, tal como lo dice MAE, y «subir_pdf», la subida de los bytes de un PDF
 * (POST /_/kb/<kb>/blobs).
 */
export type Acto =
  | "request"
  | "act"
  | "approve"
  | "reject"
  | "withdraw"
  | "enter_into_force"
  | "derogate"
  | "attach_signed_pdf"
  | "attach_rendered_pdf"
  | "annul_attachment"
  | "set_policy"
  | "set_code"
  | "subir_pdf";

/**
 * La cabecera con la que el demonio dice su id de sesión del registro (ADR-120 de MAE), en cada
 * respuesta a un portador cuyo token validó: también en sus negativas (403, la 404 de una puerta, los
 * errores de JSON-RPC), nunca en un 401. Es solo un identificador: no autentica nada ni se revierte al
 * token, y va tal cual a la línea. Cambia con el token (cada renovación); el demonio ata los de una
 * misma entrada por (iss, sub, auth_time).
 */
export const CABECERA_SESION_DEMONIO = "mae-activity-session";

/** Su forma: 128 bits en base32 (RFC 4648), en minúsculas y sin relleno. */
export const FORMA_SESION_DEMONIO = /^[a-z2-7]{26}$/;

/**
 * Lo que contestó el demonio a lo que se le pasó: que no contestó (el plazo, la conexión), o que sí,
 * con su id de sesión si lo dijo con su forma (si no, null: nunca un valor que no la tenga).
 */
export type DichoDemonio = { contesto: false } | { contesto: true; sesion: string | null };

export const SIN_RESPUESTA: DichoDemonio = { contesto: false };

/** Lo que dijo el demonio, de las cabeceras de su respuesta (las de node:http o las de fetch). */
export function dichoDemonio(cabeceras: IncomingHttpHeaders | Headers): DichoDemonio {
  const v =
    cabeceras instanceof Headers
      ? cabeceras.get(CABECERA_SESION_DEMONIO)
      : cabeceras[CABECERA_SESION_DEMONIO];
  // Repetida, node:http y fetch la juntan con «, »: ya no tiene la forma.
  return {
    contesto: true,
    sesion: typeof v === "string" && FORMA_SESION_DEMONIO.test(v) ? v : null,
  };
}

/**
 * El kind de la negativa de un acto, para su línea: solo lo da tipoParaRegistro (pasarela-revisiones.ts),
 * que lo deja en una palabra fija de las listas cerradas o «otro»; nunca un texto que traiga el demonio.
 */
export type TipoDeActo = string & { readonly __tipoDeActo: true };

/** Lo común a todo evento: de dónde salen quién, la sesión y la dirección. */
interface Base {
  /** La petición: de ella solo se lee la dirección del cliente (ipDe). */
  req?: IncomingMessage | null;
  /** El id de la sesión: a la línea va solo su huella (huellaSesion). */
  sesion?: string | null;
  quien?: Quien | null;
  resultado?: Resultado | null;
  /** El estado HTTP que se mandó. */
  estado?: number | null;
  /** Lo que contestó el demonio, si se le pasó algo (sin él, o null: no se le pasó nada). */
  demonio?: DichoDemonio | null;
}

export type Evento =
  | (Base & {
      evento: "entrada" | "salida" | "vinculacion" | "desvinculacion" | "edicion_ticket";
    })
  | (Base & { evento: "renovacion_fallida"; motivo: MotivoRenovacion })
  | (Base & { evento: "entrada_fallida"; motivo: MotivoEntradaFallida })
  | (Base & { evento: "sesion_caducada"; motivo: MotivoCaducidad })
  | (Base & { evento: "lectura"; kb: string; objeto: string | null; pagina: PaginaLeida })
  | (Base & { evento: "edicion_conexion"; fase: "abierta" | "rechazada" })
  | (Base & { evento: "edicion_conexion"; fase: "cerrada"; duracionMs: number })
  | (Base & {
      evento: "acto";
      acto: Acto;
      kb: string;
      objeto: string | null;
      /** El id del acto que devuelve el demonio. */
      idActo: string | null;
      /**
       * El kind de su negativa, como palabra fija (tipoParaRegistro en pasarela-revisiones.ts): uno de
       * las listas, «otro», o null si el demonio no dijo ninguno.
       */
      tipo?: TipoDeActo | null;
    });

/** La línea que resume las líneas sin persona de una dirección que pasaron del tope (no es un Evento). */
export const EVENTO_OMITIDAS = "lineas_omitidas";

/** El registro: anotar(evento) escribe una línea. Nunca lanza. */
export interface Registro {
  anotar(e: Evento): void;
}

/** El del servidor, que además rinde cuentas. */
export interface RegistroServidor extends Registro {
  /** Cuántas líneas se perdieron desde el arranque. */
  readonly perdidas: number;
  /**
   * Cada minuto, y al parar (`todo`): escribe el resumen de las direcciones cuya ventana acabó (todas,
   * con `todo`) y, si se perdieron líneas desde la vez anterior, lo dice en una línea de estado.
   */
  repasar(todo?: boolean): void;
}

export interface OpcionesRegistro {
  /** La construcción que escribe (MAE_WEB_VERSION: el commit de la imagen). */
  version: string;
  /**
   * Cuántos proxies de confianza hay delante (MAE_WEB_PROXY_DE_CONFIANZA). Con 0, la dirección es la del
   * socket; con N, la N-ésima de X-Forwarded-For empezando por la derecha (ipDe).
   */
  proxies: number;
  /**
   * Escribe una línea entera (con su «\n»), de una vez; si devuelve false (o lanza), la línea se perdió.
   * Por omisión, la salida estándar con su cola acotada (salidaAcotada).
   */
  escribir?: (linea: string) => unknown;
  /** La hora (ms). Por omisión, Date.now. */
  ahora?: () => number;
  /** Una línea de estado, para quien opera el servidor. Por omisión, console.error. */
  avisar?: (linea: string) => void;
}

/** Lo que salidaAcotada necesita de un flujo (process.stdout lo es). */
export interface Destino {
  write(linea: string): boolean;
  readonly writableLength: number;
  readonly destroyed: boolean;
  on(evento: "error", f: (e: Error) => void): unknown;
}

/** La clase de un error, para una línea de estado: su código (EPIPE…) o su nombre; nada más. */
const claseDe = (e: unknown): string =>
  e instanceof Error ? ((e as NodeJS.ErrnoException).code ?? e.name) : "error";

/**
 * Escribe en `d` sin que pueda tumbar ni parar al servidor: atiende su «error» (sin oyente, un EPIPE
 * mataría el proceso), y desde entonces todo se pierde; y si lo que espera en la cola de `d` pasaría de
 * `tope` bytes (quien lee no lee), la línea se pierde en vez de crecer sin fin. Devuelve si la escribió.
 */
export function salidaAcotada(
  d: Destino,
  tope = TOPE_COLA_BYTES,
  avisar: (linea: string) => void = (l) => {
    console.error(l);
  },
): (linea: string) => boolean {
  let rota = false;
  d.on("error", (e) => {
    if (!rota) avisar(`registro: la salida falló (${claseDe(e)}): las líneas se pierden`);
    rota = true;
  });
  return (linea) => {
    if (rota || d.destroyed) return false;
    if (d.writableLength + Buffer.byteLength(linea, "utf8") > tope) return false;
    d.write(linea);
    return true;
  };
}

/** La de la salida estándar: una para todo el proceso (un solo oyente de «error»). */
let salidaEstandar: ((linea: string) => boolean) | undefined;

/** La huella de un id de sesión: las primeras CIFRAS_HUELLA cifras hexadecimales de su SHA-256. */
export function huellaSesion(id: string): string {
  return createHash("sha256").update(id, "utf8").digest("hex").slice(0, CIFRAS_HUELLA);
}

/**
 * La dirección del cliente. Sin proxies de confianza (0), la del socket: X-Forwarded-For no se mira (lo
 * escribe quien quiera). Con N, la N-ésima de X-Forwarded-For contando desde la derecha: la que escribió
 * el proxy de confianza más lejano, que la vio en su socket. Las de su izquierda las mandó el cliente, y
 * no valen (un proxy que añade, como proxy_add_x_forwarded_for de nginx, deja delante lo que trajera).
 * Si no hay tantas, o esa no es una dirección IP, null: mejor ninguna que una inventada.
 */
/**
 * La dirección de cada petición, leída al llegar (recordarDireccion): una línea que se escribe con el
 * socket ya destruido (el navegador se fue, la conexión se cortó) la tendría vacía.
 */
const direcciones = new WeakMap<IncomingMessage, string | undefined>();

/** Lee y guarda la dirección de `req` (servidor.ts, al llegar cada petición). */
export function recordarDireccion(req: IncomingMessage): void {
  direcciones.set(req, req.socket.remoteAddress);
}

export function ipDe(req: IncomingMessage, proxies: number): string | null {
  if (proxies <= 0)
    return (direcciones.has(req) ? direcciones.get(req) : req.socket.remoteAddress) ?? null;
  // Node junta las cabeceras repetidas con «, »: el orden se mantiene.
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff !== "string") return null;
  const saltos = xff.split(",").map((s) => s.trim());
  if (saltos.length < proxies) return null;
  const ip = saltos[saltos.length - proxies] ?? "";
  return isIP(ip) === 0 ? null : ip;
}

/**
 * JSON en una sola línea: JSON.stringify ya escapa \n y \r; U+2028 y U+2029 no, y hay lectores que los
 * toman por saltos de línea.
 */
function enUnaLinea(o: unknown): string {
  return JSON.stringify(o).replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
}

/** La ventana de las líneas sin persona de una dirección. */
interface Ventana {
  desde: number;
  escritas: number;
  omitidas: number;
  /** Las omitidas, por evento (el resumen lo dice: un intento de entrar no es un cierre de sesión). */
  porEvento: Map<string, number>;
}

/** El registro que escribe las líneas, para el servidor (`emisor`: el iss de sus sesiones). */
export function crearRegistro(o: OpcionesRegistro & { emisor: string }): RegistroServidor {
  const avisar =
    o.avisar ??
    ((l: string) => {
      console.error(l);
    });
  const escribir = o.escribir ?? (salidaEstandar ??= salidaAcotada(process.stdout));
  const ahora = o.ahora ?? (() => Date.now());
  let perdidas = 0;
  let avisadas = 0;
  /** Si la última escritura lanzó: se avisa al empezar a fallar, no en cada línea. */
  let fallando = false;
  /** Las ventanas de las líneas sin persona, por dirección ("" sin dirección, o si hay demasiadas). */
  const ventanas = new Map<string, Ventana>();

  const base = (evento: string, t: number): Record<string, unknown> => ({
    ts: new Date(t).toISOString(),
    servicio: SERVICIO,
    version: o.version,
    evento,
  });

  const escribirLinea = (linea: Record<string, unknown>) => {
    try {
      // Una sola escritura por línea: dos líneas no se mezclan.
      if (escribir(`${enUnaLinea(linea)}\n`) === false) perdidas++;
      else fallando = false;
    } catch (err) {
      perdidas++;
      // Que se vea que el registro falla (sin nada del evento); la petición sigue.
      if (!fallando) avisar(`registro: no se pudo escribir: ${claseDe(err)}`);
      fallando = true;
    }
  };

  /** El resumen de una ventana que acaba, si se omitió algo. */
  const cerrarVentana = (clave: string, v: Ventana, t: number) => {
    if (v.omitidas === 0) return;
    escribirLinea({
      ...base(EVENTO_OMITIDAS, t),
      iss: null,
      sub: null,
      nombre: null,
      sesion: null,
      kb: null,
      objeto: null,
      resultado: null,
      estado: null,
      ip: clave === "" ? null : clave,
      demonio: null,
      sesion_demonio: null,
      omitidas: v.omitidas,
      eventos: Object.fromEntries(
        [...v.porEvento].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      ),
    });
  };

  const barrer = (t: number, todo: boolean) => {
    for (const [k, v] of ventanas)
      if (todo || t - v.desde >= VENTANA_ANONIMAS_MS) {
        cerrarVentana(k, v, t);
        ventanas.delete(k);
      }
  };

  /** Si una línea sin persona de `ip` cabe en su ventana; si no, se cuenta. */
  const admitir = (ip: string | null, t: number, evento: string): boolean => {
    let clave = ip ?? "";
    let v = ventanas.get(clave);
    if (v !== undefined && t - v.desde >= VENTANA_ANONIMAS_MS) {
      cerrarVentana(clave, v, t);
      ventanas.delete(clave);
      v = undefined;
    }
    if (v === undefined) {
      if (ventanas.size >= MAX_DIRECCIONES) barrer(t, false);
      if (ventanas.size >= MAX_DIRECCIONES) {
        clave = "";
        v = ventanas.get(clave);
      }
    }
    if (v === undefined) {
      v = { desde: t, escritas: 0, omitidas: 0, porEvento: new Map() };
      ventanas.set(clave, v);
    }
    if (v.escritas >= ANONIMAS_POR_VENTANA) {
      v.omitidas++;
      v.porEvento.set(evento, (v.porEvento.get(evento) ?? 0) + 1);
      return false;
    }
    v.escritas++;
    return true;
  };

  return {
    get perdidas() {
      return perdidas;
    },
    anotar(e: Evento): void {
      try {
        const t = ahora();
        const q = e.quien ?? null;
        const ip = e.req === undefined || e.req === null ? null : ipDe(e.req, o.proxies);
        if (q === null && !admitir(ip, t, e.evento)) return;
        // Campo a campo, con nombre: lo que traiga el evento además no pasa.
        const linea: Record<string, unknown> = {
          ...base(e.evento, t),
          iss: q === null ? null : o.emisor,
          sub: q === null ? null : q.sub,
          nombre: q?.usuario === undefined ? null : q.usuario.slice(0, MAX_NOMBRE),
          sesion: e.sesion === undefined || e.sesion === null ? null : huellaSesion(e.sesion),
          kb: e.evento === "lectura" || e.evento === "acto" ? e.kb : null,
          objeto: e.evento === "lectura" || e.evento === "acto" ? e.objeto : null,
          resultado: e.resultado ?? null,
          estado: e.estado ?? null,
          ip,
          demonio:
            e.demonio === undefined || e.demonio === null
              ? null
              : e.demonio.contesto
                ? "contesto"
                : "sin_respuesta",
          sesion_demonio: e.demonio?.contesto === true ? e.demonio.sesion : null,
        };
        if (
          e.evento === "entrada_fallida" ||
          e.evento === "sesion_caducada" ||
          e.evento === "renovacion_fallida"
        )
          linea["motivo"] = e.motivo;
        if (e.evento === "lectura") linea["pagina"] = e.pagina;
        if (e.evento === "edicion_conexion") {
          linea["fase"] = e.fase;
          if (e.fase === "cerrada") linea["duracion_ms"] = Math.max(0, Math.round(e.duracionMs));
        }
        if (e.evento === "acto") {
          linea["acto"] = e.acto;
          linea["id_acto"] = e.idActo;
          linea["tipo"] = e.tipo ?? null;
        }
        escribirLinea(linea);
      } catch (err) {
        // Nada del registro sale de aquí: ni un evento raro tumba una petición.
        perdidas++;
        avisar(`registro: no se pudo anotar: ${claseDe(err)}`);
      }
    },
    repasar(todo = false): void {
      try {
        barrer(ahora(), todo);
        if (perdidas === avisadas) return;
        const nuevas = perdidas - avisadas;
        avisadas = perdidas;
        avisar(
          `registro: líneas perdidas: ${String(nuevas)} (${String(perdidas)} desde el arranque)`,
        );
      } catch {
        // Igual que anotar: nunca lanza.
      }
    },
  };
}
