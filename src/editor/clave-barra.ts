// SPDX-License-Identifier: GPL-3.0-or-later
// La clave para editar en la cabecera de la carcasa (ADR-0017, enmienda del 2026-11-21): si está
// abierta (y cuál), «Abrir mi clave para editar» (la copia y la frase, que van al SharedWorker y se
// borran de la página en el acto) y «Olvidar mi clave». Solo en una KB en la que el editor firma.
// Todo con textContent: nada se lee como marcado.
import { type ClienteClave, type DeClave, MAX_COPIA } from "./clave-trabajador.ts";
import type { MotivoOlvido } from "./llavero.ts";
import { crearIcono } from "../componentes/iconos.ts";
import { mountFilePicker } from "./file-picker.ts";
import { huellaCorta, pareceCopia, TEXTOS_CLAVE as T } from "./textos-clave.ts";

const MOTIVOS: Record<MotivoOlvido, string> = {
  pedido: "Clave olvidada.",
  inactividad: "Clave olvidada tras 15 minutos sin editar.",
  "doce-horas": "Clave olvidada: pasaron 12 horas desde que la abriste.",
  sesion: "Clave olvidada: la sesión acabó.",
  principal: "Clave olvidada: la sesión cambió de cuenta.",
  "otra-cuenta": "Esa clave no es la de tu cuenta.",
};

/**
 * Cuánto se espera la respuesta al abrir la clave: más que lo que tarda mae-crypto en cargarse y en
 * derivar la frase (Argon2id, 64 MiB: un par de segundos en un portátil), con holgura.
 */
export const PLAZO_ABRIR_MS = 30_000;

/** La huella abreviada, para decir cuál está abierta sin ocupar la cabecera. */
const corta = huellaCorta;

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

