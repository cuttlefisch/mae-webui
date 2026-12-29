// SPDX-License-Identifier: GPL-3.0-or-later
// La clave para editar en la cabecera de la carcasa (ADR-0017, enmiendas del 2026-11-21 y del
// 2026-12-04): si este navegador tiene la clave de la cuenta («Clave lista»: se abre sola al editar) o
// no («Clave ausente»: lo escrito espera). Sin ella, «Abrir mi clave con su copia» (la copia y la frase,
// que van al SharedWorker, que la guarda en este navegador, y se borran de la página en el acto) y el
// enlace a «Tu clave de MAE» para crearla. Solo en una KB en la que el editor firma, y no a quien solo
// lee (papel-kb.ts). Todo con textContent: nada se lee como marcado.
import { type ClienteClave, type DeClave, MAX_COPIA } from "./clave-trabajador.ts";
import { crearIcono } from "../componentes/iconos.ts";
import { mountFilePicker } from "./file-picker.ts";
import { keyControlShown } from "./papel-kb.ts";
import { huellaCorta, pareceCopia, TEXTOS_CLAVE as T } from "./textos-clave.ts";

/**
 * Cuánto se espera la respuesta al abrir la clave: más que lo que tarda mae-crypto en cargarse y en
 * derivar la frase (Argon2id, 64 MiB: un par de segundos en un portátil), con holgura.
 */
export const PLAZO_ABRIR_MS = 30_000;

type EstadoClave = Extract<DeClave, { t: "clave/estado" }>;

/**
 * Si la clave de la cuenta está a mano: abierta, o guardada en este navegador (la vinculada si se
 * sabe; si no, cualquiera de la cuenta).
 */
export function claveLista(m: EstadoClave): boolean {
  if (m.estado.abierta) return true;
  const aqui = m.dispositivo ?? [];
  return m.vinculada !== undefined ? aqui.includes(m.vinculada) : aqui.length > 0;
}

/** Un campo con su etiqueta («obligatorio» a la vista) y su ayuda debajo (aria-describedby). */
function campo(control: HTMLInputElement, etiqueta: string, ayuda: string): { caja: HTMLElement } {
  const caja = document.createElement("div");
  caja.className = "clave-campo";
  const et = document.createElement("label");
  et.htmlFor = control.id;
  et.append(etiqueta, " ");
  const ob = document.createElement("span");
  ob.className = "obligatorio";
  ob.textContent = `(${T.obligatorio})`;
  et.append(ob);
  const p = document.createElement("p");
  p.className = "clave-ayuda";
  p.id = `${control.id}-ayuda`;
  p.textContent = ayuda;
  control.setAttribute("aria-describedby", p.id);
  control.required = true;
  caja.append(et, control, p);
  return { caja };
}

/** La clave de la cabecera, montada: lo que la carcasa le dice después. */
export interface KeyControl {
  /** Si se puede escribir en la KB (papel-kb.ts, writesKb), o undefined si aún no se sabe. */
  setWrites(writes: boolean | undefined): void;
  /** El enlace a la página de la clave, con la vista de ahora para volver (app.ts). */
  enlace(href: string): void;
}

