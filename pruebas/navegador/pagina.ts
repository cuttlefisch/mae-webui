// SPDX-License-Identifier: GPL-3.0-or-later
// Página de pruebas: crea el Worker de mae-org como lo hará el editor y lo expone a Playwright. Y
// un CodeMirror con el formato a la vista cuyo análisis contesta la prueba cuando quiere.
import { enlacesAlPegar } from "../../src/editor/enlaces-pegar-cm";
import { montarFilaRevision } from "../../src/editor/vista-fila-revision";
import { montarHistorial } from "../../src/editor/vista-historial";
import { ErrorDeLectura } from "../../src/editor/pestana";
import { CONTROLS_TEXT } from "../../src/editor/textos-controles";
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

/** Un editor con los enlaces al pegar y soltar (enlaces-pegar-cm.ts), en la KB «kb1», página «actual». */
function montarEnlaces(texto: string, titulos: Record<string, string>) {
  const padre = document.createElement("div");
  const aviso = document.createElement("p");
  aviso.id = "aviso-enlace";
  document.body.append(padre, aviso);
  const vista = new EditorView({
    parent: padre,
    state: EditorState.create({
      doc: texto,
      extensions: [
        enlacesAlPegar({
          origen: location.origin,
          kb: "kb1",
          actual: () => "actual",
          titulo: (p) => titulos[p],
          avisar: (t) => {
            aviso.textContent = t;
          },
        }),
      ],
    }),
  });
  /** Pega `texto` (como lo trae el portapapeles) en la vista. */
  const pegar = (t: string) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", t);
    const ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
    // Firefox no pone en el evento el clipboardData que se le da al crearlo (llega vacío); un pegado de
    // verdad sí lo trae: se le pone, como lo trae el navegador.
    if (ev.clipboardData?.getData("text/plain") !== t)
      Object.defineProperty(ev, "clipboardData", { value: dt });
    vista.contentDOM.dispatchEvent(ev);
  };
  /** Suelta una dirección (text/uri-list) en la posición `pos` del texto. */
  const soltar = (url: string, pos: number) => {
    const c = vista.coordsAtPos(pos);
    if (!c) throw new Error("sin coordenadas");
    const dt = new DataTransfer();
    dt.setData("text/uri-list", url);
    vista.contentDOM.dispatchEvent(
      new DragEvent("drop", {
        dataTransfer: dt,
        clientX: c.left + 1,
        clientY: (c.top + c.bottom) / 2,
        bubbles: true,
        cancelable: true,
      }),
    );
  };
  return { vista, pegar, soltar };
}

/** La fila del estado de la revisión con un transporte de mentira: `respuesta`, el cuerpo JSON-RPC (o un 503). */
function montarFilaRevisionPrueba(respuesta: unknown) {
  const raiz = document.createElement("div");
  const fila = document.createElement("p");
  fila.id = "fila-revision";
  fila.hidden = true;
  raiz.append(fila);
  document.body.append(raiz);
  montarFilaRevision(raiz, {
    kb: "kb1",
    nodo: "n1",
    revisiones: "/_/editor/kb1/revisiones",
    pedir: () =>
      Promise.resolve(
        respuesta === null
          ? new Response("", { status: 503 })
          : new Response(JSON.stringify(respuesta), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
      ),
  });
}

/**
 * La sección del historial (vista-historial.ts) con un cliente de mentira: `paginas` son las
 * respuestas de kb/history.list por before_seq ("" la primera); `negativa`, un kind con que falla.
 */
function montarHistorialPrueba(
  paginas: Record<string, unknown>,
  negativa?: string,
  restoreKind?: string,
) {
  const raiz = document.createElement("div");
  const seccion = document.createElement("details");
  seccion.id = "seccion-historial";
  const resumen = document.createElement("summary");
  resumen.textContent = "Historial";
  const estado = document.createElement("p");
  estado.id = "historial-estado";
  const lista = document.createElement("ol");
  lista.id = "versiones";
  const mas = document.createElement("button");
  mas.id = "versiones-mas";
  mas.type = "button";
  mas.hidden = true;
  mas.textContent = "Ver más";
  seccion.append(resumen, estado, lista, mas);
  raiz.append(seccion);
  document.body.append(raiz);
  // El diálogo de restaurar (en la carcasa, fuera de las columnas).
  const dialogo = document.createElement("dialog");
  dialogo.id = "dialogo-restaurar";
  const form = document.createElement("form");
  form.method = "dialog";
  const texto = document.createElement("p");
  texto.id = "texto-restaurar";
  const confirmar = document.createElement("button");
  confirmar.type = "submit";
  confirmar.id = "confirmar-restaurar";
  confirmar.textContent = CONTROLS_TEXT.en.restore.confirm;
  const cancelar = document.createElement("button");
  cancelar.type = "button";
  cancelar.id = "cancelar-restaurar";
  cancelar.textContent = CONTROLS_TEXT.en.dialog.cancel;
  form.append(texto, confirmar, cancelar);
  dialogo.append(form);
  document.body.append(dialogo);
  const pedidas: unknown[] = [];
  const restauradas: { node: string; seq: number; baseSeq: number }[] = [];
  const cliente = {
    restoreVersion: (node: string, seq: number, baseSeq: number) => {
      restauradas.push({ node, seq, baseSeq });
      return restoreKind === undefined
        ? Promise.resolve({ kind: "rollback", restored_from: seq })
        : Promise.reject(new ErrorDeLectura("no", restoreKind));
    },
    leer: (metodo: string, params: Record<string, unknown>) => {
      pedidas.push({ metodo, params });
      if (negativa !== undefined) return Promise.reject(new ErrorDeLectura("no", negativa));
      const antes = params["before_seq"];
      const clave = typeof antes === "number" ? String(antes) : "";
      return Promise.resolve(paginas[clave]);
    },
  };
  montarHistorial(raiz, cliente, "n1", () => "SHA256:yo");
  return { pedidas, restauradas };
}

Object.assign(globalThis, {
  pruebas: {
    tablas: { montar: montarTablas },
    enlaces: { montar: montarEnlaces },
    filaRevision: { montar: montarFilaRevisionPrueba },
    historial: { montar: montarHistorialPrueba },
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
