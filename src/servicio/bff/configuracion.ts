// SPDX-License-Identifier: GPL-3.0-or-later
// La configuración del servidor en producción (docs/despliegue.org): solo de variables de entorno y
// de ficheros. El secreto del cliente OIDC, nunca en una variable ni en un argumento: en un fichero,
// cuya ruta da MAE_WEB_OIDC_SECRETO_FICHERO; se lee una vez, al arrancar.
//
// Una función pura (el entorno y cómo leer un fichero, a las opciones de crearServidor), para probarla
// sin arrancar nada. Todo se comprueba aquí, de una vez, y si algo falta o no vale, ninguna opción: la
// lista de lo que falla, cada línea con el nombre de su variable. Ningún mensaje repite un valor (tampoco
// el de una variable que no es secreta: alguien puede haber puesto el secreto donde no va) ni nada del
// contenido de un fichero.
import { closeSync, openSync, readSync } from "node:fs";
import { isIP } from "node:net";
import { isAbsolute } from "node:path";
import { TODAS } from "./pasarela.ts";
import { VERSION_DESARROLLO } from "./registro.ts";
import { RUTA_PROPIA, type OpcionesServidor } from "./servidor.ts";
import {
  MAPA_MAX_BYTES,
  MapaInvalido,
  leerMapaAntiguas,
  type MapaAntiguas,
} from "./rutas-antiguas.ts";
import { esKbId } from "../../comun/ids.ts";

/** Lo que lee de un fichero: como mucho `max` + 1 bytes (para ver si pasa del tope); lanza si no puede. */
export type LeerFichero = (ruta: string, max: number) => Buffer;

/**
 * El LeerFichero de verdad: como mucho `max` + 1 bytes de `ruta`. Un fichero que no es el que se espera
 * (uno enorme, /dev/zero) no se lee entero.
 */
