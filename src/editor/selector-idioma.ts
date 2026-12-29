// SPDX-License-Identifier: GPL-3.0-or-later
// El selector del idioma de la interfaz (ADR-0022, punto 2): «English» / «Español», cada una en su
// idioma. Recuerda lo elegido en este navegador y vuelve a cargar la página (los textos se leen al
// montarla). Aparte de idioma.ts y de sesion.ts, que van también en la página de la clave, y esa página
// no toca ningún almacén del navegador (ADR-0017).
import { storageOrNone, writeStorage } from "./almacen-navegador.ts";
import { LANGUAGE_KEY, type Language } from "./idioma.ts";
import { CONTROLS_TEXT } from "./textos-controles.ts";

/** Remembers the choice; false if this browser doesn't let it (private, blocked, full). */
export function saveLanguage(
  language: Language,
  storage: () => Pick<Storage, "setItem"> = () => localStorage,
): boolean {
  return writeStorage(storageOrNone(storage), LANGUAGE_KEY, language);
}

/** The two-option control, the current language marked (aria-pressed). */
export function languageControl(
  doc: Document,
  current: Language,
  reload: () => void,
  storage?: () => Pick<Storage, "setItem">,
): HTMLElement {
  const group = doc.createElement("div");
  group.className = "selector-idioma";
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", CONTROLS_TEXT[current].language.label);
  for (const language of ["en", "es"] as const) {
    const button = doc.createElement("button");
    button.type = "button";
    button.lang = language;
    button.textContent = CONTROLS_TEXT[current].language.names[language];
    button.setAttribute("aria-pressed", String(language === current));
    button.addEventListener("click", () => {
      // Without storage there is nothing a reload would change.
      if (language !== current && saveLanguage(language, storage)) reload();
    });
    group.append(button);
  }
  return group;
}
