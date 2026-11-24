// SPDX-License-Identifier: GPL-3.0-or-later
// La clave de miembro en la página de la clave (ADR-0017): generarla, vincularla a la cuenta del
// proveedor por prueba de posesión, guardar su copia cifrada y olvidarla. Sin DOM: la página
// (clave-vista.ts) pinta lo que esto dice.
//
// - La clave vive solo aquí, en la memoria de esta página: en una instancia de mae-crypto propia, que
//   nace con la clave y se retira (dispose: su memoria entera a cero) al olvidarla. Nunca se escribe
//   en localStorage, sessionStorage, IndexedDB, cookies ni ningún otro almacén, y su semilla nunca sale
//   del módulo (no se llama a exportSeed ni a importSeed): solo cifrada, en la copia (backupSeal).
// - El reto se firma con lo que dice esta página, nunca con lo que dice el reto: la audiencia, el
//   canonical_resource_uri del demonio de la configuración; el emisor y el sujeto, los de la sesión
//   del SharedWorker. mae-crypto se niega a firmar un reto que no los nombra byte a byte.
// - La copia: el sobre v1 de mae-crypto (argon2id, XChaCha20-Poly1305, la huella en los datos
//   asociados), con una frase de al menos MINIMO_FRASE caracteres, y confirmada.
// - Los errores, por su código: nunca el texto de un error, que podría llevar cualquier cosa.
// - Olvidar no espera a nada: cancela lo que esté en curso (vincular, que puede colgarse). Y la clave
//   se olvida sola en cada salida de la página y tras INACTIVIDAD_MS sin actividad (vigilarSalidas).
//   Olvidar no falla: si forget o dispose fallan, la clave ya no está en el módulo igual, y se dice.
// - Una vinculación que se presentó y no tuvo respuesta (cancelada al olvidar, o sin respuesta a
//   tiempo) pudo hacerse: la vista lo dice (vinculacionIncierta), y la página también.
import { MaeCryptoError, type KeyInfo, type MaeCrypto } from "mae-crypto";
import type { ConfiguracionIdentidad } from "./identidad.ts";
import {
  ErrorDelDemonio,
  SinRespuesta,
  type CuerpoVincular,
  type RetoDeLaSesion,
  type Vinculacion,
} from "./sesion.ts";

/**
 * Lo mínimo de una frase de la copia, en caracteres (tras NFC). Lo decidido con MAE (ADR-0017): el
 * mismo suelo que el de mae-crypto (passphrase-weak), que una prueba compara con el del módulo.
 */
export const MINIMO_FRASE = 12;

/**
 * La audiencia que se firma: el canonical_resource_uri del demonio, de la configuración de la
 * aplicación (la misma que el SharedWorker exige en «aud» del token de identidad). Sin OIDC, ninguna.
 */
export function audienciaDe(c: ConfiguracionIdentidad): string | undefined {
  return c.tipo === "oidc" ? c.audienciaDemonio : undefined;
}

/** Lo que se usa de mae-crypto (las pruebas ponen lo suyo). */
export type Cripto = Pick<
  MaeCrypto,
  "generate" | "signChallenge" | "backupSeal" | "backupOpen" | "backupParams" | "forget" | "dispose"
>;

/**
 * El SharedWorker, para la vinculación (ClienteSesion de sesion.ts). `senal` cancela la petición: al
 * olvidar la clave mientras se vincula.
 */
export interface Vinculador {
  reto(huella: string, senal?: AbortSignal): Promise<RetoDeLaSesion>;
  vincular(cuerpo: CuerpoVincular, senal?: AbortSignal): Promise<Vinculacion>;
}

export const HUELLA = /^SHA256:[A-Za-z0-9+/]{43}$/;
const ETIQUETA = /^[A-Za-z0-9._-]{1,64}$/;
const CLAVE_PUBLICA = /^[A-Za-z0-9+/]{43}=$/;

/** La forma pública de MAE: «mae-ed25519 <base64 de los 32 bytes> <etiqueta>». */
export function formaPublica(publica: string, etiqueta: string): string {
  if (!CLAVE_PUBLICA.test(publica)) throw new Error("no es una clave pública Ed25519");
  if (!ETIQUETA.test(etiqueta)) throw new Error("etiqueta no válida");
  return `mae-ed25519 ${publica} ${etiqueta}`;
}

