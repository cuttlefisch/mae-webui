// SPDX-License-Identifier: GPL-3.0-or-later
// La copia cifrada de la clave, recordada en este dispositivo (ADR-0017, enmienda del 2026-11-28): para
// abrir la clave cada día con la frase sola. Se guarda la copia tal cual (el sobre v1 de mae-crypto, el
// fichero que se descarga), nunca la clave ni la frase; por cuenta (emisor y sujeto de la sesión), una
// por cuenta. Solo la usa el SharedWorker (clave-trabajador.ts).
//
// El almacén es una interfaz: el de verdad, en IndexedDB (almacenIndexedDB); el de las pruebas, en
// memoria (almacenEnMemoria).

/** Una copia recordada: su huella (la de la cabecera del sobre) y el sobre. */
export interface CopiaRecordada {
  huella: string;
  copia: string;
}

export interface AlmacenCopias {
  leer(cuenta: string): Promise<CopiaRecordada | undefined>;
  guardar(cuenta: string, c: CopiaRecordada): Promise<void>;
  olvidar(cuenta: string): Promise<void>;
}

/** La cuenta de una sesión, como clave del almacén: el emisor y el sujeto, que no llevan «\0». */
export const cuentaDe = (emisor: string, sujeto: string): string => `${emisor}\u0000${sujeto}`;

/** En memoria (las pruebas). */
export function almacenEnMemoria(): AlmacenCopias & { datos: Map<string, CopiaRecordada> } {
  const datos = new Map<string, CopiaRecordada>();
  return {
    datos,
    leer: (cuenta) => Promise.resolve(datos.get(cuenta)),
    guardar: (cuenta, c) => {
      datos.set(cuenta, { huella: c.huella, copia: c.copia });
      return Promise.resolve();
    },
    olvidar: (cuenta) => {
      datos.delete(cuenta);
      return Promise.resolve();
    },
  };
}

/** El nombre de la base y de su almacén en IndexedDB. */
export const BASE_COPIAS = "mae-web-copias";
const TABLA = "copias";

/** En IndexedDB del origen (una base propia, con un almacén: la cuenta → la copia). */
export function almacenIndexedDB(idb: IDBFactory = indexedDB): AlmacenCopias {
  const abrir = (): Promise<IDBDatabase> =>
    new Promise((bien, mal) => {
      const r = idb.open(BASE_COPIAS, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore(TABLA);
      };
      r.onsuccess = () => {
        bien(r.result);
      };
      r.onerror = () => {
        mal(r.error ?? new Error("no se pudo abrir la base de las copias"));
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
          mal(tx.error ?? new Error("falló la base de las copias"));
        };
        tx.onabort = () => {
          mal(tx.error ?? new Error("se canceló la base de las copias"));
        };
      });
    } finally {
      db.close();
    }
  };
  return {
    async leer(cuenta) {
      const v = await conTabla<unknown>("readonly", (t) => t.get(cuenta));
      if (typeof v !== "object" || v === null) return undefined;
      const o = v as Record<string, unknown>;
      return typeof o["huella"] === "string" && typeof o["copia"] === "string"
        ? { huella: o["huella"], copia: o["copia"] }
        : undefined;
    },
    async guardar(cuenta, c) {
      // Solo estos dos campos: nada más entra en la base.
      await conTabla("readwrite", (t) => t.put({ huella: c.huella, copia: c.copia }, cuenta));
    },
    async olvidar(cuenta) {
      await conTabla("readwrite", (t) => t.delete(cuenta));
    },
  };
}

/**
 * El almacén de este navegador, o undefined si no tiene IndexedDB (o no deja usarlo): lo único que
 * usa el SharedWorker. Así el resto de su código no nombra ningún almacenamiento (oidc.test.ts lo
 * comprueba: la sesión y sus tokens nunca se guardan).
 */
export function copiasDelNavegador(): AlmacenCopias | undefined {
  return typeof indexedDB === "undefined" ? undefined : almacenIndexedDB();
}
