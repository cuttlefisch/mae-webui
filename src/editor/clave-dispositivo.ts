// SPDX-License-Identifier: GPL-3.0-or-later
// La clave guardada en este dispositivo (ADR-0017, enmienda del 2026-12-04): la semilla de 32 bytes de
// la clave de miembro (exportSeed de mae-crypto), cifrada con AES-GCM-256 bajo una clave de WebCrypto
// NO EXTRAÍBLE que se guarda a su lado (el clon estructurado del CryptoKey). Un registro por clave,
// por su huella; cada cifrado con un IV de 96 bits nuevo; la huella va en los datos asociados, así que
// un registro no abre bajo otra huella.
//
// - La semilla nunca se guarda en claro, ni en localStorage, sessionStorage o cookies, ni sale de aquí
//   a ninguna parte: solo el cifrado, el IV y la clave no extraíble (un script no puede leer sus bytes,
//   aunque sí usarla mientras corre en este origen).
// - Quien la usa (llavero.ts en el SharedWorker; clave.ts en la página de la clave) pone a cero los
//   bytes de la semilla en cuanto los usa. Un texto de JavaScript (el base64 que dan y piden
//   exportSeed e importSeed) no se puede poner a cero: se suelta en seguida.
// - La cuenta de la sesión que la guardó va en el registro (no es secreta): la página de la clave
//   enseña y deja borrar solo las de la cuenta de la sesión. Para firmar no basta: solo se abre la del
//   principal de la sesión (session/hello), y su huella se comprueba otra vez al importarla.
//
// El almacén es una interfaz: el de verdad, en IndexedDB (almacenIndexedDB, que solo usa el
// SharedWorker); el de las pruebas, en memoria (almacenEnMemoria).

import type { DispositivoDelLlavero } from "./llavero.ts";
import { esHuella } from "../comun/ids.ts";

/** La versión del registro: la única que se escribe y se lee. */
export const VERSION_REGISTRO = 1;
/** Los bytes de la semilla de una clave de miembro (Ed25519). */
export const BYTES_SEMILLA = 32;
/** Los del IV de AES-GCM: 96 bits, nuevos en cada cifrado. */
export const BYTES_IV = 12;
/** Los del cifrado: la semilla y la etiqueta de AES-GCM (128 bits). */
export const BYTES_CIFRADO = BYTES_SEMILLA + 16;

/** Lo que identifica estos datos asociados: un registro de otro formato o de otro uso no abre. */
const DOMINIO = "mae-web/clave-dispositivo/v1";

/** El registro de una clave, sin la cuenta: lo que la página de la clave manda al SharedWorker. */
export interface ClaveEnvuelta {
  v: typeof VERSION_REGISTRO;
  huella: string;
  iv: Uint8Array;
  cifrado: Uint8Array;
  /** AES-GCM-256, no extraíble, solo para cifrar y descifrar. */
  envoltura: CryptoKey;
}

/** Lo que se guarda: la clave envuelta y la cuenta de la sesión que la guardó (cuentaDe). */
export interface RegistroClave extends ClaveEnvuelta {
  cuenta: string;
}

export interface AlmacenClaves {
  leer(huella: string): Promise<RegistroClave | undefined>;
  /** Las huellas de los registros de `cuenta`. */
  deLaCuenta(cuenta: string): Promise<string[]>;
  guardar(r: RegistroClave): Promise<void>;
  borrar(huella: string): Promise<void>;
}

/** La cuenta de una sesión: el emisor y el sujeto, que no llevan «\0». */
export const cuentaDe = (emisor: string, sujeto: string): string => `${emisor}\u0000${sujeto}`;

/** Un registro que no se abre: de otra huella, mal formado o alterado. Nunca lleva el porqué en claro. */
export class RegistroIlegible extends Error {
  override readonly name = "RegistroIlegible";
}

/** Los datos asociados de AES-GCM: el dominio y la huella. */
export function datosAsociados(huella: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`${DOMINIO}\u0000${huella}`);
}

const ALGORITMO = { name: "AES-GCM", length: 256 } as const;

/** Si `k` es una clave AES-GCM de 256 bits, no extraíble, solo para cifrar y descifrar. */
function envolturaValida(k: unknown): k is CryptoKey {
  if (typeof CryptoKey === "undefined" || !(k instanceof CryptoKey)) return false;
  const alg = k.algorithm as { name?: unknown; length?: unknown };
  return (
    k.type === "secret" &&
    !k.extractable &&
    alg.name === "AES-GCM" &&
    alg.length === 256 &&
    k.usages.every((u) => u === "encrypt" || u === "decrypt")
  );
}

