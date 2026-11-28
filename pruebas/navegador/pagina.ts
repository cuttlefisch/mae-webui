// SPDX-License-Identifier: GPL-3.0-or-later
// Página de pruebas: crea el Worker de mae-org como lo hará el editor y lo expone a Playwright. Y
// un CodeMirror con el formato a la vista cuyo análisis contesta la prueba cuando quiere.
import { EditorSelection, EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import wasmUrl from "../../vendor/mae-org/mae_org_wasm.wasm?url";
import { cargarMaeOrg } from "../../src/mae-org/cargar";
import { ClienteMaeOrg } from "../../src/mae-org/cliente";
import type { ElementoFormato } from "../../src/mae-org/formato";
import { cambiarModo, formatoALaVista } from "../../src/editor/formato-cm";
import { atajoEnlace, atajosFormato } from "../../src/editor/ordenes-cm";
import { abrirBuscador, fuenteDeNodos } from "../../src/editor/buscador-nodos";
import { montarBarra } from "../../src/editor/barra";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { tablas } from "../../src/editor/tablas-cm";
import { keymap } from "@codemirror/view";
import { ControlVistaPrevia, pintorDeMarco } from "../../src/editor/vista-previa";
import { mapaDeEnlaces } from "../../src/mae-org/enlaces";

const cliente = new ClienteMaeOrg(
  new Worker(new URL("../../src/mae-org/worker.ts", import.meta.url), { type: "module" }),
);

/** Carga mae-org en la página con un byte cambiado: tiene que fallar por la huella. */
async function cargarAlterado(): Promise<string> {
  const bytes = new Uint8Array(await (await fetch(wasmUrl)).arrayBuffer());
  bytes[1000] = (bytes[1000] ?? 0) ^ 0xff;
  try {
    await cargarMaeOrg(bytes.buffer);
    return "cargado";
  } catch (e) {
    return e instanceof Error ? e.name : String(e);
  }
}

/** Un análisis pedido por el formato a la vista, que espera a que la prueba lo conteste. */
export interface PedidoFormato {
  texto: string;
  contestar: (elementos: ElementoFormato[]) => void;
}

/** Los nodos que ofrece el buscador del enlace en la página de pruebas: la prueba los pone (hasta
 * entonces, la lista no ha llegado). */
const nodosPrueba = fuenteDeNodos();
const elegirNodo = () => abrirBuscador(document.body, nodosPrueba);

/**
 * Un editor con el formato a la vista (puesto o no al empezar) sobre `texto`. Cada análisis que pide
 * se apunta en `pedidos` y espera a que la prueba lo conteste (con mae-org de verdad: `cliente`).
 */

function montarFormato(texto: string, inicial: boolean) {
  const pedidos: PedidoFormato[] = [];
  const padre = document.createElement("div");
  document.body.append(padre);
  const estado = (doc: string) =>
    EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [
        // El mapa de siempre delante, como en src/editor/vista.ts.
        keymap.of(defaultKeymap),
        formatoALaVista({
          formatear: (t) =>
            new Promise((contestar) => {
              pedidos.push({ texto: t, contestar });
            }),
          inicial: () => inicial,
        }),
        atajosFormato,
        atajoEnlace(elegirNodo),
      ],
    });
  const contenedorBarra = document.createElement("div");
  padre.before(contenedorBarra);
  const vista = new EditorView({ parent: padre, state: estado(texto) });
  const barra = montarBarra(contenedorBarra, () => vista, elegirNodo);
  barra.pintar(inicial, false);
  /** Un estado nuevo, como al recargar el nodo (setState): los plugins se crean otra vez. */
  const recargar = (doc: string) => {
    vista.setState(estado(doc));
  };
  /**
   * La vista previa de este editor, como la de la página (src/editor/pagina.ts): mae-org de verdad,
   * con el mapa de enlaces de los nodos de la prueba y el texto de ahora, en #vista-previa.
   */
  const previa = () => {
    const contenedor = document.createElement("div");
    contenedor.id = "vista-previa";
    const estadoPrevia = document.createElement("p");
    document.body.append(contenedor, estadoPrevia);
    const control = new ControlVistaPrevia({
      componer: (e) => cliente.componer(e),
      leerTexto: () => vista.state.sliceDoc(),
      pintor: pintorDeMarco(contenedor, estadoPrevia),
    });
    control.cambiaronLosEnlaces(mapaDeEnlaces(nodosPrueba.nodos() ?? []));
    control.cambioElTexto();
  };
  return { vista, pedidos, recargar, barra, previa };
}

/** Un editor con las tablas (tablas-cm.ts) y el historial, como el de la página, sobre `texto`. */
function montarTablas(texto: string) {
  const padre = document.createElement("div");
  document.body.append(padre);
  const vista = new EditorView({
    parent: padre,
    state: EditorState.create({
      doc: texto,
      extensions: [
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        EditorView.lineWrapping,
        tablas(),
      ],
    }),
  });
  return { vista };
}

Object.assign(globalThis, {
  pruebas: {
    tablas: { montar: montarTablas },
    cliente,
    cargarAlterado,
    pintorDeMarco,
    formato: {
      montar: montarFormato,
      cambiarModo,
      EditorSelection,
      EditorState,
      StateEffect,
      nodos: nodosPrueba,
    },
  },
});
document.body.dataset["listo"] = "1";
