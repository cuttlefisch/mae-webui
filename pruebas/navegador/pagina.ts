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

/**
 * La fila del estado de la revisión con un transporte de mentira. `respuesta`: el cuerpo JSON-RPC de
 * kb/review.status (o null: un 503). `alPedir`: el cuerpo de kb/review.request (por omisión, un
 * resultado vacío). Lo pedido queda en globalThis.pedidosRevision. Con el diálogo de «Pedir la
 * revisión» (un <dialog> nativo con los ids de app.html).
 */
function montarFilaRevisionPrueba(respuesta: unknown, alPedir?: unknown) {
  // Lo que responde kb/review.status; guardarPagina lo cambia y avisa, como al guardar lo escrito.
  let estado = respuesta;
  const oyentes = new Set<() => void>();
  Object.assign(globalThis, {
    guardarPagina: (r: unknown) => {
      estado = r;
      for (const f of oyentes) f();
    },
  });
  const pedidos: { method: string; params: unknown }[] = [];
  (globalThis as unknown as { pedidosRevision: typeof pedidos }).pedidosRevision = pedidos;
  const raiz = document.createElement("div");
  const fila = document.createElement("p");
  fila.id = "fila-revision";
  fila.hidden = true;
  raiz.append(fila);
  document.body.append(raiz);
  if (!document.getElementById("dialogo-pedir-revision")) {
    const d = document.createElement("dialog");
    d.id = "dialogo-pedir-revision";
    const f = document.createElement("form");
    f.method = "dialog";
    const campo = (tag: string, id: string) => {
      const el = document.createElement(tag);
      el.id = id;
      return el;
    };
    const etiqueta = (id: string, para: string) => {
      const l = document.createElement("label");
      l.id = id;
      l.htmlFor = para;
      return l;
    };
    const error = campo("p", "error-pedir-revision");
    error.hidden = true;
    error.setAttribute("role", "alert");
    const cancelar = campo("button", "cancelar-pedir-revision") as HTMLButtonElement;
    cancelar.type = "button";
    const enviar = campo("button", "enviar-pedir-revision") as HTMLButtonElement;
    enviar.type = "submit";
    f.append(
      campo("p", "intro-pedir-revision"),
      campo("p", "etiqueta-docs-pedir-revision"),
      campo("ul", "docs-pedir-revision"),
      etiqueta("etiqueta-motivo-pedir-revision", "motivo-pedir-revision"),
      campo("textarea", "motivo-pedir-revision"),
      campo("p", "ayuda-motivo-pedir-revision"),
      etiqueta("etiqueta-nombre-pedir-revision", "nombre-pedir-revision"),
      campo("input", "nombre-pedir-revision"),
      campo("p", "ayuda-nombre-pedir-revision"),
      error,
      cancelar,
      enviar,
    );
    d.append(f);
    document.body.append(d);
  }
  const json = (cuerpo: unknown) =>
    new Response(JSON.stringify(cuerpo), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  montarFilaRevision(raiz, {
    kb: "kb1",
    nodo: "n1",
    revisiones: "/_/editor/kb1/revisiones",
    pageTitle: () => "Procedimiento de prueba",
    alGuardado: (f) => {
      oyentes.add(f);
      return () => oyentes.delete(f);
    },
    pedir: (_u, init) => {
      const cuerpo = JSON.parse(typeof init.body === "string" ? init.body : "{}") as {
        id?: number;
        method: string;
        params: unknown;
      };
      pedidos.push({ method: cuerpo.method, params: cuerpo.params });
      if (cuerpo.method === "kb/review.request")
        return Promise.resolve(
          json({ jsonrpc: "2.0", id: cuerpo.id, ...(alPedir ?? { result: {} }) }),
        );
      return Promise.resolve(estado === null ? new Response("", { status: 503 }) : json(estado));
    },
  });
}

/**
 * La sección del historial (vista-historial.ts) con un cliente de mentira: `paginas` son las
 * respuestas de kb/history.list por before_seq ("" la primera), de get por "get:<seq>" y de diff por
 * "diff:<from>:<to>"; `negativa`, un kind con que falla; `restoreKind`, el de la primera restauración
 * (las siguientes salen bien). `cambiarPrimera` cambia la primera página de la lista.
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
      return restoreKind === undefined || restauradas.length > 1
        ? Promise.resolve({ kind: "rollback", restored_from: seq })
        : Promise.reject(new ErrorDeLectura("no", restoreKind));
    },
    leer: (metodo: string, params: Record<string, unknown>) => {
      pedidas.push({ metodo, params });
      if (negativa !== undefined) return Promise.reject(new ErrorDeLectura("no", negativa));
      const antes = params["before_seq"];
      const clave =
        metodo === "kb/history.get"
          ? `get:${String(params["seq"])}`
          : metodo === "kb/history.diff"
            ? `diff:${String(params["from"])}:${String(params["to"])}`
            : typeof antes === "number"
              ? String(antes)
              : "";
      return Promise.resolve(paginas[clave]);
    },
  };
  // La huella propia, y quién la oye: cambiarYo hace lo que la app cuando la sesión vuelve con otra.
  let yo = "SHA256:yo";
  const oyentes = new Set<() => void>();
  montarHistorial(
    raiz,
    cliente,
    "n1",
    () => yo,
    (f) => {
      oyentes.add(f);
      return () => oyentes.delete(f);
    },
  );
  const cambiarYo = (h: string) => {
    yo = h;
    for (const f of oyentes) f();
  };
  const cambiarPrimera = (pagina: unknown) => {
    paginas[""] = pagina;
  };
  return { pedidas, restauradas, cambiarYo, cambiarPrimera };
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