/**
 * Si `v` tiene la forma de una clave envuelta (lo que manda la página, o lo que se lee de la base):
 * su versión, una huella de MAE, el IV y el cifrado con su tamaño y la clave AES-GCM no extraíble.
 */
export function esClaveEnvuelta(v: unknown): v is ClaveEnvuelta {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    o["v"] === VERSION_REGISTRO &&
    typeof o["huella"] === "string" &&
    esHuella(o["huella"]) &&
    o["iv"] instanceof Uint8Array &&
    o["iv"].length === BYTES_IV &&
    o["cifrado"] instanceof Uint8Array &&
    o["cifrado"].length === BYTES_CIFRADO &&
    envolturaValida(o["envoltura"])
  );
}

/** Solo los campos de un registro (nada más entra en la base), copiados. */
function soloElRegistro(r: RegistroClave): RegistroClave {
  return {
    v: VERSION_REGISTRO,
    huella: r.huella,
    cuenta: r.cuenta,
    iv: new Uint8Array(r.iv),
    cifrado: new Uint8Array(r.cifrado),
    envoltura: r.envoltura,
  };
}

/**
 * Envuelve `semilla` (32 bytes) de la clave de huella `huella`: una clave AES-GCM-256 nueva, no
 * extraíble, y un IV nuevo. No toca `semilla`: quien llama la pone a cero.
 */
