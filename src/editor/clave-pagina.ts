// SPDX-License-Identifier: GPL-3.0-or-later
// La página de la clave: /_/editor/<kb>/clave (ADR-0017; un documento aparte, no una vista de la carcasa:
// ADR-0020). Con la KB de la ruta y el editor de la consulta, como las vistas, comparte su SharedWorker
// y, con él, la sesión del servidor y la del demonio: se vincula con la sesión con la que después se
// edita, y se ve en seguida si ya hay acceso a la KB.
//
// La clave vive en la memoria de esta página (ClaveEnMemoria, clave.ts), en una instancia de mae-crypto
// propia, solo mientras dura cada paso; al SharedWorker van la huella, el reto y la prueba firmada, y
// la clave envuelta para guardarla en este dispositivo (el cifrado y la clave no extraíble: nunca la
// semilla). Lo primero: las políticas de Trusted Types, antes de cualquier sumidero (confianza.ts).
import "./confianza.ts";
import wasmUrl from "../../vendor/mae-crypto/mae_crypto_wasm.wasm?url";
import { unaVez } from "../comun/una-vez.ts";
import { cargarMaeCrypto } from "../mae-crypto/cargar.ts";
import { ClaveEnMemoria } from "./clave.ts";
import { ClienteClave } from "./clave-trabajador.ts";
import { accesoDe, destinoAlVolver } from "./clave-volver.ts";
import { autoKeyAllowed, gatherAutoKeyFacts, takeAuto } from "./auto-key.ts";
import { capabilitiesForAutoKey } from "./solo-lectura.ts";
import { signsInKb } from "./sesion-servidor.ts";
import { montarClave } from "./clave-vista.ts";
import { altaDeEstado } from "./oidc.ts";
import { identidad } from "./identidad.ts";
import type { DeTrabajador } from "./mensajes.ts";
import { enlaceIndice, exigirKbValida, leerParametros } from "./parametros.ts";
import { abrirTrabajador } from "./trabajador-pestana.ts";
import { leerRuta } from "./rutas.ts";
import { ClienteSesion, montarSesion } from "./sesion.ts";

const ruta = leerRuta(location.pathname);
// «auto=1» (auto-key.ts): crearla sola. Se quita de la dirección en seguida: recargar o volver atrás
// no la pide otra vez.
const auto = takeAuto(location.search);
if (auto.requested)
  history.replaceState(history.state, "", `${location.pathname}${auto.search}${location.hash}`);
const parametros = leerParametros(ruta?.vista === "clave" ? ruta.kb : "", location.search);
exigirKbValida(parametros, document.getElementById("clave-error"));
(document.getElementById("al-indice") as HTMLAnchorElement).href = enlaceIndice(parametros);

// Los bytes del WASM, una vez (no son secretos); cada clave, en una instancia nueva.
const wasm = unaVez(() =>
  fetch(wasmUrl).then(async (r) => {
    if (!r.ok) throw new Error(`no se pudo descargar el WASM de mae-crypto (${String(r.status)})`);
    return r.arrayBuffer();
  }),
);

// La audiencia que se firma, la de la sesión (con el reto, del SharedWorker): nunca la del reto.
const clave = new ClaveEnMemoria(async () => cargarMaeCrypto(await wasm()));

// Sin la sesión del servidor (los tokens de desarrollo), ni se vincula ni se guarda.
if (identidad().tipo === "servidor") {
  const trabajador = abrirTrabajador(parametros);
  const cliente = new ClienteSesion(trabajador.port);
  // La clave de este dispositivo, por el SharedWorker (que la guarda por la cuenta de la sesión).
  const claveDelTrabajador = new ClienteClave(trabajador.port);
  // Si el SharedWorker cae, o no se puede leer lo que manda, lo que se le pidió se rechaza en seguida
  // (sin esperar a los plazos). «close» del puerto, donde el navegador lo da.
  const caido = () => {
    cliente.caido();
    claveDelTrabajador.caido();
  };
  trabajador.addEventListener("error", caido);
  trabajador.port.addEventListener("messageerror", caido);
  trabajador.port.addEventListener("close", caido);
  const volver = new URLSearchParams(location.search).get("volver");
  const vista = montarClave(document, clave, {
    vinculador: cliente,
    sustituidor: cliente,
    dispositivo: {
      guardar: (c) => claveDelTrabajador.guardar(c),
      leer: (h) => claveDelTrabajador.leer(h),
      borrar: (h) => claveDelTrabajador.borrar(h),
      reconectar: () => {
        claveDelTrabajador.reconectar();
      },
    },
    kb: parametros.kb,
    ...(auto.requested
      ? {
          // Lo que mira la KB antes de venir, otra vez aquí, de MAE: la lista de quien entró y las
          // capacidades de la KB, ciertas, a tiempo. Si algo falla, tarda o no se entiende, el botón.
          auto: async () =>
            autoKeyAllowed(
              await gatherAutoKeyFacts(parametros.kb, {
                kbs: () => cliente.misKbs(),
                caps: (kb) => capabilitiesForAutoKey(kb),
                signs: (kb) => signsInKb(kb),
              }),
              parametros.kb,
            ),
        }
      : {}),
    cerrojo: "locks" in navigator ? navigator.locks : undefined,
    volver: () => {
      location.assign(destinoAlVolver(parametros, volver));
    },
  });
  claveDelTrabajador.alReconexion = (r) => {
    vista.reconexion(r);
  };
  claveDelTrabajador.alEstado = (e) => {
    vista.cuenta({ huellas: e.dispositivo ?? [], vinculada: e.vinculada });
  };
  if (claveDelTrabajador.estado !== undefined)
    claveDelTrabajador.alEstado(claveDelTrabajador.estado);
  // La conexión con el demonio para esta KB (la del Despachador): si ya hay acceso, o si la cuenta
  // aún no tiene clave vinculada. El saludo hace que conecte, si esta es la única pestaña.
  const principal = document.getElementById("clave");
  trabajador.port.addEventListener("message", (ev: MessageEvent) => {
    const m = ev.data as DeTrabajador | null;
    if (m?.t !== "estado") return;
    // Cómo está la sesión de esta KB y por qué (data-sesion, data-motivo-sesion), para quien mira la
    // página desde fuera: las pruebas (la sesión que terminó con la clave revocada).
    if (principal !== null) {
      principal.dataset["sesion"] = m.estado;
      principal.dataset["motivoSesion"] = m.motivo ?? "";
    }
    vista.cuenta({ acceso: accesoDe(m.estado, m.motivo) });
  });
  montarSesion(document.getElementById("cabecera-clave") as HTMLElement, cliente, {
    conKbs: false,
  });
  const barra = cliente.alEstado;
  cliente.alEstado = (e) => {
    barra(e);
    vista.sesion(e.estado === "dentro");
    const a = altaDeEstado(e);
    if (a !== undefined) vista.alta(a);
  };
  if (cliente.estado !== undefined) {
    vista.sesion(cliente.estado.estado === "dentro");
    const a = altaDeEstado(cliente.estado);
    if (a !== undefined) vista.alta(a);
  }
  // Con addEventListener, el puerto no entrega nada hasta start() (en el índice y el editor lo hace
  // ClientePestana; aquí no hay).
  trabajador.port.start();
  trabajador.port.postMessage({
    t: "hola",
    editor: parametros.editor,
    kb: parametros.kb,
    url: parametros.url,
  });
  addEventListener("pagehide", (e: PageTransitionEvent) => {
    if (!e.persisted) trabajador.port.postMessage({ t: "adios" });
  });
} else {
  montarClave(document, clave);
}
document.body.dataset["listo"] = "1";
