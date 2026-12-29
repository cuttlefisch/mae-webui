// SPDX-License-Identifier: GPL-3.0-or-later
// El marco compartido por el editor y el lector (ADR-0019; del spike de UX, ronda 2): las pestañas de
// plegar las columnas, recordadas con las claves del sitio de referencia (el de Quartz). El modo y las paletas son
// el componente de MAE (vendor/mae-sitio/router.js, themeControls).
import {
  readStorage,
  removeStorage,
  storageOrNone,
  writeStorage,
} from "../editor/almacen-navegador.ts";
import { uiLanguage } from "../editor/idioma.ts";
import { HEADER_TEXT, type HeaderText } from "../editor/textos-cabecera.ts";
import { crearIcono } from "./iconos.ts";

// La raíz del documento, al usarla (las pruebas importan las funciones puras de aquí sin documento).
const raiz = (): HTMLElement => document.documentElement;

function guardar(clave: string, valor: string | null): void {
  // Sin almacenamiento: solo esta vez.
  const almacen = storageOrNone(() => localStorage);
  if (valor === null) removeStorage(almacen, clave);
  else writeStorage(almacen, clave, valor);
}

function leer(clave: string): string | null {
  return readStorage(
    storageOrNone(() => localStorage),
    clave,
  );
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

/** Las columnas del marco (sus clases). */
export type Columna = "col-izq" | "col-centro" | "col-der";

/**
 * Lo que queda detrás de un cajón abierto, inerte (inert): con el velo encima, no se pulsa, no se
 * enfoca y no lo anuncia un lector de pantalla, como detrás de un diálogo. El cajón y la cabecera (con
 * su pestaña), no. Abierto el de las páginas, el centro y la columna derecha; abierto el derecho, la
 * columna de las páginas y el centro.
 */
export function inertBehind(open: { izq: boolean; der: boolean }): ReadonlySet<Columna> {
  if (open.izq) return new Set(["col-centro", "col-der"]);
  if (open.der) return new Set(["col-izq", "col-centro"]);
  return new Set();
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
  // Lo de detrás de un cajón abierto, inerte (inertBehind); cerrado, o en pantalla ancha, nada.
  const ponerInerte = () => {
    const tras = inertBehind({
      izq: cajones.izq.matches && marco.dataset["izqMovil"] === "abierto",
      der: cajones.der.matches && marco.dataset["derMovil"] === "abierto",
    });
    for (const c of ["col-izq", "col-centro", "col-der"] as const) {
      const el = marco.querySelector(`:scope > .${c}`);
      if (el) el.toggleAttribute("inert", tras.has(c));
    }
  };
  pintores.push(ponerInerte);
  // Una vista sin columna derecha (el índice, las plantas…): su cajón, si estaba abierto, se cierra; si
  // no, el velo taparía la vista sin nada encima.
  const sinDerecha = new MutationObserver(() => {
    if (!marco.hasAttribute("data-sin-derecha") || marco.dataset["derMovil"] !== "abierto") return;
    Reflect.deleteProperty(marco.dataset, "derMovil");
    for (const p of pintores) p();
  });
  sinDerecha.observe(marco, { attributes: true, attributeFilter: ["data-sin-derecha"] });
  quitar.push(() => {
    sinDerecha.disconnect();
  });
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
    const alCambiar = () => {
      for (const p of pintores) p();
    };
    movil.addEventListener("change", alCambiar);
    pintar();
    quitar.push(() => {
      boton.removeEventListener("click", alClic);
      marco.removeEventListener("click", alSeguirEnlace);
      document.removeEventListener("keydown", alTecla);
      movil.removeEventListener("change", alCambiar);
    });
  }
  ponerInerte();
  return () => {
    for (const q of quitar) q();
  };
}