export async function envolver(
  huella: string,
  semilla: Uint8Array,
  sutil: SubtleCrypto = crypto.subtle,
): Promise<ClaveEnvuelta> {
  if (!esHuella(huella)) throw new RegistroIlegible("no es la huella de una clave de miembro");
  if (semilla.length !== BYTES_SEMILLA) throw new RegistroIlegible("la semilla no tiene 32 bytes");
  const envoltura = await sutil.generateKey(ALGORITMO, false, ["encrypt", "decrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(BYTES_IV));
  const cifrado = new Uint8Array(
    await sutil.encrypt(
      { name: "AES-GCM", iv, additionalData: datosAsociados(huella), tagLength: 128 },
      envoltura,
      // Una vista propia: subtle no guarda nada de ella, y quien llama pone a cero la suya.
      new Uint8Array(semilla),
    ),
  );
  return { v: VERSION_REGISTRO, huella, iv, cifrado, envoltura };
}

/**
 * La semilla de `r`, si es la de la clave de huella `huella`: un registro de otra huella no se abre
 * (RegistroIlegible, sin descifrar nada), y uno alterado (el cifrado, el IV, la huella de los datos
 * asociados) tampoco: AES-GCM lo rechaza. Quien la recibe la pone a cero.
 */
export async function desenvolver(
  r: ClaveEnvuelta,
  huella: string,
  sutil: SubtleCrypto = crypto.subtle,
): Promise<Uint8Array> {
  if (!esClaveEnvuelta(r)) throw new RegistroIlegible("el registro no tiene su forma");
  if (r.huella !== huella) throw new RegistroIlegible("el registro es de otra clave");
  let claro: ArrayBuffer;
  try {
    claro = await sutil.decrypt(
      {
        name: "AES-GCM",
        iv: new Uint8Array(r.iv),
        additionalData: datosAsociados(huella),
        tagLength: 128,
      },
      r.envoltura,
      new Uint8Array(r.cifrado),
    );
  } catch {
    // Alterado (o de otra clave de envoltura): nada abre. El porqué de WebCrypto no se dice.
    throw new RegistroIlegible("el registro no se pudo descifrar");
  }
  const semilla = new Uint8Array(claro);
  if (semilla.length !== BYTES_SEMILLA) {
    semilla.fill(0);
    throw new RegistroIlegible("el registro no tiene una semilla");
  }
  return semilla;
}

/** En memoria (las pruebas): guarda un clon estructurado, como IndexedDB. */
export function almacenEnMemoria(): AlmacenClaves & { datos: Map<string, RegistroClave> } {
  const datos = new Map<string, RegistroClave>();
  return {
    datos,
    leer: (huella) => Promise.resolve(datos.get(huella)),
    deLaCuenta: (cuenta) =>
      Promise.resolve([...datos.values()].filter((r) => r.cuenta === cuenta).map((r) => r.huella)),
    guardar: (r) => {
      datos.set(r.huella, structuredClone(soloElRegistro(r)));
      return Promise.resolve();
    },
    borrar: (huella) => {
      datos.delete(huella);
      return Promise.resolve();
    },
  };
}

/**
 * Lo que usa el llavero (llavero.ts) del almacén: abrir la semilla de una huella (solo el registro de
 * esa huella, que desenvolver comprueba otra vez, y solo si lo guardó la cuenta de la sesión de ahora)
 * y guardar una envuelta, solo bajo la cuenta de la sesión de ahora (`cuentaDeAhora`): si cambió
 * mientras se abría, no se guarda.
 */
export function dispositivoDelLlavero(
  almacen: AlmacenClaves,
  cuentaDeAhora: () => string | undefined,
): DispositivoDelLlavero {
  return {
    abrir: async (huella) => {
      const r = await almacen.leer(huella);
      const cuenta = cuentaDeAhora();
      return r === undefined || cuenta === undefined || r.cuenta !== cuenta
        ? undefined
        : desenvolver(r, huella);
    },
    guardar: async (huella, cuenta, semilla) => {
      if (cuenta !== cuentaDeAhora()) throw new Error("la sesión cambió de cuenta");
      await almacen.guardar({ ...(await envolver(huella, semilla)), cuenta });
    },
  };
}

/** El nombre de la base y de su almacén en IndexedDB. */
export const BASE_CLAVES = "mae-web-claves";
const TABLA = "claves";

/** En IndexedDB del origen: una base propia, con un almacén (la huella → el registro). */
export function almacenIndexedDB(idb: IDBFactory = indexedDB): AlmacenClaves {
  const abrir = (): Promise<IDBDatabase> =>
    new Promise((bien, mal) => {
      const r = idb.open(BASE_CLAVES, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore(TABLA);
      };
      r.onsuccess = () => {
        bien(r.result);
      };
      r.onerror = () => {
        mal(r.error ?? new Error("no se pudo abrir la base de las claves"));
      };
    });
  const conTabla = async <T>(
    modo: IDBTransactionMode,
    f: (t: IDBObjectStore) => IDBRequest,
  ): Promise<T> => {
    const db = await abrir();
    try {
      return await new Promise<T>((bien, mal) => {
        const tx = db.transaction(TABLA, modo);
        const r = f(tx.objectStore(TABLA));
        tx.oncomplete = () => {
          bien(r.result as T);
        };
        tx.onerror = () => {
          mal(tx.error ?? new Error("falló la base de las claves"));
        };
        tx.onabort = () => {
          mal(tx.error ?? new Error("se canceló la base de las claves"));
        };
      });
    } finally {
      db.close();
    }
  };
  /** Un registro leído, si tiene su forma (y la cuenta); si no, como si no estuviera. */
  const leido = (v: unknown, huella?: string): RegistroClave | undefined => {
    if (!esClaveEnvuelta(v)) return undefined;
    const cuenta = (v as unknown as Record<string, unknown>)["cuenta"];
    if (typeof cuenta !== "string" || (huella !== undefined && v.huella !== huella))
      return undefined;
    return soloElRegistro({ ...v, cuenta });
  };
  return {
    async leer(huella) {
      return leido(await conTabla<unknown>("readonly", (t) => t.get(huella)), huella);
    },
    async deLaCuenta(cuenta) {
      const todos = await conTabla<unknown[]>("readonly", (t) => t.getAll());
      return todos
        .map((v) => leido(v))
        .filter((r): r is RegistroClave => r !== undefined && r.cuenta === cuenta)
        .map((r) => r.huella);
    },
    async guardar(r) {
      await conTabla("readwrite", (t) => t.put(soloElRegistro(r), r.huella));
    },
    async borrar(huella) {
      await conTabla("readwrite", (t) => t.delete(huella));
    },
  };
}

/**
 * El almacén de este navegador, o undefined si no tiene IndexedDB: lo único que usa el SharedWorker.
 * Así el resto de su código no nombra ningún almacenamiento (oidc.test.ts lo comprueba).
 */
export function clavesDelNavegador(): AlmacenClaves | undefined {
  return typeof indexedDB === "undefined" ? undefined : almacenIndexedDB();
}
