// SPDX-License-Identifier: GPL-3.0-or-later
// La página del editor: /src/editor/editor.html?editor=editor-a&kb=demo&nodo=n01 (por
// C). Las pestañas de un mismo editor y KB comparten un SharedWorker (el nombre lo dice): uno por
// navegador (ADR-0004).
import { ClienteMaeOrg } from "../mae-org/cliente.ts";
import { mapaDeEnlaces } from "../mae-org/enlaces.ts";
import { montarBarra } from "./barra.ts";
import { montarCabecera } from "./cabecera.ts";
import { montarFichas, montarMarca } from "./fichas.ts";
import { montarPropiedades } from "./propiedades.ts";
import { abrirBuscador, fuenteDeNodos } from "./buscador-nodos.ts";
import { almacenLocal, cambiarModo, guardarModo, leerModo } from "./formato-cm.ts";
import {
  baseLector,
  enlaceIndice,
  enlaceLector,
  exigirKbValida,
  leerParametros,
  nombreTrabajador,
} from "./parametros.ts";
import { identidad } from "./identidad.ts";
import { ClientePestana } from "./pestana.ts";
import { ClienteSesion, montarSesion } from "./sesion.ts";
import { crearVista, extensionesDeVista } from "./vista.ts";
import { ControlVistaPrevia, pintorDeMarco } from "./vista-previa.ts";

const parametros = leerParametros(location.search);
exigirKbValida(parametros, document.getElementById("estado"));
const { editor, kb, url } = parametros;
const idNodo = new URLSearchParams(location.search).get("nodo") ?? "n01";
(document.getElementById("al-indice") as HTMLAnchorElement).href = enlaceIndice(parametros);
// «Ver»: la misma página en el lector, si hay uno configurado.
const aVer = enlaceLector(baseLector(), kb, idNodo);
if (aVer !== null) {
  const a = document.createElement("a");
  a.id = "a-ver";
  a.href = aVer;
  a.textContent = "Ver";
  (document.getElementById("al-indice") as HTMLElement).after(a);
}

const elEstado = document.getElementById("estado") as HTMLElement;
const elModo = document.getElementById("modo") as HTMLElement;
(document.getElementById("nodo") as HTMLElement).textContent = `${kb} / ${idNodo} (${editor})`;

const trabajador = new SharedWorker(new URL("./trabajador-compartido.ts", import.meta.url), {
  type: "module",
  name: nombreTrabajador(parametros),
});
const cliente = new ClientePestana(trabajador.port, { editor, kb, url });
// Con la sesión del servidor (la configuración, nunca la URL: identidad.ts): entrar, salir y quién es.
if (identidad().tipo === "servidor") {
  montarSesion(
    document.querySelector("header") as HTMLElement,
    new ClienteSesion(trabajador.port),
    { conKbs: false },
  );
}
cliente.alCambiarEstado = (e) => {
  elEstado.dataset["estado"] = e.estado;
  elEstado.textContent = e.detalle ? `${e.estado}: ${e.detalle}` : e.estado;
};

const maeOrg = new ClienteMaeOrg(
  new Worker(new URL("../mae-org/worker.ts", import.meta.url), { type: "module" }),
);

// La vista previa: la página tal como la compondrá el lector, con el mapa de enlaces de la KB.
// (El texto se lee de la vista, que se crea al abrir: hasta entonces no se compone.)
const creada: { vista?: ReturnType<typeof crearVista> } = {};
const pintor = pintorDeMarco(
  document.getElementById("vista-previa") as HTMLElement,
  document.getElementById("vista-previa-estado") as HTMLElement,
);
const vistaPrevia = new ControlVistaPrevia({
  componer: (e) => maeOrg.componer(e),
  leerTexto: () => creada.vista?.state.sliceDoc() ?? "",
  pintor,
});
// Los nodos de la KB, para el buscador del enlace: hasta que llegue el índice, el
// buscador dice que se está cargando.
const nodosIndice = fuenteDeNodos();
const elegirNodo = () => abrirBuscador(document.body, nodosIndice);
cliente.alIndice = (nodos) => {
  nodosIndice.poner(nodos);
  vistaPrevia.cambiaronLosEnlaces(mapaDeEnlaces(nodos));
};
cliente.pedirIndice();

