// SPDX-License-Identifier: GPL-3.0-or-later
// La clave para editar en la cabecera de la carcasa (ADR-0017, enmienda del 2026-11-21): si está
// abierta (y cuál), «Abrir mi clave para editar» (la copia y la frase, que van al SharedWorker y se
// borran de la página en el acto) y «Olvidar mi clave». Solo en una KB en la que el editor firma.
// Todo con textContent: nada se lee como marcado.
import type { ClienteClave, DeClave } from "./clave-trabajador.ts";
import type { MotivoOlvido } from "./llavero.ts";

const MOTIVOS: Record<MotivoOlvido, string> = {
  pedido: "Clave olvidada.",
  inactividad: "Clave olvidada tras 15 minutos sin editar.",
  "doce-horas": "Clave olvidada: pasaron 12 horas desde que la abriste.",
  sesion: "Clave olvidada: la sesión acabó.",
  principal: "Clave olvidada: la sesión cambió de cuenta.",
  "otra-cuenta": "Esa clave no es la de tu cuenta.",
};

/** La huella abreviada, para decir cuál está abierta sin ocupar la cabecera. */
const corta = (huella: string) => `${huella.slice(0, 15)}…`;

export function montarClave(donde: HTMLElement, cliente: ClienteClave): void {
  // Como el selector de las KB: en la cabecera, una línea («Clave cerrada» o «Clave abierta»); lo
  // demás (el estado, abrirla, olvidarla), en un desplegable encima de la página.
  const zona = document.createElement("details");
  zona.id = "clave-editar";
  zona.hidden = true;
  const resumen = document.createElement("summary");
  resumen.id = "clave-resumen";
  resumen.textContent = "Clave cerrada";
  const panel = document.createElement("div");
  panel.id = "panel-clave";
  const estado = document.createElement("span");
  estado.id = "clave-estado";
  estado.setAttribute("role", "status");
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
  const etCopia = document.createElement("label");
  etCopia.textContent = "La copia de tu clave";
  const copia = document.createElement("input");
  copia.type = "file";
  copia.id = "clave-copia";
  copia.required = true;
  etCopia.append(copia);
  const etFrase = document.createElement("label");
  etFrase.textContent = "Su frase";
  const frase = document.createElement("input");
  frase.type = "password";
  frase.id = "clave-frase";
  frase.autocomplete = "off";
  frase.required = true;
  etFrase.append(frase);
  const enviar = document.createElement("button");
  enviar.type = "submit";
  enviar.textContent = "Abrir";
  const cancelar = document.createElement("button");
  cancelar.type = "button";
  cancelar.textContent = "Cancelar";
  formulario.append(etCopia, etFrase, enviar, cancelar);

  panel.append(estado, abrir, olvidar, formulario);
  zona.append(resumen, panel);
  // Delante de la barra de la sesión (#sesion), en la misma fila: la cabecera no crece.
  const sesion = donde.querySelector("#sesion");
  if (sesion) sesion.prepend(zona, " ");
  else donde.append(zona);

  const borrar = () => {
    copia.value = "";
    frase.value = "";
  };
  const pintar = (m: Extract<DeClave, { t: "clave/estado" }>) => {
    // Solo donde el editor firma (o aún no se sabe: entonces, como si sí).
    zona.hidden = m.firma === false;
    const e = m.estado;
    resumen.textContent = e.abierta ? "Clave abierta" : "Clave cerrada";
    resumen.title = e.abierta ? e.huella : "";
    if (e.abierta) {
      estado.textContent = `Clave abierta (${corta(e.huella)})`;
      formulario.hidden = true;
      borrar();
      zona.open = false;
    } else {
      estado.textContent =
        e.motivo === undefined ? "Clave cerrada: lo que escribas espera." : MOTIVOS[e.motivo];
    }
    abrir.hidden = e.abierta || !formulario.hidden;
    olvidar.hidden = !e.abierta;
    zona.dataset["estado"] = e.abierta ? "abierta" : "cerrada";
  };
  cliente.alEstado = pintar;
  cliente.alError = (mensaje) => {
    estado.textContent = mensaje;
    zona.dataset["estado"] = "error";
    // Que se vea: el desplegable, abierto.
    zona.open = true;
  };
  if (cliente.estado) pintar(cliente.estado);

  abrir.addEventListener("click", () => {
    formulario.hidden = false;
    abrir.hidden = true;
    copia.focus();
  });
  cancelar.addEventListener("click", () => {
    borrar();
    formulario.hidden = true;
    abrir.hidden = false;
  });
  olvidar.addEventListener("click", () => {
    cliente.olvidar();
  });
  formulario.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const fichero = copia.files?.[0];
    const f = frase.value;
    borrar();
    if (fichero === undefined || f === "") return;
    void fichero.text().then(
      (texto) => {
        cliente.abrir(texto, f);
      },
      () => {
        estado.textContent = "No se pudo leer el fichero de la copia.";
      },
    );
  });
}
