// SPDX-License-Identifier: GPL-3.0-or-later
// El centro de la vista de un nodo (la plantilla t-nodo), lectura primero: sus textos, la página
// compuesta a lo ancho con su título, el tiempo de lectura y «Contraer todo»; «Editar» enseña el editor y
// su barra, «Hecho» vuelve. El modo, por pestaña; la vista previa al lado (editando), por navegador. La
// lógica, en modo-pagina.ts; aquí, solo el DOM. vista-nodo.ts lo monta y le da el editor al abrirse.
import type { EditorView } from "@codemirror/view";
import { crearIcono } from "../componentes/iconos.ts";
import { uiLanguage } from "./idioma.ts";
import {
  escapeLeavesEditing,
  modeFromUrl,
  pageLayout,
  type PageMode,
  readingMinutes,
  savePageMode,
  urlForMode,
} from "./modo-pagina.ts";
import { PAGE_TEXT } from "./textos-pagina.ts";
import { pintorDeMarco } from "./vista-previa.ts";
import { mountLinkPreview } from "./vista-enlace.ts";

/** La clave con que se recuerda si se ve la vista previa al editar (en este navegador). */
export const CLAVE_VISTA_PREVIA = "mae-web-vista-previa";

function deLaPestana(): Storage | undefined {
  try {
    return sessionStorage;
  } catch {
    return undefined;
  }
}
function delNavegador(): Storage | undefined {
  try {
    return localStorage;
  } catch {
    return undefined;
  }
}
function leer(almacen: Storage | undefined, clave: string): string | null {
  try {
    return almacen?.getItem(clave) ?? null;
  } catch {
    return null;
  }
}
function guardar(almacen: Storage | undefined, clave: string, valor: string): void {
  try {
    almacen?.setItem(clave, valor);
  } catch {
    // Sin almacenamiento: solo esta vez.
  }
}

/** Los textos fijos del centro (t-nodo), del catálogo en el idioma de la interfaz. */
function ponerTextos(centro: HTMLElement): void {
  const t = PAGE_TEXT[uiLanguage()];
  const el = (sel: string) => centro.querySelector<HTMLElement>(sel);
  const rotulo = (sel: string, texto: string, pista: string) => {
    const b = el(sel);
    if (!b) return;
    b.setAttribute("aria-label", texto);
    b.title = pista;
    const r = b.querySelector(".rotulo");
    if (r) r.textContent = texto;
  };
  el("#barra")?.setAttribute("aria-label", t.toolbarLabel);
  el("#barra-vista")?.setAttribute("aria-label", t.viewGroup);
  rotulo("#modo-formato", t.formatted, t.formattedHint);
  rotulo("#ver-vista-previa", t.preview, t.previewHint);
  el("#cabecera-nodo")?.setAttribute("aria-label", t.titleRegion);
  const etiqueta = el('label[for="titulo"]');
  if (etiqueta) etiqueta.textContent = t.titleLabel;
  el("#panel-vista-previa")?.setAttribute("aria-label", t.renderedRegion);
  const copia = el("#guardar-copia");
  if (copia) copia.textContent = t.saveCopy;
  const boton = (sel: string, texto: string, pista: string) => {
    const b = el(sel);
    if (!b) return;
    b.textContent = texto;
    b.title = pista;
  };
  boton("#editar-pagina", t.edit, t.editHint);
  boton("#terminar-edicion", t.done, t.doneHint);
  boton("#plegar-todo", t.collapseAll, t.collapseAllHint);
}

export interface CentroLectura {
  pintor: ReturnType<typeof pintorDeMarco>;
  /** El editor ya está: «Editar» se activa, y al editar se le da el foco. */
  abierta(vista: EditorView): void;
  /** El título de la página (el h1 de la lectura); vacío, el id del nodo. */
  titulo(texto: string): void;
  /** Si se está leyendo (no editando). */
  leyendo(): boolean;
  /** Suelta lo que escucha fuera del centro (atrás y adelante, Escape): al desmontar la vista. */
  soltar(): void;
}

/** Cuánto espera «Hecho» a que salga lo escrito antes de volver a leer (nada se pierde: el editor sigue). */
export const DONE_WAIT_MS = 15_000;