/** Si la etiqueta vale (letras, cifras, punto, guion y guion bajo; de 1 a 64). */
export function etiquetaValida(e: string): boolean {
  return ETIQUETA.test(e);
}

/** Los caracteres de una frase como los cuenta mae-crypto (backup.rs): tras normalizarla a NFC. */
export function caracteres(frase: string): number {
  // Por puntos de código (los «chars» de Rust: lo que cuenta mae-crypto), no por unidades UTF-16.
  return Array.from(frase.normalize("NFC")).length;
}

/** Por qué no vale la frase de una copia nueva, o undefined si vale. */
export function problemaDeFrase(frase: string, confirmacion: string): string | undefined {
  if (caracteres(frase) < MINIMO_FRASE) {
    return `La frase tiene que tener al menos ${String(MINIMO_FRASE)} caracteres.`;
  }
  if (frase !== confirmacion) return "Las dos frases no coinciden.";
  return undefined;
}

/** Un fallo de esta página, con un mensaje para quien la usa (nunca un secreto). */
export class FalloDeClave extends Error {
  override readonly name = "FalloDeClave";
}

/** Lo que se dice cuando una vinculación pudo hacerse sin que se supiera. */
export const SI_SE_VINCULO =
  "si la vinculación llegó a hacerse, un administrador tiene que desvincularla";

/** Si la respuesta de la vinculación dice con certeza que el demonio no vinculó: una negativa 4xx. */
function negativaCierta(e: unknown): boolean {
  return e instanceof ErrorDelDemonio && e.estado >= 400 && e.estado < 500;
}

const MENSAJES_CRIPTO: Partial<Record<string, string>> = {
  "passphrase-weak": `La frase tiene que tener al menos ${String(MINIMO_FRASE)} caracteres.`,
  open: "La frase no abre esta copia, o la copia está alterada.",
  "fingerprint-mismatch":
    "La clave de la copia no es la que dice su cabecera: la copia está alterada.",
  "not-an-envelope": "El fichero no es una copia de una clave de MAE.",
  "unknown-version": "La copia es de una versión que esta página no sabe abrir.",
  "unknown-kdf": "La copia usa una derivación de la frase que esta página no sabe abrir.",
  "kdf-params": "Los parámetros de la copia no son admisibles.",
  "too-long": "El fichero es demasiado grande para ser una copia de una clave.",
  "other-audience": "El reto es para otro demonio que el de esta aplicación: no se firma.",
  "other-issuer": "El reto es para otro proveedor de identidad que el de tu sesión: no se firma.",
  "other-subject": "El reto es para otra cuenta que la de tu sesión: no se firma.",
  "other-key": "El reto es para otra clave: no se firma.",
  expired: "El reto caducó. Vuelve a vincular.",
  "expiry-too-far": "El reto dura más de lo admisible: no se firma.",
  "not-a-challenge": "El demonio no dio un reto válido: no se firma.",
  "wrong-domain": "El demonio no dio un reto de vinculación: no se firma.",
  "empty-field": "El reto tiene un campo vacío: no se firma.",
  "no-entropy": "Este navegador no da azar seguro: no se puede crear una clave.",
};

const MENSAJES_DEMONIO: Partial<Record<string, string>> = {
  identity_not_bound: "Tu cuenta no está vinculada a una clave de MAE.",
  binding_conflict: "Ya hay una vinculación: la tiene que quitar un administrador antes.",
  challenge_invalid: "El reto ya no vale (caducó o ya se usó). Vuelve a vincular.",
  challenge_mismatch:
    "El reto se dio para otra cuenta u otro demonio (audiencia): el demonio no lo acepta.",
  proof_invalid: "El demonio no aceptó la firma de la clave.",
  too_many_challenges: "Hay demasiados retos sin usar. Espera unos minutos y vuelve a probar.",
  group_required: "Tu cuenta no está en el grupo que admite el demonio.",
  invalid_token: "El demonio no aceptó el token de tu sesión. Vuelve a entrar.",
  issuer_not_supported: "El demonio no admite vincular con esta sesión.",
  binding_unavailable: "Este demonio no tiene la vinculación encendida.",
  temporarily_unavailable: "El demonio no pudo guardar la vinculación. Vuelve a probar.",
  invalid_request: "El demonio no entendió la petición.",
};