export function montarClave(
  donde: HTMLElement,
  cliente: ClienteClave,
  /** La página de la clave («Tu clave de MAE»): para quien aún no tiene, o perdió la copia. */
  paginaClave?: string,
): void {
  // Como el selector de las KB: en la cabecera, una línea («Clave cerrada» o «Clave abierta»); lo
  // demás (para qué es, abrirla, olvidarla), en un desplegable encima de la página.
  const zona = document.createElement("details");
  zona.id = "clave-editar";
  zona.hidden = true;
  const resumen = document.createElement("summary");
  resumen.id = "clave-resumen";
  // El candado (solo a la vista), «Clave » (en el teléfono, oculto) y el estado: el nombre accesible
  // sigue siendo «Clave cerrada» o «Clave abierta»; en el teléfono se lee el candado y «Cerrada».
  const pintarResumen = (abierta: boolean) => {
    const prefijo = document.createElement("span");
    prefijo.className = "clave-prefijo";
    prefijo.textContent = "Clave ";
    const palabra = document.createElement("span");
    palabra.className = "clave-palabra";
    palabra.textContent = abierta ? "abierta" : "cerrada";
    resumen.replaceChildren(crearIcono(abierta ? "candado-abierto" : "candado"), prefijo, palabra);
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
  const abrir = document.createElement("button");
  abrir.type = "button";
  abrir.id = "clave-abrir";
  abrir.textContent = "Abrir mi clave para editar";
  const olvidar = document.createElement("button");
  olvidar.type = "button";
  olvidar.id = "clave-olvidar";
  olvidar.textContent = "Olvidar mi clave";
  olvidar.hidden = true;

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
  enviar.textContent = "Abrir";
  const cancelar = document.createElement("button");
  cancelar.type = "button";
  cancelar.textContent = "Cancelar";
  const botones = document.createElement("div");
  botones.className = "clave-botones";
  botones.append(enviar, " ", cancelar);
  // La copia recordada en este dispositivo (ADR-0017, enmienda del 2026-11-28): con ella, la frase
  // sola; sin ella, el fichero y la casilla para recordarla.
  const conRecordada = document.createElement("p");
  conRecordada.id = "clave-con-recordada";
  conRecordada.className = "clave-ayuda";
  conRecordada.textContent = T.abrirConFrase;
  const otroFichero = document.createElement("button");
  otroFichero.type = "button";
  otroFichero.id = "clave-otro-fichero";
  otroFichero.className = "boton-texto";
  otroFichero.textContent = T.usarOtroFichero;
  const cajaCopia = campo(copia, T.etiquetaCopia, T.ayudaCopia).caja;
  // El botón en español en lugar del control nativo (file-picker.ts): el foco va a él.
  const elegirCopia = mountFilePicker(copia, { choose: T.elegirCopia, none: T.ningunFichero });
  elegirCopia.button.setAttribute(
    "aria-describedby",
    `${copia.id}-ayuda ${elegirCopia.button.getAttribute("aria-describedby") ?? ""}`.trim(),
  );
  const recordar = document.createElement("input");
  recordar.type = "checkbox";
  recordar.id = "clave-recordar";
  // Marcada por omisión (decisión del equipo de desarrollo, 2026-11-28: «Ticked, opt out»): se
  // desmarca en un ordenador compartido, como dice su ayuda. Una prueba fija el valor.
  recordar.checked = true;
  const etRecordar = document.createElement("label");
  etRecordar.htmlFor = recordar.id;
  etRecordar.textContent = T.recordar;
  const ayudaRecordar = document.createElement("p");
  ayudaRecordar.className = "clave-ayuda";
  ayudaRecordar.id = "clave-recordar-ayuda";
  ayudaRecordar.textContent = T.ayudaRecordar;
  recordar.setAttribute("aria-describedby", ayudaRecordar.id);
  const cajaRecordar = document.createElement("div");
  cajaRecordar.className = "clave-recordar";
  cajaRecordar.append(recordar, " ", etRecordar, ayudaRecordar);
  const olvidarCopia = document.createElement("button");
  olvidarCopia.type = "button";
  olvidarCopia.id = "clave-olvidar-copia";
  olvidarCopia.className = "boton-texto";
  olvidarCopia.textContent = T.olvidarCopia;
  botones.append(" ", otroFichero, " ", olvidarCopia);
  formulario.append(
    conRecordada,
    cajaCopia,
    campo(frase, T.etiquetaFrase, T.ayudaFrase).caja,
    cajaRecordar,
    error,
    botones,
  );
  const sinClave = document.createElement("p");
  sinClave.id = "clave-sin-clave";
  sinClave.className = "clave-ayuda";
  if (paginaClave !== undefined) {
    const a = document.createElement("a");
    a.href = paginaClave;
    a.textContent = T.prepararla;
    sinClave.append(T.sinClave, " ", a, ".");
  } else {
    sinClave.hidden = true;
  }

  panel.append(estado, queEs, abrir, olvidar, formulario, sinClave);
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
  let estadoClave: "abierta" | "cerrada" = "cerrada";
  const callar = () => {
    error.textContent = "";
    error.hidden = true;
    zona.dataset["estado"] = estadoClave;
  };
  /** Mientras se abre: el botón, desactivado; con un plazo, por si no llega respuesta. */
  /** Si este navegador recuerda la copia (lo dice el SharedWorker), y si se eligió otro fichero. */
  let recordada = false;
  let conFichero = false;
  const pintarFormulario = () => {
    const soloFrase = recordada && !conFichero;
    conRecordada.hidden = !soloFrase;
    cajaCopia.hidden = soloFrase;
    cajaRecordar.hidden = soloFrase;
    otroFichero.hidden = !soloFrase;
    olvidarCopia.hidden = !recordada;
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
  const pintar = (m: Extract<DeClave, { t: "clave/estado" }>) => {
    // Solo donde el editor firma (o aún no se sabe: entonces, como si sí).
    zona.hidden = m.firma === false;
    const e = m.estado;
    pintarResumen(e.abierta);
    resumen.title = e.abierta ? e.huella : "";
    estadoClave = e.abierta ? "abierta" : "cerrada";
    textoEstado = e.abierta
      ? `Clave abierta (${corta(e.huella)})`
      : e.motivo === undefined
        ? "Clave cerrada: lo que escribas espera."
        : MOTIVOS[e.motivo];
    estado.textContent = textoEstado;
    if (e.abierta) {
      formulario.hidden = true;
      borrar();
      callar();
      terminar();
      zona.open = false;
    }
    recordada = m.recordada === true;
    if (!recordada) conFichero = false;
    pintarFormulario();
    queEs.hidden = e.abierta;
    sinClave.hidden = e.abierta || paginaClave === undefined;
    abrir.hidden = e.abierta || !formulario.hidden;
    olvidar.hidden = !e.abierta;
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
    pintarFormulario();
    (recordada && !conFichero ? frase : elegirCopia.button).focus();
  });
  otroFichero.addEventListener("click", () => {
    conFichero = true;
    callar();
    pintarFormulario();
    elegirCopia.button.focus();
  });
  olvidarCopia.addEventListener("click", () => {
    conFichero = false;
    callar();
    cliente.olvidarCopia();
    estado.textContent = T.copiaOlvidada;
  });
  cancelar.addEventListener("click", () => {
    borrar();
    callar();
    terminar();
    formulario.hidden = true;
    abrir.hidden = false;
  });
  olvidar.addEventListener("click", () => {
    cliente.olvidar();
  });
  copia.addEventListener("change", callar);
  formulario.addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (abriendo) return;
    callar();
    const soloFrase = recordada && !conFichero;
    const fichero = copia.files?.[0];
    if (!soloFrase && fichero === undefined) {
      decir(T.faltaCopia, elegirCopia.button);
      return;
    }
    const f = frase.value;
    if (f === "") {
      decir(T.faltaFrase, frase);
      return;
    }
    frase.value = "";
    if (soloFrase || fichero === undefined) {
      // Con la copia recordada: la frase sola.
      abriendo = true;
      enviar.disabled = true;
      estado.textContent = T.abriendo;
      plazo = setTimeout(() => {
        if (!abriendo) return;
        terminar();
        decir(T.sinRespuesta, frase);
      }, PLAZO_ABRIR_MS);
      cliente.abrirRecordada(f);
      return;
    }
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
        cliente.abrir(texto, f, recordar.checked);
      },
      () => {
        fallo(T.noSeLee);
      },
    );
  });
}
