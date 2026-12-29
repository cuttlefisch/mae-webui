// SPDX-License-Identifier: GPL-3.0-or-later
// Las propiedades del nodo en la cabecera (ADR-0016, enmienda 2): una tabla de clave y
// valor. El valor se cambia en su campo (sale al confirmarlo: Intro o salir del campo), una propiedad
// se quita con su botón, y una nueva se añade con su clave y su valor. Las de MAE (en una KB
// org-literal-v1: ID, KIND y ROAM_ALIASES) se enseñan sin poder cambiarlas. Lo que un fichero org no
// puede llevar se dice y no sale (lo valida también el SharedWorker). De solo lectura o parado, nada
// se puede cambiar. Lo que cambia otro no pisa el campo en el que se está escribiendo.
import { CampoInvalido, claveGuardada, comprobarPropiedad, type Propiedad } from "./campos.ts";
import type { Fichas } from "./fichas.ts";
import type { NodoEnPestana } from "./pestana.ts";
import { UNSENT_TEXT_ATTR } from "./texto-sin-mandar.ts";

interface Fila {
  tr: HTMLTableRowElement;
  nombre: HTMLTableCellElement;
  valor: HTMLInputElement;
  quitar: HTMLButtonElement;
  deMae: boolean;
  /** El valor de una que pone MAE, como texto (parte línea: un id entero no cabía en el campo). */
  fixedText: HTMLSpanElement | undefined;
  /** Lo escrito en el valor aún sin confirmar (o que no se pudo poner): pintar no lo pisa. */
  sucio: boolean;
}