/** Un fallo al olvidar, a la consola por su código (mae-crypto) o su nombre: nunca por su texto. */
function avisarDeFallo(que: string, e: unknown): void {
  const cual = e instanceof MaeCryptoError ? e.code : e instanceof Error ? e.name : typeof e;
  console.error(`La clave: ${que} falló al olvidarla (${cual}).`);
}

/**
 * El mensaje para quien usa la página. Solo por el código del error (mae-crypto) o por el tipo y el
 * estado (el demonio): nunca el texto del error, que podría llevar un secreto.
 */
export function mensajeDeError(e: unknown): string {
  if (e instanceof FalloDeClave) return e.message;
  if (e instanceof SinRespuesta) {
    return "La sesión o el demonio no contestaron a tiempo. Vuelve a probar.";
  }
  if (e instanceof MaeCryptoError) {
    return MENSAJES_CRIPTO[e.code] ?? `mae-crypto no pudo hacerlo (${e.code}).`;
  }
  if (e instanceof ErrorDelDemonio) {
    const base =
      e.tipo === undefined
        ? undefined
        : e.tipo === "binding_conflict" && e.campo === "subject"
          ? "Tu cuenta ya está vinculada a otra clave: la tiene que desvincular un administrador antes."
          : e.tipo === "binding_conflict" && e.campo === "fingerprint"
            ? "Esta clave ya está vinculada a otra cuenta."
            : MENSAJES_DEMONIO[e.tipo];
    const codigo = `${String(e.estado)}${e.tipo === undefined ? "" : ` ${e.tipo}`}`;
    return `${base ?? "El demonio no lo aceptó."} (${codigo})`;
  }
  return `No se pudo hacer (${e instanceof Error ? e.name : typeof e}).`;
}

export type Origen = "generada" | "abierta";

/** Lo que la página enseña de la clave que tiene: nada secreto. */
export interface VistaDeClave {
  huella: string;
  publica: string;
  etiqueta: string;
  origen: Origen;
  /** La copia se descargó (en esta página) o la clave salió de una copia. */
  copiaHecha: boolean;
  /** Quien la usa confirmó que guardó la copia (o la clave salió de una). */
  guardada: boolean;
  vinculada?: Vinculacion;
  /**
   * La prueba se presentó y no se supo si el demonio vinculó (no contestó a tiempo, o se canceló al
   * olvidar la clave): la vinculación pudo hacerse.
   */
  vinculacionIncierta?: boolean;
}

interface Tenida {
  cripto: Cripto;
  info: KeyInfo;
  vista: VistaDeClave;
}

/** Una copia lista para descargar. */
export interface Copia {
  nombre: string;
  texto: string;
}

/**
 * La clave de esta página, en memoria. `crear` da una instancia nueva de mae-crypto para cada clave;
 * `audiencia`, el canonical_resource_uri del demonio (la configuración de la aplicación: la audiencia
 * del demonio de OIDC), o undefined sin OIDC (no se vincula).
 */
export class ClaveEnMemoria {
  private readonly crear: () => Promise<Cripto>;
  private readonly audiencia: string | undefined;
  private tenida: Tenida | undefined;
  /** La operación en curso (generar, vincular, guardar, abrir), una a la vez; olvidar no la espera. */
  private enCurso: AbortController | undefined;
  /** Sube con cada olvido: lo que estaba en curso ya no deja ninguna clave. */
  private epoca = 0;

  constructor(crear: () => Promise<Cripto>, audiencia: string | undefined) {
    if (audiencia === "") throw new Error("la audiencia del demonio está vacía");
    this.crear = crear;
    this.audiencia = audiencia;
  }

  get vista(): VistaDeClave | undefined {
    const v = this.tenida?.vista;
    return v === undefined ? undefined : { ...v };
  }

  private async turno<T>(f: (senal: AbortSignal) => Promise<T> | T): Promise<T> {
    if (this.enCurso !== undefined) {
      throw new FalloDeClave("Espera a que acabe lo que está en curso.");
    }
    const yo = new AbortController();
    this.enCurso = yo;
    try {
      return await f(yo.signal);
    } finally {
      if (this.enCurso === yo) this.enCurso = undefined;
    }
  }