/** Lo que es de un diálogo o de un menú abierto: allí, Escape es suyo. */
const DIALOGO_O_MENU =
  "dialog, wa-dialog, [role=dialog], [role=menu], [role=listbox], wa-dropdown, .cm-panel, .cm-tooltip";

/** Monta el centro en `centro` (la plantilla t-nodo ya puesta) para el nodo `idNodo`. */
export function montarLectura(centro: HTMLElement, idNodo: string): CentroLectura {
  const t = PAGE_TEXT[uiLanguage()];
  const buscar = (sel: string): HTMLElement => {
    const e = centro.querySelector<HTMLElement>(sel);
    if (e === null) throw new Error(`el centro de la página no tiene ${sel}`);
    return e;
  };
  ponerTextos(centro);
  const elTituloLectura = buscar("#titulo-vista");
  elTituloLectura.textContent = idNodo;
  let vista: EditorView | undefined;

  // Lo pintado da el tiempo de lectura (bajo el título) y el botón de plegar todo.
  const elTiempo = buscar("#tiempo-lectura");
  const plegarTodo = buscar("#plegar-todo");
  // Su flecha, la nuestra (Web Awesome no pinta iconos aquí: web-awesome.ts).
  const flecha = crearIcono("abajo");
  flecha.setAttribute("slot", "start");
  const pintor = pintorDeMarco(buscar("#vista-previa"), buscar("#vista-previa-estado"), (p) => {
    const minutos = readingMinutes(p.words);
    elTiempo.hidden = minutos === 0;
    elTiempo.textContent = minutos === 0 ? "" : t.readingTime(minutos);
    plegarTodo.hidden = p.sections === 0;
    const desplegar = p.collapseAll === "expand";
    plegarTodo.replaceChildren(flecha, desplegar ? t.expandAll : t.collapseAll);
    plegarTodo.title = desplegar ? t.expandAllHint : t.collapseAllHint;
    plegarTodo.setAttribute("aria-expanded", String(!desplegar));
  });
  plegarTodo.addEventListener("click", () => {
    pintor.plegarTodo();
  });

  // Leyendo o editando; editando, la vista previa al lado si se pidió. Cambiar de modo solo enseña y
  // oculta: el editor sigue montado, con lo escrito y no enviado.
  const botonVistaPrevia = buscar("#ver-vista-previa");
  const botonEditar = buscar("#editar-pagina");
  const botonHecho = buscar("#terminar-edicion");
  const ahora = {
    // El modo, el de la dirección (?modo=editar): «Atrás» desde editar vuelve a leer.
    modo: modeFromUrl(location.href),
    alLado: leer(delNavegador(), CLAVE_VISTA_PREVIA) === "1",
  };
  const pintarVista = () => {
    const l = pageLayout(ahora.modo, ahora.alLado);
    botonVistaPrevia.setAttribute("aria-pressed", String(ahora.alLado));
    buscar("#zona-edicion").dataset["vista"] = l.zone;
    buscar("#panel-vista-previa").hidden = !l.rendered;
    buscar("#editor").hidden = !l.editor;
    // El título: leyendo, el h1 de la página (parte líneas, como el del sitio); editando, el campo, y
    // el h1 solo para el lector de pantalla.
    buscar("#titulo").hidden = !l.editor;
    elTituloLectura.classList.toggle("oculto-visual", l.editor);
    // «Editar» y «Hecho», en el mismo sitio: una de las dos; «Contraer todo», solo leyendo.
    botonEditar.hidden = !l.readingActions;
    botonHecho.hidden = l.readingActions;
    plegarTodo.classList.toggle("oculto-editando", !l.readingActions);
    elTiempo.classList.toggle("oculto-editando", !l.readingActions);
    // La caja primero y la barra después: barraConTeclado (iconos.ts) mira el hidden de la barra, y
    // entonces ya se ven sus botones.
    buscar("#barra-edicion").hidden = !l.toolbar;
    buscar("#barra").hidden = !l.toolbar;
    pintor.leer(ahora.modo === "reading");
    vista?.requestMeasure();
  };
  pintarVista();
  const cambiarModo = (modo: PageMode) => {
    if (ahora.modo === modo) return;
    ahora.modo = modo;
    savePageMode(deLaPestana(), modo);
    pintarVista();
    if (modo === "editing") vista?.focus();
    else botonEditar.focus();
  };
  const ruta = location.pathname;
  /** Lo escrito aún no ha salido (la cabecera lo dice en #estado, data-pendiente). */
  const pendiente = () => document.getElementById("estado")?.dataset["pendiente"] === "true";
  /** Espera a que salga lo escrito, o a DONE_WAIT_MS (lo no enviado sigue en el editor, que no se cierra). */
  const cuandoGuardado = () =>
    new Promise<void>((listo) => {
      const estado = document.getElementById("estado");
      if (!pendiente() || !estado) {
        listo();
        return;
      }
      const fin = () => {
        observador.disconnect();
        clearTimeout(plazo);
        listo();
      };
      const observador = new MutationObserver(() => {
        if (!pendiente()) fin();
      });
      observador.observe(estado, { attributes: true, attributeFilter: ["data-pendiente"] });
      const plazo = setTimeout(fin, DONE_WAIT_MS);
    });
  let saliendo = false;
  /** «Hecho» (o Escape): espera a lo escrito, diciéndolo, y vuelve a leer; con «Atrás» si se entró con «Editar». */
  const terminar = async () => {
    if (ahora.modo !== "editing" || saliendo) return;
    saliendo = true;
    if (pendiente()) {
      botonHecho.setAttribute("disabled", "");
      botonHecho.textContent = t.savingBeforeDone;
      await cuandoGuardado();
      botonHecho.textContent = t.done;
      botonHecho.removeAttribute("disabled");
    }
    saliendo = false;
    // Mientras se esperaba, pudo cambiar (atrás, otra página): se mira otra vez.
    const modoAhora = (): PageMode => ahora.modo;
    if (location.pathname !== ruta || modoAhora() !== "editing") return;
    if ((history.state as { maeWebModo?: string } | null)?.maeWebModo === "editar") history.back();
    else {
      history.replaceState(history.state, "", urlForMode(location.href, "reading"));
      cambiarModo("reading");
    }
  };
  botonEditar.addEventListener("click", () => {
    if (ahora.modo === "editing") return;
    history.pushState({ maeWebModo: "editar" }, "", urlForMode(location.href, "editing"));
    cambiarModo("editing");
  });
  botonHecho.addEventListener("click", () => {
    void terminar();
  });
  // Atrás y adelante entre leer y editar la misma página (el enrutador no repinta: es la misma ruta).
  const alVolver = () => {
    if (location.pathname === ruta) cambiarModo(modeFromUrl(location.href));
  };
  const alTeclear = (e: KeyboardEvent) => {
    if (ahora.modo !== "editing") return;
    const dentro = e.target instanceof Element && e.target.closest(DIALOGO_O_MENU) !== null;
    if (
      escapeLeavesEditing({
        key: e.key,
        defaultPrevented: e.defaultPrevented,
        insideDialogOrMenu: dentro,
      })
    )
      void terminar();
  };
  addEventListener("popstate", alVolver);
  document.addEventListener("keydown", alTeclear);
  botonVistaPrevia.addEventListener("click", () => {
    ahora.alLado = !ahora.alLado;
    guardar(delNavegador(), CLAVE_VISTA_PREVIA, ahora.alLado ? "1" : "0");
    pintarVista();
  });

  // Las ayudas de lectura de la página compuesta: la vista previa de un enlace. Ampliar un diagrama
  // (rama m-ampliar) espera: movía nodos de la página a la del editor, y mae-org aún no deja pasar
  // ningún diagrama (lista-cerrada.ts), así que no tenía nada que ampliar.
  mountLinkPreview(pintor);
  return {
    pintor,
    abierta(v) {
      vista = v;
      botonEditar.removeAttribute("disabled");
      pintarVista();
    },
    titulo(texto) {
      elTituloLectura.textContent = texto || idNodo;
    },
    leyendo: () => ahora.modo === "reading",
    soltar() {
      removeEventListener("popstate", alVolver);
      document.removeEventListener("keydown", alTeclear);
    },
  };
}
