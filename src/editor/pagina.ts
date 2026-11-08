// SPDX-License-Identifier: GPL-3.0-or-later
// La página del editor: /src/editor/editor.html?editor=editor-a&kb=demo&nodo=n01
// (y &puente=9474 si el puente no está en su puerto). Las pestañas de un mismo editor y KB comparten
// un SharedWorker (el nombre lo dice): uno por navegador (ADR-0004).
import { ClienteMaeOrg } from "../mae-org/cliente.ts";
import { enlaceIndice, leerParametros, nombreTrabajador } from "./parametros.ts";
import { ClientePestana } from "./pestana.ts";
import { crearVista, extensionesDeVista } from "./vista.ts";

const parametros = leerParametros(location.search);
const { editor, kb, url } = parametros;
const idNodo = new URLSearchParams(location.search).get("nodo") ?? "n01";
(document.getElementById("al-indice") as HTMLAnchorElement).href = enlaceIndice(parametros);

const elEstado = document.getElementById("estado") as HTMLElement;
const elModo = document.getElementById("modo") as HTMLElement;
(document.getElementById("nodo") as HTMLElement).textContent = `${kb} / ${idNodo} (${editor})`;

const trabajador = new SharedWorker(new URL("./trabajador-compartido.ts", import.meta.url), {
  type: "module",
  name: nombreTrabajador(parametros),
});
const cliente = new ClientePestana(trabajador.port, { editor, kb, url });
cliente.alCambiarEstado = (e) => {
  elEstado.dataset["estado"] = e.estado;
  elEstado.textContent = e.detalle ? `${e.estado}: ${e.detalle}` : e.estado;
};

const maeOrg = new ClienteMaeOrg(
  new Worker(new URL("../mae-org/worker.ts", import.meta.url), { type: "module" }),
);

let abierto: Awaited<ReturnType<typeof cliente.abrir>>;
try {
  abierto = await cliente.abrir(
    idNodo,
    extensionesDeVista((t) => maeOrg.resaltar(t)),
  );
} catch (e) {
  // No se pudo abrir (no está en la KB, no es miembro…): se dice, en vez de una página en blanco.
  elModo.textContent = `no se pudo abrir ${idNodo}: ${e instanceof Error ? e.message : String(e)}`;
  document.body.dataset["listo"] = "error";
  throw e;
}
const { nodo, estado } = abierto;
const vista = crearVista(document.getElementById("editor") as HTMLElement, nodo, estado);
const pintarModo = () => {
  const m = nodo.modo;
  elModo.textContent = m.parado
    ? `parado (${m.parado.motivo}): ${m.parado.mensaje}`
    : m.soloLectura
      ? "solo lectura"
      : "";
};
nodo.alCambiarModo = pintarModo;
nodo.alAviso = (m) => {
  elModo.textContent = m;
};
pintarModo();
// Si la página va a la caché de ida y vuelta (persisted), puede volver: no se despide, pero su cursor
// deja de anunciarse (presencia), igual que cuando no se ve. Al volver a verse con el foco, vuelve.
addEventListener("pagehide", (e: PageTransitionEvent) => {
  if (e.persisted) cliente.oculta();
  else cliente.adios();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) cliente.oculta();
  else if (vista.hasFocus) nodo.trasCursor(true);
});

// Para las pruebas de navegador.
Object.assign(globalThis, { editor: { vista, cliente, nodo } });
document.body.dataset["listo"] = "1";