  private tiene(): Tenida {
    const t = this.tenida;
    if (t === undefined) throw new FalloDeClave("No hay ninguna clave en esta página.");
    return t;
  }

  private libre(): void {
    if (this.tenida !== undefined) {
      throw new FalloDeClave("Ya hay una clave en esta página: olvídala antes.");
    }
  }

  /**
   * Una instancia nueva de mae-crypto para `f`, que es de aquí hasta que `f` la deja en `tenida`: si
   * `f` falla, o la clave se olvidó mientras se creaba, se retira.
   */
  private async conInstancia<T>(f: (cripto: Cripto) => T): Promise<T> {
    const epoca = this.epoca;
    const cripto = await this.crear();
    try {
      if (this.epoca !== epoca) throw new FalloDeClave("Se olvidó la clave mientras se creaba.");
      return f(cripto);
    } finally {
      if (this.tenida?.cripto !== cripto) cripto.dispose();
    }
  }

  /** Una clave nueva, de la entropía del navegador. */
  generar(etiqueta: string): Promise<VistaDeClave> {
    return this.turno(() => {
      this.libre();
      if (!etiquetaValida(etiqueta)) {
        throw new FalloDeClave(
          "La etiqueta lleva de 1 a 64 letras sin acentos, cifras, puntos o guiones.",
        );
      }
      return this.conInstancia((cripto) => {
        const info = cripto.generate();
        const vista: VistaDeClave = {
          huella: info.fingerprint,
          publica: formaPublica(info.public_key, etiqueta),
          etiqueta,
          origen: "generada",
          copiaHecha: false,
          guardada: false,
        };
        this.tenida = { cripto, info, vista };
        return { ...vista };
      });
    });
  }

  /**
   * Vincula la clave a la cuenta de la sesión: pide el reto, lo firma con la audiencia de la
   * configuración y el emisor y el sujeto de la sesión (nunca los del reto), y presenta la prueba.
   * Olvidar la clave mientras tanto cancela las peticiones.
   */
  vincular(v: Vinculador): Promise<Vinculacion> {
    return this.turno(async (senal) => {
      const t = this.tiene();
      const r0 = await v.reto(t.info.fingerprint, senal);
      // La de la configuración (OIDC) o la de la sesión del servidor (/_/yo, por el SharedWorker): la
      // de la aplicación, nunca la del reto del demonio.
      const audiencia = this.audiencia ?? r0.aud;
      if (audiencia === undefined || audiencia === "") {
        throw new FalloDeClave("Vincular necesita la entrada con tu cuenta (OIDC).");
      }
      const r = r0;
      if (this.tenida !== t) throw new FalloDeClave("La clave cambió mientras se vinculaba.");
      const firmado = t.cripto.signChallenge({
        key: t.info.key,
        issuer: r.iss,
        subject: r.sub,
        audience: audiencia,
        challenge: r.reto,
      });
      // La prueba es la de este reto y de esta clave.
      if (firmado.body.challenge_id !== r.id || firmado.body.public_key !== t.info.public_key) {
        throw new FalloDeClave("La prueba firmada no es la de este reto: no se presenta.");
      }
      // Desde aquí la vinculación pudo hacerse, hasta que el demonio diga que sí o que no.
      const incierta = t.vista.vinculacionIncierta === true;
      t.vista.vinculacionIncierta = true;
      let hecha: Vinculacion;
      try {
        hecha = await v.vincular(firmado.body, senal);
      } catch (e) {
        if (negativaCierta(e)) t.vista.vinculacionIncierta = incierta;
        if (e instanceof SinRespuesta) {
          throw new FalloDeClave(
            `La sesión o el demonio no contestaron a tiempo: no se sabe si la clave se vinculó. Vuelve a probar; ${SI_SE_VINCULO} antes de vincular otra clave.`,
          );
        }
        throw e;
      }
      if (this.tenida !== t) throw new FalloDeClave("La clave se olvidó mientras se vinculaba.");
      if (hecha.principal !== t.info.fingerprint) {
        throw new FalloDeClave("El demonio vinculó otra huella que la de esta clave.");
      }
      t.vista.vinculada = hecha;
      t.vista.vinculacionIncierta = false;
      return { ...hecha };
    });
  }

