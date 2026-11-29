// SPDX-License-Identifier: GPL-3.0-or-later
// El marco compartido por el editor y el lector (ADR-0019; del spike de UX, ronda 2): las pestañas de
// plegar las columnas, recordadas con las claves del sitio de referencia (el de Quartz). El modo y las paletas son
// el componente de MAE (vendor/mae-sitio/router.js, themeControls).
import { uiLanguage } from "../editor/idioma.ts";
import { HEADER_TEXT, type HeaderText } from "../editor/textos-cabecera.ts";
import { crearIcono } from "./iconos.ts";

// La raíz del documento, al usarla (las pruebas importan las funciones puras de aquí sin documento).
const raiz = (): HTMLElement => document.documentElement;

function guardar(clave: string, valor: string | null): void {
  try {
    if (valor === null) localStorage.removeItem(clave);
    else localStorage.setItem(clave, valor);
  } catch {
    // Sin almacenamiento: solo esta vez.
  }
}

function leer(clave: string): string | null {
  try {
    return localStorage.getItem(clave);
  } catch {
    return null;
  }
}

/** Las claves con que el sitio de referencia (el de Quartz) recordaba cada columna plegada. */
export const CLAVES_PANEL = {
  izq: "panel-izquierdo-oculto",
  der: "panel-derecho-oculto",
} as const;

/** Pone las columnas plegadas que se recordaban (antes de pintar la carcasa). */
export function columnasRecordadas(): void {
  for (const clase of Object.values(CLAVES_PANEL)) {
    if (leer(clase) === "1") raiz().classList.add(clase);
  }
}

/**
 * Hasta qué ancho cada columna es un cajón que se abre encima, en vez de una columna (estilos.css: los
 * mismos anchos). El panel derecho lo es antes: entre 761 y 1279 px quedan la lista de páginas y el
 * texto, que si no se queda en un tercio de la ventana.
 */
export const CAJON_HASTA = { izq: 760, der: 1279 } as const;

type Lado = "izq" | "der";

/**
 * El icono de cada pestaña: en el teléfono, la de las páginas es el menú (como el sitio de referencia
 * a 390 px: el menú, el nombre y la búsqueda en la fila de arriba); si no, el panel que pliega.
 */
export function tabIcon(lado: Lado, cajon: boolean): string {
  if (lado === "izq") return cajon ? "menu" : "panel-izq";
  return "panel-der";
}

/** Lo que dice cada pestaña (aria-label), según si su columna o su cajón está a la vista. */
export function tabLabel(lado: Lado, abierto: boolean, t: HeaderText): string {
  if (lado === "izq") return abierto ? t.hidePages : t.showPages;
  return abierto ? t.hidePanel : t.showPanel;
}

/**
 * Si un clic cierra el cajón abierto: en un enlace o en un control [data-cierra-cajon] de dentro de su
 * columna (lo que se abre queda a la vista, no debajo del cajón), o fuera del cajón, en el velo que
 * tapa la página (el clic llega al marco mismo: su ::after).
 */
export function clickClosesDrawer(c: {
  /** El clic, en el marco mismo (el velo), no en algo de dentro. */
  onScrim: boolean;
  /** Dentro de la columna de este cajón. */
  inColumn: boolean;
  /** En un enlace con href o en un [data-cierra-cajon]. */
  onLinkOrCloser: boolean;
}): boolean {
  return c.onScrim || (c.inColumn && c.onLinkOrCloser);
}

/**
 * Las pestañas de plegar: en pantalla ancha, la columna se oculta (y se recuerda); en la estrecha, son
 * cajones que se abren encima (data-izq-movil / data-der-movil en el marco). `cajones`: cuándo lo es
 * cada una (las pruebas ponen las suyas).
 */
export function montarPestanas(
  marco: HTMLElement,
  cajones: Record<"izq" | "der", MediaQueryList> = {
    izq: matchMedia(`(max-width: ${String(CAJON_HASTA.izq)}px)`),
    der: matchMedia(`(max-width: ${String(CAJON_HASTA.der)}px)`),
  },
): () => void {
  const t = HEADER_TEXT[uiLanguage()];
  const lados = [
    { lado: "izq", clase: CLAVES_PANEL.izq },
    { lado: "der", clase: CLAVES_PANEL.der },
  ] as const;
  const quitar: (() => void)[] = [];
  const pintores: (() => void)[] = [];
  for (const { lado, clase } of lados) {
    const boton = document.getElementById(`plegar-${lado}`);
    if (!boton) continue;
    boton.hidden = false;
    const clave = lado === "izq" ? "izqMovil" : "derMovil";
    const movil = cajones[lado];
    let icono = "";
    const pintar = () => {
      const abierto = movil.matches
        ? marco.dataset[clave] === "abierto"
        : !raiz().classList.contains(clase);
      boton.setAttribute("aria-expanded", String(abierto));
      boton.setAttribute("aria-label", tabLabel(lado, abierto, t));
      const nuevo = tabIcon(lado, movil.matches);
      if (nuevo !== icono) {
        icono = nuevo;
        boton.replaceChildren(crearIcono(nuevo));
      }
    };
    pintores.push(pintar);
    const alClic = () => {
      if (movil.matches) {
        const otro = lado === "izq" ? "derMovil" : "izqMovil";
        Reflect.deleteProperty(marco.dataset, otro);
        if (marco.dataset[clave] === "abierto") Reflect.deleteProperty(marco.dataset, clave);
        else marco.dataset[clave] = "abierto";
      } else {
        const oculto = raiz().classList.toggle(clase);
        guardar(clase, oculto ? "1" : null);
      }
      for (const p of pintores) p();
    };
    // En el cajón (pantalla estrecha), seguir un enlace de dentro lo cierra: lo que se abre (una
    // página, el índice) queda a la vista, no debajo del cajón. Lo mismo un control que abre algo encima
    // de la página ([data-cierra-cajon]: «Nueva página» y su diálogo; flujo 14 a 390).
    // Un clic en el velo (fuera del cajón) también lo cierra.
    const alSeguirEnlace = (e: MouseEvent) => {
      if (!movil.matches || marco.dataset[clave] !== "abierto") return;
      const objetivo = e.target instanceof Element ? e.target : null;
      if (
        !clickClosesDrawer({
          onScrim: objetivo === marco,
          inColumn: objetivo?.closest(`.col-${lado}`) != null,
          onLinkOrCloser: objetivo?.closest("a[href], [data-cierra-cajon]") != null,
        })
      )
        return;
      Reflect.deleteProperty(marco.dataset, clave);
      for (const p of pintores) p();
    };
    // Escape cierra el cajón abierto y devuelve el foco a su pestaña (de donde se abrió).
    const alTecla = (e: KeyboardEvent) => {
      // Si Escape ya cerró otra cosa (un desplegable del cajón), el cajón sigue.
      if (e.defaultPrevented || e.key !== "Escape") return;
      if (!movil.matches || marco.dataset[clave] !== "abierto") return;
      Reflect.deleteProperty(marco.dataset, clave);
      for (const p of pintores) p();
      boton.focus();
    };
    boton.addEventListener("click", alClic);
    marco.addEventListener("click", alSeguirEnlace);
    document.addEventListener("keydown", alTecla);
    movil.addEventListener("change", pintar);
    pintar();
    quitar.push(() => {
      boton.removeEventListener("click", alClic);
      marco.removeEventListener("click", alSeguirEnlace);
      document.removeEventListener("keydown", alTecla);
      movil.removeEventListener("change", pintar);
    });
  }
  return () => {
    for (const q of quitar) q();
  };
}
