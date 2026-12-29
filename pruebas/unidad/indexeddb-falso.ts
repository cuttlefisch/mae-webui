// SPDX-License-Identifier: GPL-3.0-or-later
// Un IndexedDB en memoria para las pruebas (Node no lo tiene): solo lo que usa almacenIndexedDB
// (clave-dispositivo.ts): open con onupgradeneeded, createObjectStore, transaction con oncomplete,
// onerror y onabort, y get, getAll, put y delete con clave fuera de línea. Como IndexedDB, guarda un
// clon estructurado (structuredClone, al llamar a put) y da otro al leer. `tablas` deja ver lo que se
// guardó de verdad, tal cual.

type Hecho = () => void;

interface PeticionFalsa {
  result: unknown;
  error: DOMException | null;
  onsuccess: Hecho | null;
  onerror: Hecho | null;
  onupgradeneeded: Hecho | null;
}

interface TransaccionFalsa {
  error: DOMException | null;
  oncomplete: Hecho | null;
  onerror: Hecho | null;
  onabort: Hecho | null;
  objectStore(nombre: string): unknown;
}

export interface IndexedDBFalso {
  idb: IDBFactory;
  /** Base → tabla → clave → el valor guardado (el clon estructurado, tal cual). */
  tablas: Map<string, Map<string, Map<IDBValidKey, unknown>>>;
}

export function indexedDBFalso(): IndexedDBFalso {
  const versiones = new Map<string, number>();
  const tablas = new Map<string, Map<string, Map<IDBValidKey, unknown>>>();
  const open = (nombre: string, version = 1): PeticionFalsa => {
    const req: PeticionFalsa = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
    };
    setTimeout(() => {
      const deLaBase = tablas.get(nombre) ?? new Map<string, Map<IDBValidKey, unknown>>();
      tablas.set(nombre, deLaBase);
      const antes = versiones.get(nombre) ?? 0;
      const db = {
        createObjectStore(t: string) {
          deLaBase.set(t, new Map());
          return {};
        },
        transaction(t: string, modo: IDBTransactionMode = "readonly"): TransaccionFalsa {
          const tabla = deLaBase.get(t);
          if (tabla === undefined) throw new DOMException("no existe esa tabla", "NotFoundError");
          const pasos: Hecho[] = [];
          const pedir = (f: () => unknown) => {
            const r = { result: undefined as unknown };
            pasos.push(() => {
              r.result = f();
            });
            return r;
          };
          const escribir = () => {
            if (modo !== "readwrite")
              throw new DOMException("transacción de solo lectura", "ReadOnlyError");
          };
          const almacen = {
            get: (k: IDBValidKey) => pedir(() => structuredClone(tabla.get(k))),
            getAll: () => pedir(() => [...tabla.values()].map((v) => structuredClone(v))),
            put: (v: unknown, k: IDBValidKey) => {
              escribir();
              // El clon, al llamar (como IndexedDB: lo que no se clona lanza aquí).
              const clon = structuredClone(v);
              return pedir(() => {
                tabla.set(k, clon);
                return k;
              });
            },
            delete: (k: IDBValidKey) => {
              escribir();
              return pedir(() => {
                tabla.delete(k);
                return undefined;
              });
            },
          };
          const tx: TransaccionFalsa = {
            error: null,
            oncomplete: null,
            onerror: null,
            onabort: null,
            objectStore: () => almacen,
          };
          setTimeout(() => {
            try {
              for (const p of pasos) p();
            } catch (e) {
              tx.error =
                e instanceof DOMException ? e : new DOMException(String(e), "UnknownError");
              tx.onerror?.();
              return;
            }
            tx.oncomplete?.();
          }, 0);
          return tx;
        },
        close: () => undefined,
      };
      req.result = db;
      if (antes < version) {
        versiones.set(nombre, version);
        req.onupgradeneeded?.();
      }
      req.onsuccess?.();
    }, 0);
    return req;
  };
  return { idb: { open } as unknown as IDBFactory, tablas };
}