  /** La copia cifrada de la clave (el sobre v1), con la frase confirmada. */
  guardar(frase: string, confirmacion: string): Promise<Copia> {
    return this.turno(() => {
      const t = this.tiene();
      const problema = problemaDeFrase(frase, confirmacion);
      if (problema !== undefined) throw new FalloDeClave(problema);
      const texto = t.cripto.backupSeal({ key: t.info.key, passphrase: frase });
      t.vista.copiaHecha = true;
      return { nombre: `clave-mae-${t.vista.etiqueta}.json`, texto };
    });
  }

  /** Quien la usa confirma que guardó la copia: solo después de descargarla. */
  confirmarGuardada(): void {
    const t = this.tiene();
    if (!t.vista.copiaHecha) throw new FalloDeClave("Descarga antes la copia.");
    t.vista.guardada = true;
  }

  /**
   * Olvida la clave cuando lo pide quien la usa: una generada aquí, solo con la copia guardada; o, con
   * `sinCopia`, si no está vinculada (descartarla). No espera a lo que esté en curso: lo cancela. Da
   * la vista de la clave olvidada (vinculacionIncierta: si una vinculación pudo hacerse).
   */
  olvidar(op: { sinCopia?: boolean } = {}): VistaDeClave | undefined {
    const t = this.tiene();
    if (!t.vista.guardada) {
      if (op.sinCopia !== true) {
        throw new FalloDeClave("Confirma antes que guardaste la copia de la clave.");
      }
      if (t.vista.vinculada !== undefined) {
        throw new FalloDeClave(
          "Esta clave ya está vinculada a tu cuenta: guarda su copia antes de olvidarla.",
        );
      }
    }
    return this.olvidarYa();
  }

  /**
   * Olvida la clave ya, sin condiciones (las salidas de la página: vigilarSalidas): cancela lo que esté
   * en curso, la borra del módulo y retira la instancia (su memoria, a cero). Da la vista de la clave
   * olvidada, o undefined si no había ninguna.
   *
   * No falla nunca: si forget o dispose fallan, la clave ya no está en el módulo igual, y quien llama
   * tiene que poder decirlo (una salida que fallara no lo diría, y la página seguiría enseñándola). El
   * fallo, a la consola por su código o su nombre, nunca por su texto.
   */
  olvidarYa(): VistaDeClave | undefined {
    this.epoca++;
    const enCurso = this.enCurso;
    this.enCurso = undefined;
    const t = this.tenida;
    this.tenida = undefined;
    if (t !== undefined) {
      try {
        t.cripto.forget(t.info.key);
      } catch (e) {
        avisarDeFallo("forget", e);
      }
      try {
        t.cripto.dispose();
      } catch (e) {
        avisarDeFallo("dispose", e);
      }
    }
    enCurso?.abort(new FalloDeClave("Se olvidó la clave."));
    return t === undefined ? undefined : { ...t.vista };
  }

  /** Abre una copia: la clave queda en esta página (para firmar después; todavía nada). */
  abrir(texto: string, frase: string): Promise<VistaDeClave> {
    return this.turno(() => {
      this.libre();
      return this.conInstancia((cripto) => {
        const cabecera = cripto.backupParams(texto);
        const info = cripto.backupOpen({ envelope: texto, passphrase: frase });
        if (info.fingerprint !== cabecera.fingerprint) {
          throw new FalloDeClave("La clave de la copia no es la que dice su cabecera.");
        }
        const vista: VistaDeClave = {
          huella: info.fingerprint,
          publica: formaPublica(info.public_key, "copia"),
          etiqueta: "copia",
          origen: "abierta",
          copiaHecha: true,
          guardada: true,
        };
        this.tenida = { cripto, info, vista };
        return { ...vista };
      });
    });
  }
}