export function leerConTope(ruta: string, max: number): Buffer {
  const fd = openSync(ruta, "r");
  try {
    const b = Buffer.alloc(max + 1);
    let n = 0;
    while (n < b.length) {
      const leidos = readSync(fd, b, n, b.length - n, null);
      if (leidos === 0) break;
      n += leidos;
    }
    return b.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

/** Dónde escucha: HTTP sin TLS, detrás del proxy (que pone TLS). */
export interface Escucha {
  direccion: string;
  puerto: number;
}

export interface Configuracion {
  opciones: OpcionesServidor;
  escucha: Escucha;
  /** El puerto interno (la salud y las métricas; interno.ts), si se pidió. */
  interno?: Escucha;
}

/** Las variables que se leen. Cualquier otra MAE_WEB_… es un error: una errata no se ignora. */
export const VARIABLES = {
  origen: "MAE_WEB_ORIGEN",
  emisor: "MAE_WEB_OIDC_EMISOR",
  cliente: "MAE_WEB_OIDC_CLIENTE",
  secreto: "MAE_WEB_OIDC_SECRETO_FICHERO",
  audiencia: "MAE_WEB_OIDC_AUDIENCIA",
  demonio: "MAE_WEB_DEMONIO",
  escucha: "MAE_WEB_ESCUCHA",
  puerto: "MAE_WEB_PUERTO",
  editor: "MAE_WEB_EDITOR",
  plazo: "MAE_WEB_PLAZO_DEMONIO_MS",
  maxSesiones: "MAE_WEB_MAX_SESIONES",
  maxEntradas: "MAE_WEB_MAX_ENTRADAS",
  registro: "MAE_WEB_REGISTRO",
  proxies: "MAE_WEB_PROXY_DE_CONFIANZA",
  version: "MAE_WEB_VERSION",
  inicio: "MAE_WEB_INICIO",
  kbPorOmision: "MAE_WEB_KB_POR_OMISION",
  kbsAntiguas: "MAE_WEB_KBS_ANTIGUAS",
  rutasAntiguas: "MAE_WEB_RUTAS_ANTIGUAS",
  firmar: "MAE_WEB_FIRMAR_KBS",
  contacto: "MAE_WEB_CONTACTO_ACCESO",
  esperaAlta: "MAE_WEB_ESPERA_ALTA_MIN",
  internoPuerto: "MAE_WEB_INTERNO_PUERTO",
  internoEscucha: "MAE_WEB_INTERNO_ESCUCHA",
  tokenMetricas: "MAE_WEB_METRICAS_TOKEN_FICHERO",
} as const;

/** La autoridad extra de Node (la del demonio, si no es de una pública): Node la lee al arrancar. */
export const CA_EXTRA = "NODE_EXTRA_CA_CERTS";

/**
 * Con "0" (y solo "0": así lo compara Node), Node no comprueba ningún certificado TLS. Los fetch del
 * servidor (lector.ts, interno.ts y el proveedor, oidc.ts) no lo fijan petición a petición como
 * alDemonio (guardas.ts): hasta que haya un único cliente de salida, dependen de que no se arranque así.
 */
export const TLS_APAGADO = "NODE_TLS_REJECT_UNAUTHORIZED";

/**
 * El secreto más corto que se admite: 32 caracteres. RFC 6749 §10.10 pide que adivinar una credencial
 * generada sea como mucho de 2^-128; 32 es lo menos con que un secreto al azar llega a 128 bits aun en
 * hexadecimal (4 bits por carácter), el alfabeto menos denso de los que dan los proveedores.
 */
export const SECRETO_MIN = 32;
/** Y el más largo (un fichero que no es el del secreto). */
export const SECRETO_MAX = 512;
/** Lo más que se lee del fichero de la autoridad (un paquete de varias, en PEM). */
export const CA_MAX = 1024 * 1024;

/**
 * Los topes de las opciones de crearServidor: no son los valores (esos, los de omisión de cada módulo),
 * sino lo que se admite, para que una errata (segundos por milisegundos, un cero de más) no arranque.
 * - El plazo del lector al demonio: 10 s por omisión (lector.ts); un saludo TLS al demonio cargado
 *   tardó 4,7 s (vite.config.ts), así que menos de 1 s es una errata, y más de 2 minutos, también.
 * - Las sesiones: 10 000 por omisión (sesiones.ts), cada una con sus tokens en memoria.
 * - Las entradas a medias: 1000 por omisión; cualquiera sin sesión puede empezar una.
 * - Los proxies de confianza delante (MAE_WEB_PROXY_DE_CONFIANZA): más de 10 saltos es una errata.
 * - Lo que la página de la clave espera el alta tras vincular (MAE_WEB_ESPERA_ALTA_MIN, en minutos:
 *   lo que tarda la sincronización de los grupos, con su margen): más de 4 horas es una errata.
 */
export const TOPES = {
  plazo: { min: 1_000, max: 120_000 },
  maxSesiones: { min: 1, max: 100_000 },
  maxEntradas: { min: 1, max: 100_000 },
  proxies: { min: 1, max: 10 },
  esperaAlta: { min: 1, max: 240 },
} as const;

/**
 * El buzón de MAE_WEB_CONTACTO_ACCESO: una dirección de correo sencilla, en ASCII (lo que va a un
 * enlace mailto: sin codificar nada: sin «%», comillas, espacios ni «?»), de 254 caracteres como mucho
 * (RFC 5321 §4.5.3.1.3).
 */
export const CORREO =
  /^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
const CORREO_MAX = 254;

/** La versión que se admite (un commit, una etiqueta): lo que va a cada línea del registro. */
const VERSION = /^[A-Za-z0-9._-]{1,64}$/;

/** La configuración no vale: la lista de lo que falla (sin ningún valor). */
export class ConfiguracionInvalida extends Error {
  readonly problemas: readonly string[];
  constructor(problemas: readonly string[]) {
    super(`la configuración no vale:\n${problemas.map((p) => `- ${p}`).join("\n")}`);
    this.name = "ConfiguracionInvalida";
    this.problemas = problemas;
  }
}

/**
 * Si es una de las que pone Kubernetes en cada pod cuando un servicio del mismo espacio se llama mae-web
 * (los «service links»): no son nuestras, y sin esto el servidor no arrancaría allí. Solo con su forma
 * exacta, nombre y valor: MAE_WEB_PORT=8080 (por MAE_WEB_PUERTO) sigue siendo una errata.
 *   MAE_WEB_SERVICE_HOST=10.0.0.1             MAE_WEB_SERVICE_PORT[_<NOMBRE>]=8080
 *   MAE_WEB_PORT=tcp://10.0.0.1:8080          MAE_WEB_PORT_8080_TCP=tcp://10.0.0.1:8080
 *   MAE_WEB_PORT_8080_TCP_PROTO=tcp           MAE_WEB_PORT_8080_TCP_PORT=8080
 *   MAE_WEB_PORT_8080_TCP_ADDR=10.0.0.1
 */
function enlaceDeServicio(k: string, v: string): boolean {
  const ip = (x: string) => isIP(x.startsWith("[") && x.endsWith("]") ? x.slice(1, -1) : x) !== 0;
  const direccion = (x: string, proto: string, puerto: string) => {
    const m = /^([a-z]+):\/\/(.+):([0-9]+)$/.exec(x);
    return m?.[1] === proto && ip(m[2] ?? "") && m[3] === puerto;
  };
  if (k === "MAE_WEB_SERVICE_HOST") return isIP(v) !== 0;
  if (/^MAE_WEB_SERVICE_PORT(?:_[A-Z0-9_]+)?$/.test(k)) return /^[1-9][0-9]{0,4}$/.test(v);
  if (k === "MAE_WEB_PORT") {
    const m = /^(tcp|udp|sctp):\/\/.+:([1-9][0-9]{0,4})$/.exec(v);
    return m !== null && direccion(v, m[1] ?? "", m[2] ?? "");
  }
  const m = /^MAE_WEB_PORT_([1-9][0-9]{0,4})_(TCP|UDP|SCTP)(?:_(PROTO|PORT|ADDR))?$/.exec(k);
  if (m === null) return false;
  const [, puerto = "", proto = ""] = m;
  const p = proto.toLowerCase();
  if (m[3] === undefined) return direccion(v, p, puerto);
  if (m[3] === "PROTO") return v === p;
  if (m[3] === "PORT") return v === puerto;
  return isIP(v) !== 0;
}
const CLIENTE = /^[A-Za-z0-9._-]{1,128}$/;
/** Visible, ASCII: sin espacios ni controles (comprobarConfiguracion, oidc.ts, tampoco los admite). */
const VISIBLE = /^[\x21-\x7e]+$/;
const NUMERO = /^[1-9][0-9]{0,8}$/;
const PEM = "-----BEGIN CERTIFICATE-----";

function url(v: string): URL | null {
  try {
    return new URL(v);
  } catch {
    return null;
  }
}

/**
 * Un nombre que acaba en punto («servidor.example.») es el mismo sitio para el DNS, pero otro origen
 * para el navegador y otra cadena para quien compara el emisor o la audiencia: no se admite.
 */
const conPuntoFinal = (u: URL) => u.hostname.endsWith(".");

/** Un origen https exacto: esquema y nombre (y puerto, si no es el 443), sin barra final. */
function origenHttps(v: string): boolean {
  const u = url(v);
  return u !== null && u.protocol === "https:" && u.origin === v && !conPuntoFinal(u);
}

/**
 * Una URL https absoluta, sin usuario, contraseña ni fragmento (el emisor, la audiencia), y exacta: tal
 * como la escribe el analizador de URL (ni espacios, ni saltos de línea, ni mayúsculas en el nombre, ni
 * «\»). El proveedor y el demonio comparan estas cadenas byte a byte con las del token. Sin ruta, también
 * sin la barra («https://mae.example», la forma de un canonical_resource_uri).
 */
function urlHttps(v: string, conConsulta: boolean): boolean {
  const u = url(v);
  return (
    u !== null &&
    (u.href === v || u.href === `${v}/`) &&
    !conPuntoFinal(u) &&
    u.protocol === "https:" &&
    u.username === "" &&
    u.password === "" &&
    u.hash === "" &&
    !v.includes("#") &&
    // «https://x/?» tiene search "" pero no es la URL sin consulta.
    (conConsulta || (u.search === "" && !v.includes("?")))
  );
}

/**
 * Un secreto de un fichero (el del cliente OIDC, el token de /metricas): su contenido sin el salto de
 * línea final (el de un editor de texto o de `echo`); nada más se quita. null si no es uno válido: de
 * SECRETO_MIN a SECRETO_MAX caracteres ASCII visibles.
 */
function secretoDelFichero(b: Buffer): string | null {
  let s = b.toString("latin1");
  if (s.endsWith("\r\n")) s = s.slice(0, -2);
  else if (s.endsWith("\n")) s = s.slice(0, -1);
  if (s.length < SECRETO_MIN || s.length > SECRETO_MAX || !VISIBLE.test(s)) return null;
  return s;
}

/** El código de un error de E/S (ENOENT, EACCES…), o nada. */
function codigo(e: unknown): string {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === "string" && /^E[A-Z]{1,20}$/.test(c) ? ` (${c})` : "";
}

/**
 * Las opciones del servidor, de `env` y de los ficheros que nombra. Lanza ConfiguracionInvalida con
 * todo lo que falla. No escribe nada en el registro.
 */
export function leerConfiguracion(
  env: Readonly<Record<string, string | undefined>>,
  leer: LeerFichero,
): Configuracion {
  const problemas: string[] = [];
  const V = VARIABLES;
  const conocidas = new Set<string>(Object.values(V));
  for (const k of Object.keys(env).sort())
    if (k.startsWith("MAE_WEB_") && !conocidas.has(k) && !enlaceDeServicio(k, env[k] ?? ""))
      problemas.push(`${k}: no es una variable del servidor (¿una errata?)`);

  /** Una variable obligatoria: su valor, o null (y el problema apuntado). */
  const obligatoria = (k: string): string | null => {
    const v = env[k];
    if (v === undefined || v === "") {
      problemas.push(`${k}: falta`);
      return null;
    }
    return v;
  };
  /** Una opcional: undefined si no está; vacía es un error (para no tenerla, se quita). */
  const opcional = (k: string): string | undefined => {
    const v = env[k];
    if (v === "") problemas.push(`${k}: está vacía (para no darla, quítala)`);
    return v === "" ? undefined : v;
  };
  const entero = (k: string, tope: { min: number; max: number }): number | undefined => {
    const v = opcional(k);
    if (v === undefined) return undefined;
    const n = NUMERO.test(v) ? Number(v) : NaN;
    if (!(n >= tope.min && n <= tope.max)) {
      problemas.push(
        `${k}: tiene que ser un entero entre ${String(tope.min)} y ${String(tope.max)}`,
      );
      return undefined;
    }
    return n;
  };

  const origen = obligatoria(V.origen);
  if (origen !== null && !origenHttps(origen))
    problemas.push(
      `${V.origen}: tiene que ser un origen https exacto (https://nombre: en minúsculas, sin ruta ni barra ni punto final)`,
    );

  const emisor = obligatoria(V.emisor);
  if (emisor !== null && !urlHttps(emisor, false))
    problemas.push(
      `${V.emisor}: tiene que ser una URL https exacta: sin espacios, el nombre en minúsculas y sin punto final, sin usuario, consulta ni fragmento`,
    );

  const cliente = obligatoria(V.cliente);
  if (cliente !== null && !CLIENTE.test(cliente))
    problemas.push(`${V.cliente}: de 1 a 128 caracteres, solo letras, cifras, «.», «_» y «-»`);

  const audiencia = obligatoria(V.audiencia);
  if (audiencia !== null && !urlHttps(audiencia, true))
    problemas.push(
      `${V.audiencia}: tiene que ser una URL https exacta: sin espacios, el nombre en minúsculas y sin punto final, sin usuario ni fragmento`,
    );
  // Que no sea el client_id ya lo da esto: un client_id no lleva «:» ni «/».

  const demonio = obligatoria(V.demonio);
  if (demonio !== null && !origenHttps(demonio))
    problemas.push(
      `${V.demonio}: tiene que ser un origen https exacto (en minúsculas, sin ruta ni barra ni punto final)`,
    );

  const direccion = obligatoria(V.escucha);
  if (direccion !== null && isIP(direccion) === 0)
    problemas.push(`${V.escucha}: tiene que ser una dirección IP (0.0.0.0, ::, 127.0.0.1…)`);

  const textoPuerto = obligatoria(V.puerto);
  const puerto = textoPuerto !== null && NUMERO.test(textoPuerto) ? Number(textoPuerto) : NaN;
  if (textoPuerto !== null && !(puerto >= 1 && puerto <= 65535))
    problemas.push(`${V.puerto}: tiene que ser un entero entre 1 y 65535`);

  const construccion = opcional(V.editor);
  if (construccion !== undefined && !isAbsolute(construccion))
    problemas.push(`${V.editor}: tiene que ser una ruta absoluta (la carpeta de la construcción)`);

  // Las KB en las que el editor firma cada edición (ADR-0017, enmienda del 2026-11-21): kb-id
  // separados por comas, o «*»: en todas (lo que pide un demonio con require_signed_content_ops, que
  // vale para todas sus KB: una KB creada después de escribir la lista no queda sin firmar). Solo con
  // el editor; sin la variable, en ninguna.
  const textoFirmar = opcional(V.firmar);
  const todas = textoFirmar?.trim() === "*";
  const firmar =
    textoFirmar === undefined || todas ? [] : textoFirmar.split(",").map((k) => k.trim());
  if (textoFirmar !== undefined) {
    if (!todas && (firmar.some((k) => !esKbId(k)) || new Set(firmar).size !== firmar.length))
      problemas.push(
        `${V.firmar}: «*» (todas), o kb-id distintos, separados por comas (minúsculas, cifras y «-»)`,
      );
    if (construccion === undefined) problemas.push(`${V.firmar}: solo con ${V.editor}`);
  }

  const plazoMs = entero(V.plazo, TOPES.plazo);
  const esperaAltaMin = entero(V.esperaAlta, TOPES.esperaAlta);
  const maxSesiones = entero(V.maxSesiones, TOPES.maxSesiones);
  const maxEntradas = entero(V.maxEntradas, TOPES.maxEntradas);

  // El registro de actividad (registro.ts): encendido salvo que se apague con 0.
  const registro = opcional(V.registro);
  if (registro !== undefined && registro !== "0" && registro !== "1")
    problemas.push(`${V.registro}: tiene que ser 1 (encendido, el de omisión) o 0 (apagado)`);
  const proxies = entero(V.proxies, TOPES.proxies) ?? 0;
  const version = opcional(V.version) ?? VERSION_DESARROLLO;
  // Adónde va la persona al entrar: una ruta de este mismo servidor (la portada de una KB del lector,
  // p. ej. /kb/<kb-id>/). Sin ella, /_/ (la sesión). Nunca otro origen: ni «//» ni «/\\».
  const inicio = opcional(V.inicio);
  if (inicio !== undefined && !RUTA_PROPIA.test(inicio))
    problemas.push(
      `${V.inicio}: una ruta de este servidor (empieza por «/», sin «//» ni espacios)`,
    );
  // Las direcciones del sitio de antes (antiguas.ts): la KB de /<id> y de
  // /tags/…, y las de /<kb>/<id> (kb-id distintos, separados por comas). Sin ninguna, ninguna 301.
  const kbPorOmision = opcional(V.kbPorOmision);
  if (kbPorOmision !== undefined && !esKbId(kbPorOmision))
    problemas.push(`${V.kbPorOmision}: un kb-id (minúsculas, cifras y «-»)`);
  const textoAntiguas = opcional(V.kbsAntiguas);
  const kbsAntiguas =
    textoAntiguas === undefined ? [] : textoAntiguas.split(",").map((k) => k.trim());
  if (
    textoAntiguas !== undefined &&
    (kbsAntiguas.some((k) => !esKbId(k)) || new Set(kbsAntiguas).size !== kbsAntiguas.length)
  )
    problemas.push(
      `${V.kbsAntiguas}: kb-id distintos, separados por comas (minúsculas, cifras y «-»)`,
    );
  // Y el mapa de las rutas por nombre (rutas-antiguas.ts): un fichero; si no vale, no se arranca.
  const rutaMapa = opcional(V.rutasAntiguas);
  let mapa: MapaAntiguas | undefined;
  if (rutaMapa !== undefined) {
    if (!isAbsolute(rutaMapa))
      problemas.push(`${V.rutasAntiguas}: tiene que ser una ruta absoluta (el fichero del mapa)`);
    else
      try {
        const b = leer(rutaMapa, MAPA_MAX_BYTES);
        if (b.length > MAPA_MAX_BYTES)
          problemas.push(`${V.rutasAntiguas}: más de ${String(MAPA_MAX_BYTES)} bytes`);
        else mapa = leerMapaAntiguas(new TextDecoder("utf-8", { fatal: true }).decode(b));
      } catch (e) {
        // Sus problemas nombran rutas y claves del fichero: a la línea, solo la clase y cuántos.
        if (e instanceof MapaInvalido)
          problemas.push(
            `${V.rutasAntiguas}: el mapa no vale (${e.name}, ${String(e.problemas.length)} problema(s)); ` +
              "el detalle, con comprobar-rutas-antiguas.ts",
          );
        else if (e instanceof TypeError)
          problemas.push(`${V.rutasAntiguas}: el fichero no es UTF-8`);
        else problemas.push(`${V.rutasAntiguas}: no se puede leer el fichero${codigo(e)}`);
      }
  }
  // A quién escribir si no se puede abrir una página con la clave ya vinculada (lector.ts): un buzón.
  const contacto = opcional(V.contacto);
  if (contacto !== undefined && (contacto.length > CORREO_MAX || !CORREO.test(contacto)))
    problemas.push(`${V.contacto}: una dirección de correo (un buzón: nombre@dominio, en ASCII)`);
  if (!VERSION.test(version))
    problemas.push(`${V.version}: de 1 a 64 caracteres, solo letras, cifras, «.», «_» y «-»`);

  // El secreto: el contenido del fichero, sin el salto de línea final (el de un editor de texto o de
  // `echo`); nada más se quita. Ningún mensaje dice nada de él.
  let secreto: string | null = null;
  const rutaSecreto = obligatoria(V.secreto);
  if (rutaSecreto !== null && !isAbsolute(rutaSecreto))
    problemas.push(`${V.secreto}: tiene que ser una ruta absoluta`);
  else if (rutaSecreto !== null) {
    let b: Buffer | null = null;
    try {
      b = leer(rutaSecreto, SECRETO_MAX + 2);
    } catch (e) {
      problemas.push(`${V.secreto}: no se puede leer el fichero${codigo(e)}`);
    }
    if (b !== null) {
      const s = secretoDelFichero(b);
      if (s === null)
        problemas.push(
          `${V.secreto}: el fichero no tiene un secreto válido (de ${String(SECRETO_MIN)} a ` +
            `${String(SECRETO_MAX)} caracteres ASCII visibles, y como mucho un salto de línea al final)`,
        );
      else secreto = s;
    }
  }

  // El puerto interno (interno.ts): la salud y las métricas, para quien vigila producción, en un
  // puerto que el proxy no publica. Sin MAE_WEB_INTERNO_PUERTO, no hay (la imagen lo pone).
  const textoInterno = opcional(V.internoPuerto);
  const puertoInterno =
    textoInterno !== undefined && NUMERO.test(textoInterno) ? Number(textoInterno) : NaN;
  if (textoInterno !== undefined && !(puertoInterno >= 1 && puertoInterno <= 65535))
    problemas.push(`${V.internoPuerto}: tiene que ser un entero entre 1 y 65535`);
  else if (textoInterno !== undefined && puertoInterno === puerto)
    problemas.push(
      `${V.internoPuerto}: tiene que ser otro que ${V.puerto} (las métricas no van al puerto público)`,
    );
  const direccionInterna = opcional(V.internoEscucha);
  if (direccionInterna !== undefined && isIP(direccionInterna) === 0)
    problemas.push(`${V.internoEscucha}: tiene que ser una dirección IP (0.0.0.0, ::, 127.0.0.1…)`);
  if (direccionInterna !== undefined && textoInterno === undefined)
    problemas.push(`${V.internoEscucha}: solo con ${V.internoPuerto}`);
  // El token de /metricas: como el secreto del cliente, solo en un fichero.
  let tokenMetricas: string | undefined;
  const rutaToken = opcional(V.tokenMetricas);
  if (rutaToken !== undefined) {
    if (textoInterno === undefined)
      problemas.push(`${V.tokenMetricas}: solo con ${V.internoPuerto}`);
    if (!isAbsolute(rutaToken))
      problemas.push(`${V.tokenMetricas}: tiene que ser una ruta absoluta`);
    else {
      let b: Buffer | null = null;
      try {
        b = leer(rutaToken, SECRETO_MAX + 2);
      } catch (e) {
        problemas.push(`${V.tokenMetricas}: no se puede leer el fichero${codigo(e)}`);
      }
      if (b !== null) {
        const s = secretoDelFichero(b);
        if (s === null)
          problemas.push(
            `${V.tokenMetricas}: el fichero no tiene un token válido (de ${String(SECRETO_MIN)} a ` +
              `${String(SECRETO_MAX)} caracteres ASCII visibles, y como mucho un salto de línea al final)`,
          );
        else tokenMetricas = s;
      }
    }
  }

  if (env[TLS_APAGADO] === "0")
    problemas.push(
      `${TLS_APAGADO}: con 0, Node no comprueba los certificados TLS; quítala del entorno`,
    );

  // La autoridad del demonio, si no es de una pública: Node la lee al arrancar, pero si no puede, solo
  // avisa y sigue sin ella. Aquí, si no se puede leer o no tiene un certificado, no se arranca.
  const ca = env[CA_EXTRA];
  if (ca !== undefined) {
    if (ca === "" || !isAbsolute(ca))
      problemas.push(`${CA_EXTRA}: tiene que ser una ruta absoluta (o no estar)`);
    else
      try {
        const b = leer(ca, CA_MAX);
        if (b.length > CA_MAX || !b.toString("latin1").includes(PEM))
          problemas.push(`${CA_EXTRA}: el fichero no tiene un certificado en PEM`);
      } catch (e) {
        problemas.push(`${CA_EXTRA}: no se puede leer el fichero${codigo(e)}`);
      }
  }

  if (
    problemas.length > 0 ||
    origen === null ||
    emisor === null ||
    cliente === null ||
    audiencia === null ||
    demonio === null ||
    direccion === null ||
    secreto === null
  )
    throw new ConfiguracionInvalida(problemas);

  const opciones: OpcionesServidor = {
    demonio: new URL(demonio),
    origen,
    sesiones: {
      oidc: {
        emisor,
        cliente,
        audienciaDemonio: audiencia,
        vuelta: `${origen}/_/vuelta`,
        secreto,
        reutilizarAcceso: true,
      },
      ...(maxSesiones === undefined ? {} : { maxSesiones }),
      ...(maxEntradas === undefined ? {} : { maxEntradas }),
    },
    ...(plazoMs === undefined ? {} : { plazoMs }),
    // El editor, solo desde el propio origen: sus páginas las sirve este mismo servidor.
    ...(construccion === undefined
      ? {}
      : {
          editor: {
            origenes: [origen],
            construccion,
            ...(todas ? { firmar: TODAS } : firmar.length > 0 ? { firmar } : {}),
          },
        }),
    ...(registro === "0" ? {} : { registro: { version, proxies } }),
    ...(inicio === undefined ? {} : { inicio }),
    ...(kbPorOmision === undefined && kbsAntiguas.length === 0 && mapa === undefined
      ? {}
      : {
          antiguas: {
            ...(kbPorOmision === undefined ? {} : { porOmision: kbPorOmision }),
            kbs: kbsAntiguas,
            ...(mapa === undefined ? {} : { mapa }),
          },
        }),
    ...(contacto === undefined ? {} : { contactoAcceso: contacto }),
    ...(esperaAltaMin === undefined ? {} : { esperaAltaMin }),
    ...(textoInterno === undefined
      ? {}
      : { interno: { version, ...(tokenMetricas === undefined ? {} : { token: tokenMetricas }) } }),
  };
  return {
    opciones,
    escucha: { direccion, puerto },
    ...(textoInterno === undefined
      ? {}
      : { interno: { direccion: direccionInterna ?? direccion, puerto: puertoInterno } }),
  };
}

/** La línea del registro al arrancar: nada secreto (ni el secreto ni dónde está). */
export function resumen(c: Configuracion): string {
  const o = c.opciones;
  const dir = c.escucha.direccion.includes(":") ? `[${c.escucha.direccion}]` : c.escucha.direccion;
  return (
    `servidor: http://${dir}:${String(c.escucha.puerto)} para ${o.origen}; ` +
    `demonio ${o.demonio.origin}; emisor ${o.sesiones.oidc.emisor}; ` +
    `editor ${o.editor === undefined ? "no" : "sí"}; ` +
    `firma en ${o.editor?.firmar === undefined ? "ninguna KB" : o.editor.firmar === TODAS ? "todas las KB" : o.editor.firmar.join(", ")}; ` +
    `registro de actividad ${o.registro === undefined ? "no" : "sí"}; ` +
    `interno ${
      c.interno === undefined
        ? "no"
        : `http://${c.interno.direccion.includes(":") ? `[${c.interno.direccion}]` : c.interno.direccion}:${String(c.interno.puerto)} (métricas ${o.interno?.token === undefined ? "sin" : "con"} token)`
    }`
  );
}
