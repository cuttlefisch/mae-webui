// SPDX-License-Identifier: GPL-3.0-or-later
// La página de la clave: /_/editor/<kb>/clave (ADR-0017; un documento aparte, no una vista de la carcasa:
// ADR-0020). Con la KB de la ruta y el editor de la consulta, como las vistas, comparte su SharedWorker
// y, con él, la sesión del servidor: se vincula con la sesión con la que después se edita.
//
// La clave vive en la memoria de esta página (ClaveEnMemoria, clave.ts), en una instancia de
// mae-crypto propia; el SharedWorker solo ve la huella, el reto y la prueba firmada.
// Lo primero: las políticas de Trusted Types, antes de cualquier sumidero (confianza.ts).
import "./confianza.ts";
import wasmUrl from "../../vendor/mae-crypto/mae_crypto_wasm.wasm?url";
import { cargarMaeCrypto } from "../mae-crypto/cargar.ts";
import { ClaveEnMemoria } from "./clave.ts";
import { ClienteClave } from "./clave-trabajador.ts";
import { TEXTOS_CLAVE } from "./textos-clave.ts";
import { montarClave } from "./clave-vista.ts";
import { identidad } from "./identidad.ts";
import { enlaceIndice, exigirKbValida, leerParametros, nombreTrabajador } from "./parametros.ts";
import { leerRuta } from "./rutas.ts";
import { ClienteSesion, montarSesion } from "./sesion.ts";

const ruta = leerRuta(location.pathname);
const parametros = leerParametros(ruta?.vista === "clave" ? ruta.kb : "", location.search);
exigirKbValida(parametros, document.getElementById("clave-error"));
(document.getElementById("al-indice") as HTMLAnchorElement).href = enlaceIndice(parametros);

// Los bytes del WASM, una vez (no son secretos); cada clave, en una instancia nueva.
let bytes: Promise<ArrayBuffer> | undefined;
const wasm = (): Promise<ArrayBuffer> => {
  bytes ??= fetch(wasmUrl).then(async (r) => {
    if (!r.ok) throw new Error(`no se pudo descargar el WASM de mae-crypto (${String(r.status)})`);
    return r.arrayBuffer();
  });
  bytes.catch(() => {
    bytes = undefined;
  });
  return bytes;
};

// La audiencia que se firma, la de la sesión (con el reto, del SharedWorker): nunca la del reto.
const clave = new ClaveEnMemoria(async () => cargarMaeCrypto(await wasm()));

// Sin la sesión del servidor (los tokens de desarrollo), la clave sin vincular.
if (identidad().tipo === "servidor") {
  const trabajador = new SharedWorker(new URL("./trabajador-compartido.ts", import.meta.url), {
    type: "module",
    name: nombreTrabajador(parametros),
  });
  const cliente = new ClienteSesion(trabajador.port);
  // Si el SharedWorker cae, o no se puede leer lo que manda, lo que se le pidió se rechaza en seguida
  // (sin esperar al plazo de ClienteSesion). «close» del puerto, donde el navegador lo da.
  const caido = () => {
    cliente.caido();
  };
  trabajador.addEventListener("error", caido);
  trabajador.port.addEventListener("messageerror", caido);
  trabajador.port.addEventListener("close", caido);
  // Con addEventListener, el puerto no entrega nada hasta start() (en el índice y el editor lo hace
  // ClientePestana; aquí no hay).
  trabajador.port.start();
  // Recordar la copia en este navegador: lo guarda el SharedWorker, por la cuenta de la sesión.
  const claveDelTrabajador = new ClienteClave(trabajador.port);
  // Si recordarla falló (sin espacio, otra clave), se dice; si la recuerda, también.
  const estadoCopia = document.getElementById("clave-estado-copia");
  claveDelTrabajador.alError = (mensaje) => {
    if (estadoCopia) estadoCopia.textContent = `${TEXTOS_CLAVE.noSeRecordo}: ${mensaje}`;
  };
  claveDelTrabajador.alEstado = (e) => {
    if (estadoCopia && e.recordada === true) estadoCopia.textContent = TEXTOS_CLAVE.recordadaAqui;
  };
  const vista = montarClave(document, clave, {
    vinculador: cliente,
    recordar: (copia) => {
      claveDelTrabajador.recordar(copia);
    },
  });
  montarSesion(document.getElementById("cabecera-clave") as HTMLElement, cliente, {
    conKbs: false,
  });
  const barra = cliente.alEstado;
  cliente.alEstado = (e) => {
    barra(e);
    vista.sesion(e.estado === "dentro");
  };
  if (cliente.estado !== undefined) vista.sesion(cliente.estado.estado === "dentro");
  addEventListener("pagehide", (e: PageTransitionEvent) => {
    if (!e.persisted) trabajador.port.postMessage({ t: "adios" });
  });
} else {
  montarClave(document, clave);
}
document.body.dataset["listo"] = "1";