export function montarClave(
  donde: HTMLElement,
  cliente: ClienteClave,
  /** La página de la clave («Tu clave de MAE»): crearla, su copia, olvidarla. */
  paginaClave?: string,
): KeyControl {
  // Como el selector de las KB: en la cabecera, una línea («Clave lista» o «Clave ausente»); lo demás,
  // en un desplegable encima de la página.
  const zona = document.createElement("details");
  zona.id = "clave-editar";
  zona.hidden = true;
  const resumen = document.createElement("summary");
  resumen.id = "clave-resumen";
  // El candado (solo a la vista), «Clave » (en el teléfono, oculto) y el estado: el nombre accesible
  // sigue siendo «Clave lista» o «Clave ausente»; en el teléfono se lee el candado y la palabra.
  const pintarResumen = (lista: boolean) => {
    const prefijo = document.createElement("span");
    prefijo.className = "clave-prefijo";
    prefijo.textContent = T.prefijo;
    const palabra = document.createElement("span");
    palabra.className = "clave-palabra";
    palabra.textContent = lista ? T.palabraLista : T.palabraFalta;
    resumen.replaceChildren(crearIcono(lista ? "candado-abierto" : "candado"), prefijo, palabra);
  };
  pintarResumen(false);
  const panel = document.createElement("div");
  panel.id = "panel-clave";
  const estado = document.createElement("span");
  estado.id = "clave-estado";
  estado.setAttribute("role", "status");
  const queEs = document.createElement("p");
  queEs.id = "clave-que-es";
  queEs.className = "clave-ayuda";
  queEs.textContent = T.queEs;
  const listaAqui = document.createElement("p");
  listaAqui.id = "clave-lista-aqui";
  listaAqui.className = "clave-ayuda";
  listaAqui.textContent = T.listaAqui;
  const abrir = document.createElement("button");
  abrir.type = "button";
  abrir.id = "clave-abrir";
  abrir.textContent = T.abrirDeCopia;

  const formulario = document.createElement("form");
  formulario.id = "clave-formulario";
  formulario.hidden = true;
  // La validación, nuestra: el globo del navegador no dice qué falta ni se ve igual en todos.
  formulario.noValidate = true;
  const copia = document.createElement("input");
  copia.type = "file";
  copia.id = "clave-copia";
  copia.accept = ".json,application/json";
  const frase = document.createElement("input");
  frase.type = "password";
  frase.id = "clave-frase";
  // Un gestor de contraseñas puede rellenarla (es donde la página de la clave aconseja guardarla).
  frase.autocomplete = "current-password";
  const error = document.createElement("p");
  error.id = "clave-error";
  error.setAttribute("role", "alert");
  error.hidden = true;
  const enviar = document.createElement("button");
  enviar.type = "submit";
  enviar.textContent = T.abrir;
  const cancelar = document.createElement("button");
  cancelar.type = "button";
  cancelar.textContent = T.cancelar;
  const botones = document.createElement("div");
  botones.className = "clave-botones";
  botones.append(enviar, " ", cancelar);
  const cajaCopia = campo(copia, T.etiquetaCopia, T.ayudaCopia).caja;
  // El botón en el idioma de la interfaz en lugar del control nativo (file-picker.ts): el foco va a él.
  const elegirCopia = mountFilePicker(copia, { choose: T.elegirCopia, none: T.ningunFichero });
  elegirCopia.button.setAttribute(
    "aria-describedby",
    `${copia.id}-ayuda ${elegirCopia.button.getAttribute("aria-describedby") ?? ""}`.trim(),
  );
  formulario.append(cajaCopia, campo(frase, T.etiquetaFrase, T.ayudaFrase).caja, error, botones);
  const enlacePagina = document.createElement("a");
  enlacePagina.id = "clave-a-pagina";
  enlacePagina.textContent = T.prepararla;
  if (paginaClave !== undefined) enlacePagina.href = paginaClave;
  const sinClave = document.createElement("p");
  sinClave.id = "clave-sin-clave";
  sinClave.className = "clave-ayuda";
  sinClave.append(T.sinClave, " ", enlacePagina, ".");
  sinClave.hidden = paginaClave === undefined;

  panel.append(estado, queEs, listaAqui, abrir, formulario, sinClave);
  zona.append(resumen, panel);
  // Delante de la barra de la sesión (#sesion), en la misma fila: la cabecera no crece.
  const sesion = donde.querySelector("#sesion");
  if (sesion) sesion.prepend(zona, " ");
  else donde.append(zona);

  const borrar = () => {
    copia.value = "";
    elegirCopia.refresh();
    frase.value = "";
  };
  /** El error, en el formulario (si está a la vista) y con el foco en el campo que lo arregla. */
  const decir = (mensaje: string, foco?: HTMLElement) => {
    if (formulario.hidden) {
      estado.textContent = mensaje;
    } else {
      error.textContent = mensaje;
      error.hidden = false;
    }
    zona.dataset["estado"] = "error";
    zona.open = true;
    foco?.focus();
  };
  /** Lo que dice el estado con la clave como está (para volver a ello tras «Abriendo…»). */
  let textoEstado = "";
  let estadoClave: "lista" | "falta" = "falta";
  const callar = () => {
    error.textContent = "";
    error.hidden = true;
    zona.dataset["estado"] = estadoClave;
  };
  let abriendo = false;
  let plazo: ReturnType<typeof setTimeout> | undefined;
  /** Se acabó de abrir (bien, mal o sin respuesta): el botón otra vez, y el estado como estaba. */
  const terminar = () => {
    abriendo = false;
    enviar.disabled = false;
    if (plazo !== undefined) clearTimeout(plazo);
    plazo = undefined;
    if (estado.textContent === T.abriendo) estado.textContent = textoEstado;
  };
  /** Si el editor firma en la KB (lo último que dijo el SharedWorker) y si se puede escribir en ella. */
  let firma: boolean | undefined;
  let escribe: boolean | undefined;
  // Solo donde el editor firma (o aún no se sabe: entonces, como si sí), y no a quien solo lee.
  const pintarZona = () => {
    zona.hidden = !keyControlShown(firma, escribe);
  };
  const pintar = (m: EstadoClave) => {
    firma = m.firma;
    pintarZona();
    const e = m.estado;
    const lista = claveLista(m);
    pintarResumen(lista);
    resumen.title = e.abierta ? e.huella : "";
    estadoClave = lista ? "lista" : "falta";
    textoEstado = e.abierta
      ? T.abierta(huellaCorta(e.huella))
      : e.motivo !== undefined
        ? T.motivos[e.motivo]
        : lista
          ? T.lista
          : T.falta;
    estado.textContent = textoEstado;
    if (lista) {
      formulario.hidden = true;
      borrar();
      callar();
      terminar();
    }
    queEs.hidden = lista;
    listaAqui.hidden = !lista;
    abrir.hidden = lista || !formulario.hidden;
    zona.dataset["estado"] = estadoClave;
  };
  cliente.alEstado = pintar;
  cliente.alError = (mensaje) => {
    terminar();
    // La frase se vuelve a escribir; el fichero elegido se queda (lo más probable: la frase).
    decir(mensaje, formulario.hidden ? undefined : frase);
  };
  if (cliente.estado) pintar(cliente.estado);

  abrir.addEventListener("click", () => {
    formulario.hidden = false;
    abrir.hidden = true;
    callar();
    elegirCopia.button.focus();
  });
  cancelar.addEventListener("click", () => {
    borrar();
    callar();
    terminar();
    formulario.hidden = true;
    abrir.hidden = false;
  });
  copia.addEventListener("change", callar);
  formulario.addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (abriendo) return;
    callar();
    const fichero = copia.files?.[0];
    if (fichero === undefined) {
      decir(T.faltaCopia, elegirCopia.button);
      return;
    }
    const f = frase.value;
    if (f === "") {
      decir(T.faltaFrase, frase);
      return;
    }
    frase.value = "";
    const fallo = (mensaje: string) => {
      terminar();
      decir(mensaje, elegirCopia.button);
    };
    // Lo que no puede ser una copia por su tamaño no se lee (un fichero enorme colgaría la página).
    if (fichero.size > MAX_COPIA) {
      fallo(T.demasiadoGrande);
      return;
    }
    abriendo = true;
    enviar.disabled = true;
    estado.textContent = T.abriendo;
    plazo = setTimeout(() => {
      if (!abriendo) return;
      terminar();
      decir(T.sinRespuesta, frase);
    }, PLAZO_ABRIR_MS);
    void fichero.text().then(
      (texto) => {
        // Lo que no es una copia se dice aquí, en seguida; lo demás lo comprueba mae-crypto.
        if (!pareceCopia(texto)) {
          fallo(T.noEsCopia);
          return;
        }
        cliente.abrir(texto, f);
      },
      () => {
        fallo(T.noSeLee);
      },
    );
  });

  return {
    setWrites(w) {
      escribe = w;
      pintarZona();
    },
    enlace(href) {
      enlacePagina.href = href;
    },
  };
}