/**
 * Lo más que la clave se queda en la página sin que nadie la use (ADR-0017, «Las salidas»): diez
 * minutos. El flujo entero (generar, vincular, escribir la frase dos veces, descargar y confirmar) son
 * un par de minutos, y diez dejan ir a por dónde guardar la copia o a apuntar la frase; más, y una
 * pestaña olvidada abierta tiene la clave durante horas. Por debajo del tope de inactividad de NIST SP
 * 800-63B para el nivel más alto (AAL3: 15 minutos), que una prueba compara.
 */
export const INACTIVIDAD_MS = 10 * 60_000;

/**
 * Lo que cuenta como actividad: el teclado y el puntero de quien la usa (isTrusted: no un evento que
 * despache un script), en cualquier sitio de la página.
 */
const ACTIVIDAD = ["keydown", "pointerdown", "input", "wheel"] as const;

/** Por qué se olvidó la clave sola. */
export interface Olvido {
  motivo: "salida" | "inactividad";
  /** La clave que se olvidó, o undefined si no había ninguna (lo en curso, cancelado igual). */
  vista: VistaDeClave | undefined;
}

export interface OpcionesSalidas {
  /** La ventana: pagehide, la actividad, y la vuelta (pageshow, focus). */
  ventana: EventTarget;
  /** El documento: visibilitychange y freeze (Page Lifecycle, Chromium). */
  documento: EventTarget;
  /** Se olvidó (o se canceló lo en curso) por una salida o por inactividad. */
  olvidada(o: Olvido): void;
  inactividadMs?: number;
  /** Los relojes (las pruebas ponen los suyos): ver vigilarSalidas. */
  relojes?: { monotono: () => number; pared: () => number };
}

/**
 * Las salidas de la página de la clave (ADR-0017): la clave se olvida (ClaveEnMemoria.olvidarYa) en
 * - pagehide, también cuando la página va a la caché de ida y vuelta (persisted): congelada, la clave
 *   seguiría en la memoria del módulo;
 * - freeze (Chromium congela las pestañas de fondo);
 * - tras `inactividadMs` (INACTIVIDAD_MS) sin teclado ni puntero de quien la usa (isTrusted: un
 *   evento que despacha un script no cuenta). Un temporizador de fondo puede retrasarse (el navegador
 *   los frena en pestañas ocultas, y no corren con el equipo suspendido): al volver
 *   (visibilitychange, pageshow, focus) se comprueba otra vez, antes de nada más.
 *
 * El tiempo sin actividad es el mayor de dos relojes: el monótono (performance.now), que no va hacia
 * atrás si se cambia la hora del equipo, y el de pared (Date.now), que sigue contando con el equipo
 * suspendido (el monótono de algunos navegadores se para entonces). Ninguno de los dos alarga el plazo.
 */
export function vigilarSalidas(clave: ClaveEnMemoria, op: OpcionesSalidas): void {
  const plazo = op.inactividadMs ?? INACTIVIDAD_MS;
  const monotono = op.relojes?.monotono ?? (() => performance.now());
  const pared = op.relojes?.pared ?? (() => Date.now());
  let ultima = { monotono: monotono(), pared: pared() };
  const marcar = () => {
    ultima = { monotono: monotono(), pared: pared() };
  };
  const pasado = () => Math.max(monotono() - ultima.monotono, pared() - ultima.pared);
  let reloj: ReturnType<typeof setTimeout> | undefined;

  const salir = () => {
    op.olvidada({ motivo: "salida", vista: clave.olvidarYa() });
  };
  const comprobar = () => {
    clearTimeout(reloj);
    const queda = plazo - pasado();
    if (queda > 0) {
      reloj = setTimeout(comprobar, queda);
      return;
    }
    marcar();
    reloj = setTimeout(comprobar, plazo);
    if (clave.vista !== undefined) {
      op.olvidada({ motivo: "inactividad", vista: clave.olvidarYa() });
    }
  };

  op.ventana.addEventListener("pagehide", salir);
  op.documento.addEventListener("freeze", salir);
  for (const tipo of ACTIVIDAD) {
    op.ventana.addEventListener(
      tipo,
      (e) => {
        if (e.isTrusted) marcar();
      },
      { capture: true, passive: true },
    );
  }
  op.ventana.addEventListener("pageshow", comprobar);
  op.ventana.addEventListener("focus", comprobar);
  op.documento.addEventListener("visibilitychange", comprobar);
  reloj = setTimeout(comprobar, plazo);
}
