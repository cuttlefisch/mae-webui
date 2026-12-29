// SPDX-License-Identifier: GPL-3.0-or-later
// El idioma de la interfaz (el inglés por
// omisión; el español, a elección de cada persona). Solo la interfaz: el contenido de las páginas va en
// su idioma.
//
// Por ahora, lo elegido en este navegador (la clave de abajo; lo escribe selector-idioma.ts), y si no,
// inglés. El idioma de la cuenta y el de la instancia (punto 2 de ADR-0022) están por hacer; las vistas
// nuevas ya leen sus textos de un catálogo con los dos idiomas.

import { readStorage, storageOrNone } from "./almacen-navegador.ts";

export type Language = "en" | "es";

/** Where this browser remembers the person's choice (a convenience of whoever uses it, not data). */
export const LANGUAGE_KEY = "mae-web-idioma";

/** The interface language: the one chosen in this browser, if any; otherwise English. */
export function uiLanguage(
  storage: Pick<Storage, "getItem"> | undefined = defaultStorage(),
): Language {
  // Sin almacenamiento (privado, bloqueado): el de omisión.
  return readStorage(storage, LANGUAGE_KEY) === "es" ? "es" : "en";
}

function defaultStorage(): Pick<Storage, "getItem"> | undefined {
  return storageOrNone(() => localStorage);
}
