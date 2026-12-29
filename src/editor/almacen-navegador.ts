// SPDX-License-Identifier: GPL-3.0-or-later
// El almacén del navegador (localStorage, sessionStorage) sin errores: con los datos del sitio
// bloqueados, en privado o en un marco aislado, el propio acceso puede lanzar, y escribir puede lanzar
// por falta de sitio. Aquí solo se guardan comodidades: quien llama sigue sin ellas.

/** El almacén que da `get`, o undefined si no lo hay o acceder a él lanza. */
export function storageOrNone<S>(get: () => S | undefined): S | undefined {
  try {
    return get();
  } catch {
    return undefined;
  }
}

/** Lo guardado en `key`, o null si no hay nada, no hay almacén o leer lanza. */
export function readStorage(
  storage: Pick<Storage, "getItem"> | undefined,
  key: string,
): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** Guarda `value` en `key`; false si no quedó guardado (sin almacén, bloqueado, lleno). */
export function writeStorage(
  storage: Pick<Storage, "setItem"> | undefined,
  key: string,
  value: string,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/** Borra `key`; false si no se pudo (sin almacén o bloqueado). */
export function removeStorage(
  storage: Pick<Storage, "removeItem"> | undefined,
  key: string,
): boolean {
  if (!storage) return false;
  try {
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