export function montarPropiedades(raiz: HTMLElement, nodo: NodoEnPestana): Fichas {
  const doc = raiz.ownerDocument;
  raiz.classList.add("propiedades");
  const nombre = doc.createElement("span");
  // Solo para el lector de pantalla (nombra la tabla): a la vista ya lo dice el título de la sección,
  // «Propiedades», justo encima.
  nombre.className = "conjunto-nombre oculto-visual";
  nombre.id = `${raiz.id}-nombre`;
  nombre.textContent = "Propiedades";
  const tabla = doc.createElement("table");
  tabla.setAttribute("aria-labelledby", nombre.id);
  const cuerpo = doc.createElement("tbody");
  tabla.append(cuerpo);
  const aviso = doc.createElement("span");
  aviso.className = "conjunto-aviso";
  aviso.id = `${raiz.id}-aviso`;
  aviso.setAttribute("aria-live", "polite");
  const nueva = doc.createElement("div");
  nueva.className = "propiedad-nueva";
  const claveNueva = campo("Clave de la propiedad nueva", "clave…");
  const valorNuevo = campo("Valor de la propiedad nueva", "valor…");
  const anadir = doc.createElement("button");
  anadir.type = "button";
  anadir.textContent = "Añadir";
  anadir.setAttribute("aria-label", "Añadir la propiedad");
  nueva.append(claveNueva, valorNuevo, anadir);
  raiz.replaceChildren(nombre, tabla, nueva, aviso);

  function campo(etiqueta: string, pista: string): HTMLInputElement {
    const c = doc.createElement("input");
    c.type = "text";
    c.autocomplete = "off";
    c.placeholder = pista;
    c.setAttribute("aria-label", etiqueta);
    c.setAttribute("aria-describedby", aviso.id);
    c.setAttribute(UNSENT_TEXT_ATTR, "");
    c.addEventListener("input", () => {
      if (aviso.textContent) decir("");
    });
    return c;
  }

  const bloqueado = () => nodo.modo.soloLectura || nodo.modo.parado !== undefined;
  // La clave como se enseña: en una KB nativa MAE la guarda en minúsculas y la escribe en mayúsculas.
  const mostrar = (clave: string) => (nodo.campos.orgLiteral ? clave : clave.toUpperCase());
  let mal: HTMLInputElement | undefined;
  const decir = (mensaje: string, donde?: HTMLInputElement) => {
    aviso.textContent = mensaje;
    mal?.removeAttribute("aria-invalid");
    mal = mensaje === "" ? undefined : donde;
    mal?.setAttribute("aria-invalid", "true");
  };
  /** Comprueba y, si se puede, pone (null: quita). Si salió. */
  const poner = (clave: string, valor: string | null, donde: HTMLInputElement): boolean => {
    try {
      comprobarPropiedad(
        nodo.campos.orgLiteral,
        nodo.propiedades().map((p) => p.clave),
        clave,
        valor,
      );
    } catch (error) {
      if (!(error instanceof CampoInvalido)) throw error;
      decir(error.message, donde);
      return false;
    }
    decir("");
    nodo.ponerPropiedad(clave, valor);
    return true;
  };

  const filas = new Map<string, Fila>();
  const crearFila = (p: Propiedad): Fila => {
    const tr = doc.createElement("tr");
    const th = doc.createElement("th");
    th.scope = "row";
    const td = doc.createElement("td");
    const valor = doc.createElement("input");
    valor.type = "text";
    valor.autocomplete = "off";
    valor.setAttribute("aria-describedby", aviso.id);
    const quitar = doc.createElement("button");
    quitar.type = "button";
    quitar.textContent = "×";
    const tdQuitar = doc.createElement("td");
    tdQuitar.append(quitar);
    let fixedText: HTMLSpanElement | undefined;
    if (p.deMae) {
      // Las que pone MAE no se editan: su valor, como texto, entero (un campo lo cortaba).
      valor.readOnly = true;
      fixedText = doc.createElement("span");
      fixedText.className = "valor-de-mae";
      fixedText.title = "la pone MAE";
      td.append(fixedText);
      quitar.hidden = true;
    } else {
      td.append(valor);
    }
    tr.append(th, td, tdQuitar);
    const fila: Fila = { tr, nombre: th, valor, quitar, deMae: p.deMae, fixedText, sucio: false };
    // Sale al confirmarlo (Intro o salir del campo), no a cada letra. No con "change": Firefox no lo
    // da si lo escrito es igual a lo del último "change", aunque otro lo cambiara entretanto.
    const confirmar = () => {
      // Un blur por pintar (quitar o mover la fila) no es quien edita confirmando.
      if (pintando) return;
      if (fila.sucio) fila.sucio = !poner(p.clave, valor.value, valor);
    };
    valor.addEventListener("keydown", (e) => {
      // Safari da el Intro que cierra una composición con isComposing falso y keyCode 229.
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      confirmar();
    });
    valor.addEventListener("blur", confirmar);
    valor.addEventListener("input", () => {
      fila.sucio = true;
      if (aviso.textContent) decir("");
    });
    quitar.addEventListener("click", () => {
      // La fila ya no estará: pintar deja el foco en la clave nueva.
      poner(p.clave, null, claveNueva);
    });
    return fila;
  };

  let pintando = false;
  const pintar = () => {
    const antes = pintando;
    pintando = true;
    try {
      pintarYa();
    } finally {
      pintando = antes;
    }
  };
  const pintarYa = () => {
    const cerrado = bloqueado();
    const activo = doc.activeElement;
    const lista = nodo.propiedades();
    const vistas = new Set(lista.map((p) => p.clave));
    for (const [clave, f] of filas) {
      if (vistas.has(clave)) continue;
      const teniaFoco = f.tr.contains(activo);
      // Otro la quitó: lo que se escribía en ella se deja (el blur de quitarla llega con
      // `pintando`: no la vuelve a poner).
      f.tr.remove();
      filas.delete(clave);
      if (teniaFoco) claveNueva.focus();
    }
    lista.forEach((p, i) => {
      let f = filas.get(p.clave);
      if (f?.deMae !== p.deMae) {
        f?.tr.remove();
        f = crearFila(p);
        filas.set(p.clave, f);
      }
      f.nombre.textContent = mostrar(p.clave);
      f.valor.setAttribute("aria-label", `Valor de ${mostrar(p.clave)}`);
      f.quitar.setAttribute("aria-label", `Quitar la propiedad ${mostrar(p.clave)}`);
      // Lo que se está escribiendo (sin confirmar, o que no se pudo poner) no se pisa con lo que
      // cambió otro; con el foco pero sin nada suyo, se ve lo de ahora.
      if (!(f.sucio && activo === f.valor)) {
        f.valor.value = p.valor;
        f.sucio = false;
      }
      if (f.fixedText) f.fixedText.textContent = p.valor;
      if (!p.deMae) f.valor.readOnly = cerrado;
      f.quitar.disabled = cerrado;
      // En su sitio, sin mover la fila si ya está (moverla le quitaría el foco).
      const aqui = cuerpo.children[i];
      if (aqui !== f.tr) cuerpo.insertBefore(f.tr, aqui ?? null);
    });
    claveNueva.disabled = cerrado;
    valorNuevo.disabled = cerrado;
    anadir.disabled = cerrado;
  };

  const anadirNueva = () => {
    const clave = claveNueva.value.trim();
    if (clave === "") {
      claveNueva.focus();
      return;
    }
    const claves = nodo.propiedades().map((p) => p.clave);
    if (claves.includes(claveGuardada(clave, nodo.campos.orgLiteral, claves))) {
      decir(`ya hay una propiedad ${clave}: cambia su valor en su fila`, claveNueva);
      return;
    }
    if (!poner(clave, valorNuevo.value, claveNueva)) return;
    claveNueva.value = "";
    valorNuevo.value = "";
    claveNueva.focus();
  };
  anadir.addEventListener("click", anadirNueva);
  for (const c of [claveNueva, valorNuevo]) {
    c.addEventListener("keydown", (e) => {
      // Safari da el Intro que cierra una composición con isComposing falso y keyCode 229.
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      anadirNueva();
    });
  }
  pintar();
  return { pintar };
}
