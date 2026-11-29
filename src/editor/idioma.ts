// SPDX-License-Identifier: GPL-3.0-or-later
// El idioma de la interfaz (la propuesta de idiomas del 28/11, con el cambio del 29/11: el inglés por
// omisión; el español, a elección de cada persona). Solo la interfaz: el contenido de las páginas va en
// su idioma.
//
// Por ahora, lo elegido en este navegador (la clave de abajo), y si no, inglés. El selector en el menú
// de la cuenta, el idioma de la cuenta y el de la instancia (los pasos 2 y 6 de la propuesta) vienen con
// el mecanismo entero; las vistas nuevas ya leen sus textos de un catálogo con los dos idiomas.

export type Language = "en" | "es";

/** Where this browser remembers the person's choice (a convenience of whoever uses it, not data). */
export const LANGUAGE_KEY = "mae-web-idioma";

/** The interface language: the one chosen in this browser, if any; otherwise English. */
export function uiLanguage(
  storage: Pick<Storage, "getItem"> | undefined = defaultStorage(),
): Language {
  let chosen: string | null = null;
  try {
    chosen = storage?.getItem(LANGUAGE_KEY) ?? null;
  } catch {
    // Sin almacenamiento (privado, bloqueado): el de omisión.
  }
  return chosen === "es" ? "es" : "en";
}

function defaultStorage(): Pick<Storage, "getItem"> | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}
