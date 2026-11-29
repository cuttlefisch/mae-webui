// SPDX-License-Identifier: GPL-3.0-or-later
// El marco compartido por el editor y el lector (ADR-0019; del spike de UX, ronda 2): las pestañas de
// plegar las columnas, recordadas con las claves del sitio de referencia (el de Quartz). El modo y las paletas son
// el componente de MAE (vendor/mae-sitio/router.js, themeControls).
import { crearIcono } from "./iconos.ts";

const raiz = document.documentElement;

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
    if (leer(clase) === "1") raiz.classList.add(clase);
  }
}

/**
 * Hasta qué ancho cada columna es un cajón que se abre encima, en vez de una columna (estilos.css: los
 * mismos anchos). El panel derecho lo es antes: entre 761 y 1279 px quedan la lista de páginas y el
 * texto, que si no se queda en un tercio de la ventana.
 */
export const CAJON_HASTA = { izq: 760, der: 1279 } as const;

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
  const lados = [
    { lado: "izq", clase: CLAVES_PANEL.izq, nombre: "las páginas" },
    { lado: "der", clase: CLAVES_PANEL.der, nombre: "el panel derecho" },
  ] as const;
  const quitar: (() => void)[] = [];
  const pintores: (() => void)[] = [];
  for (const { lado, clase, nombre } of lados) {
    const boton = document.getElementById(`plegar-${lado}`);
    if (!boton) continue;
    boton.hidden = false;
    boton.replaceChildren(crearIcono(lado === "izq" ? "panel-izq" : "panel-der"));
    const clave = lado === "izq" ? "izqMovil" : "derMovil";
    const movil = cajones[lado];
    const pintar = () => {
      const abierto = movil.matches
        ? marco.dataset[clave] === "abierto"
        : !raiz.classList.contains(clase);
      boton.setAttribute("aria-expanded", String(abierto));
      boton.setAttribute("aria-label", `${abierto ? "Ocultar" : "Mostrar"} ${nombre}`);
    };
    pintores.push(pintar);
    const alClic = () => {
      if (movil.matches) {
        const otro = lado === "izq" ? "derMovil" : "izqMovil";
        Reflect.deleteProperty(marco.dataset, otro);
        if (marco.dataset[clave] === "abierto") Reflect.deleteProperty(marco.dataset, clave);
        else marco.dataset[clave] = "abierto";
      } else {
        const oculto = raiz.classList.toggle(clase);
        guardar(clase, oculto ? "1" : null);
      }
      for (const p of pintores) p();
    };
    // En el cajón (pantalla estrecha), seguir un enlace de dentro lo cierra: lo que se abre (una
    // página, el índice) queda a la vista, no debajo del cajón. Lo mismo un control que abre algo encima
    // de la página ([data-cierra-cajon]: «Nueva página» y su diálogo; flujo 14 a 390).
    const alSeguirEnlace = (e: MouseEvent) => {
      if (!movil.matches || marco.dataset[clave] !== "abierto") return;
      const objetivo = e.target instanceof Element ? e.target : null;
      if (!objetivo?.closest("a[href], [data-cierra-cajon]") || !objetivo.closest(`.col-${lado}`))
        return;
      Reflect.deleteProperty(marco.dataset, clave);
      for (const p of pintores) p();
    };
    boton.addEventListener("click", alClic);
    marco.addEventListener("click", alSeguirEnlace);
    movil.addEventListener("change", pintar);
    pintar();
    quitar.push(() => {
      boton.removeEventListener("click", alClic);
      marco.removeEventListener("click", alSeguirEnlace);
      movil.removeEventListener("change", pintar);
    });
  }
  return () => {
    for (const q of quitar) q();
  };
}
