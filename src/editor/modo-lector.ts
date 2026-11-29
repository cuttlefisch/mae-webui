// SPDX-License-Identifier: GPL-3.0-or-later
// El modo lector, como el del sitio de Quartz: un icono junto al del tema (antes, como allí) que
// pliega las dos columnas y deja solo la página. Es una clase en la raíz (READER_CLASS; estilos-buscar.css pliega las columnas
// como las de las pestañas de marco.ts, sin tocar lo que ellas recuerdan); el icono se queda a la
// vista en la esquina, para volver. Se recuerda por pestaña (sessionStorage), no en el navegador
// entero: es una forma de leer ahora, no una preferencia.
import { crearIcono } from "../componentes/iconos.ts";
import { uiLanguage } from "./idioma.ts";
import { SEARCH_TEXT } from "./textos-buscar.ts";

/** La clase de la raíz con el modo lector puesto. */
export const READER_CLASS = "modo-lector";

/** Donde la pestaña recuerda el modo lector (una comodidad de esta pestaña, no un dato). */
export const READER_KEY = "mae-web-modo-lector";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function sessionStore(): Store | undefined {
  try {
    return typeof sessionStorage === "undefined" ? undefined : sessionStorage;
  } catch {
    return undefined;
  }
}

/** Si esta pestaña tenía puesto el modo lector. Sin almacenamiento (privado, bloqueado), no. */
export function readerRemembered(store: Store | undefined = sessionStore()): boolean {
  try {
    return store?.getItem(READER_KEY) === "1";
  } catch {
    return false;
  }
}

/** Recuerda el modo lector en esta pestaña (o lo olvida); sin almacenamiento, solo esta vez. */
export function rememberReader(on: boolean, store: Store | undefined = sessionStore()): void {
  try {
    if (on) store?.setItem(READER_KEY, "1");
    else store?.removeItem(READER_KEY);
  } catch {
    // Sin almacenamiento: solo esta vez.
  }
}

export interface ReaderMode {
  /** Lo quita, si estaba (Ctrl/Cmd+K: el buscador tiene que verse). */
  leave(): void;
  isOn(): boolean;
}

/** Monta el botón del modo lector (#lector-boton) y pone el modo recordado. */
export function mountReaderMode(doc: Document = document): ReaderMode {
  const t = SEARCH_TEXT[uiLanguage()];
  const root = doc.documentElement;
  const button = doc.getElementById("lector-boton");
  const isOn = () => root.classList.contains(READER_CLASS);
  const paint = () => {
    button?.setAttribute("aria-pressed", String(isOn()));
  };
  const set = (on: boolean) => {
    if (on) {
      // Un cajón abierto (pantalla estrecha) se cierra con su pestaña: así marco.ts lo sabe.
      const marco = doc.getElementById("marco");
      if (marco?.dataset["izqMovil"] === "abierto") doc.getElementById("plegar-izq")?.click();
      if (marco?.dataset["derMovil"] === "abierto") doc.getElementById("plegar-der")?.click();
    }
    root.classList.toggle(READER_CLASS, on);
    rememberReader(on);
    paint();
  };
  if (button) {
    button.hidden = false;
    button.setAttribute("aria-label", t.readerMode);
    button.title = t.readerMode;
    button.replaceChildren(crearIcono("lector", doc));
    button.addEventListener("click", () => {
      set(!isOn());
      // Con el modo puesto, el botón se va a la esquina: el foco sigue en él.
      button.focus();
    });
    // Solo con el botón: sin él, no habría cómo volver.
    if (readerRemembered()) root.classList.add(READER_CLASS);
  }
  paint();
  return {
    leave: () => {
      if (isOn()) set(false);
    },
    isOn,
  };
}