// El modo de formato a la vista: el que se eligió la última vez en este navegador.
const preferencia = { formato: leerModo(almacenLocal()) };
const botonFormato = document.getElementById("modo-formato") as HTMLButtonElement;
const pintarBotonFormato = () => {
  botonFormato.setAttribute("aria-pressed", String(preferencia.formato));
};
pintarBotonFormato();

let abierto: Awaited<ReturnType<typeof cliente.abrir>>;
try {
  abierto = await cliente.abrir(
    idNodo,
    extensionesDeVista(
      {
        resaltar: (t, documento, tocado) => maeOrg.resaltarDocumento(t, documento, tocado),
        olvidar: (documento) => {
          void maeOrg.olvidar(documento);
        },
      },
      () => {
        vistaPrevia.cambioElTexto();
      },
      { formatear: (t) => maeOrg.formato(t), inicial: () => preferencia.formato },
      elegirNodo,
    ),
  );
} catch (e) {
  // No se pudo abrir (no está en la KB, no es miembro…): se dice, en vez de una página en blanco.
  elModo.textContent = `no se pudo abrir ${idNodo}: ${e instanceof Error ? e.message : String(e)}`;
  document.body.dataset["listo"] = "error";
  throw e;
}
const { nodo, estado } = abierto;
const vista = crearVista(document.getElementById("editor") as HTMLElement, nodo, estado);
creada.vista = vista;
// La barra de formato: con el modo puesto; desactivada si no se puede escribir.
const barra = montarBarra(
  document.getElementById("barra-formato") as HTMLElement,
  () => creada.vista,
  elegirNodo,
);
const pintarBarra = () => {
  barra.pintar(preferencia.formato, nodo.modo.soloLectura || nodo.modo.parado !== undefined);
};
botonFormato.addEventListener("click", () => {
  preferencia.formato = !preferencia.formato;
  guardarModo(almacenLocal(), preferencia.formato);
  pintarBotonFormato();
  pintarBarra();
  vista.dispatch({ effects: cambiarModo.of(preferencia.formato) });
});
botonFormato.disabled = false;
// La cabecera del nodo: el título.
const elTitulo = document.getElementById("titulo") as HTMLInputElement;
const cabecera = montarCabecera(elTitulo, nodo, () => document.activeElement === elTitulo);
// Las etiquetas y los alias.
const fichas = [
  ...(["etiquetas", "alias"] as const).map((c) =>
    montarFichas(document.getElementById(c) as HTMLElement, c, nodo),
  ),
  // El TODO y la prioridad.
  ...(["todo", "prioridad"] as const).map((m) =>
    montarMarca(document.getElementById(m) as HTMLElement, m, nodo),
  ),
  // Las propiedades.
  montarPropiedades(document.getElementById("propiedades") as HTMLElement, nodo),
];
nodo.alCambiarCabecera = () => {
  for (const f of fichas) f.pintar();
};
const pintarModo = () => {
  const m = nodo.modo;
  elModo.textContent = m.parado
    ? `parado (${m.parado.motivo}): ${m.parado.mensaje}`
    : m.soloLectura
      ? "solo lectura"
      : "";
};
nodo.alCambiarModo = () => {
  pintarModo();
  pintarBarra();
  cabecera.pintar();
  for (const f of fichas) f.pintar();
};
nodo.alAviso = (m) => {
  elModo.textContent = m;
};
pintarModo();
pintarBarra();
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
Object.assign(globalThis, {
  editor: { vista, cliente, nodo, maeOrg, vistaPrevia: pintor, titulo: elTitulo },
});
document.body.dataset["listo"] = "1";
