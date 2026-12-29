// SPDX-License-Identifier: GPL-3.0-or-later
// La columna derecha de quien lee (una KB de solo lectura, o la vista publicada): el índice de la
// página («Contenido»), del cuerpo que ya se compuso, sin leer nada más; y, en una KB de solo lectura,
// el grafo y los retroenlaces, con la misma RightColumn de las vistas de trabajo, que aquí lee por
// HTTP (/_/kb/query) en vez de por la sesión del SharedWorker, que quien lee por el directorio no
// tiene.
import { rpcRequest } from "./rpc.ts";
import type { MountOptions, GraphHandle } from "../../vendor/quartz-chord-graph/mount.js";
import { esquemaDe, pintarEsquema } from "../componentes/esquema.ts";
import { paginaPublicada } from "./explorador-publicado.ts";
import type { Grouping } from "./grafo.ts";
import { uiLanguage, type Language } from "./idioma.ts";
import type { NodoDelIndice } from "./mensajes.ts";
import type { FilaPublicada } from "./publicada.ts";
import { RUTA_CONSULTA_REVISION, postRpc, type Pedir } from "./revisiones.ts";
import { resultado } from "./solo-lectura.ts";
import { META_TEXT } from "./textos-meta.ts";
import { RightColumn } from "./vista-derecha.ts";

/**
 * El grafo y los retroenlaces en la vista publicada (una KB con revisión). Apagado: MAE (0.14.345) niega
 * kb/query.graph a quien lee una KB con revisión; lo servirá sobre el texto publicado desde la versión
 * que lo añada. Al encenderlo hace falta además que la pasarela admita
 * sus parámetros (hoy rechaza todo `view` en kb/query.graph) y que compruebe que la respuesta es la
 * publicada (respuestaPermitida).
 */
export const GRAFO_EN_LA_PUBLICADA: boolean = false;

/** De qué texto sale el grafo de quien lee; null: sin grafo ni retroenlaces (solo el índice). */
export function fuenteDelGrafo(
  soloLectura: boolean,
  enPublicada: boolean = GRAFO_EN_LA_PUBLICADA,
): "trabajo" | "publicada" | null {
  if (soloLectura) return "trabajo";
  return enPublicada ? "publicada" : null;
}

const GRAPH = "kb/query.graph";

/**
 * kb/query.graph por HTTP, con las aristas de los cajones ("all", como en la columna de trabajo). Sin el
 * rodeo por los cuerpos de enlaces-cuerpo.ts: una lectura por página gastaría el tope de peticiones y
 * apuntaría cada página como leída.
 */
export async function llamarGrafo(
  kb: string,
  fuente: "trabajo" | "publicada",
  pedir: Pedir = (u, i) => fetch(u, i),
): Promise<unknown> {
  const params = {
    kb_id: kb,
    reading: "all",
    ...(fuente === "publicada" ? { view: "published" } : {}),
  };
  const r = await postRpc(RUTA_CONSULTA_REVISION, GRAPH, rpcRequest(GRAPH, params), pedir);
  return resultado(r, GRAPH);
}

type Fila = Pick<FilaPublicada, "node_id" | "title" | "tags" | "properties">;

/** El índice del grafo, de la lista leída por HTTP (la del explorador). */
export function indiceDeFilas(filas: readonly Fila[]): NodoDelIndice[] {
  return filas.map((f) => {
    const p = paginaPublicada(f);
    return {
      id: p.id,
      titulo: p.titulo,
      alias: [],
      etiquetas: [...f.tags],
      ...(p.tipo === undefined ? {} : { tipo: p.tipo }),
    };
  });
}

export interface ColumnaLectorDeps {
  kb: string;
  fuente: "trabajo" | "publicada" | null;
  /** La lista de la KB (de trabajo o publicada), la misma que usan el índice y el explorador. */
  lista(): Promise<{ nodes: readonly Fila[] }>;
  /** Enseña o quita la columna (sin nada que enseñar, fuera). */
  visible(si: boolean): void;
  nodeHref(id: string): string;
  go(href: string): void;
  grouping?: Grouping;
  pedir?: Pedir;
  mountGraph?: (el: HTMLElement, o: MountOptions) => GraphHandle;
  language?: Language;
}

/** La columna de una página (o del índice) que se está viendo. */
export interface VistaColumna {
  /** El cuerpo que se compone, y cómo ir a su apartado n-ésimo: pinta el índice de la página. */
  texto(cuerpo: string, ir: (apartado: number) => void): void;
  /** La página es otra que la pedida (se pidió el id de un apartado suyo). */
  pagina(nodo: string): void;
  soltar(): void;
}

export class ColumnaLector {
  private grafo: RightColumn | undefined;
  /**
   * Si la lista de la columna del grafo falló: la siguiente vez se hace otra (y se lee otra vez), en vez
   * de quedarse con el fallo hasta recargar.
   */
  private listaFallida = false;
  private readonly d: ColumnaLectorDeps;

  constructor(d: ColumnaLectorDeps) {
    this.d = d;
  }

  /**
   * Pone en `derecha` la plantilla `molde` (t-nodo-der, o t-indice-der sin `nodo`), sin lo que no es de
   * quien lee. El grafo es el mismo de una página a otra.
   */
  mostrar(derecha: Element, molde: DocumentFragment, nodo: string | undefined): VistaColumna {
    const { fuente } = this.d;
    molde.querySelector("#propiedades-pagina")?.remove();
    if (fuente === null) {
      molde.querySelector("#seccion-grafo")?.remove();
      molde.querySelector("#seccion-retroenlaces")?.remove();
    }
    const titulo = molde.querySelector<HTMLElement>("#h-esquema");
    if (titulo) {
      const lang = this.d.language ?? uiLanguage();
      titulo.textContent = META_TEXT[lang].contents;
      titulo.lang = lang;
    }
    derecha.replaceChildren(molde);
    let soltarGrafo: () => void = () => undefined;
    if (fuente !== null) soltarGrafo = this.columnaDelGrafo(fuente).show(derecha, nodo);
    this.d.visible(fuente !== null);
    return {
      texto: (cuerpo, ir) => {
        const lista = derecha.querySelector<HTMLElement>("#esquema");
        if (!lista) return;
        const encabezados = esquemaDe(cuerpo);
        pintarEsquema(lista, derecha.querySelector("#n-esquema"), encabezados, (linea) => {
          ir(encabezados.findIndex((e) => e.linea === linea));
        });
        this.d.visible(fuente !== null || encabezados.length > 0);
      },
      pagina: (otra) => {
        if (fuente === null || nodo === undefined) return;
        soltarGrafo();
        soltarGrafo = this.columnaDelGrafo(fuente).show(derecha, otra);
      },
      soltar: () => {
        soltarGrafo();
      },
    };
  }

  destroy(): void {
    this.grafo?.destroy();
    this.grafo = undefined;
  }

  private columnaDelGrafo(fuente: "trabajo" | "publicada"): RightColumn {
    const d = this.d;
    if (this.listaFallida) {
      this.listaFallida = false;
      this.grafo?.destroy();
      this.grafo = undefined;
    }
    return (this.grafo ??= (() => {
      const lista = d.lista().then((l) => indiceDeFilas(l.nodes));
      lista.catch(() => {
        this.listaFallida = true;
      });
      return new RightColumn({
        client: {
          // Con la lista: si falla, el grafo lo dice en vez de quedarse leyendo.
          readGraph: async () => {
            const [, grafo] = await Promise.all([lista, llamarGrafo(d.kb, fuente, d.pedir)]);
            return grafo;
          },
        },
        onIndex: (f) => {
          let vivo = true;
          void lista.then(
            (nodos) => {
              if (vivo) f(nodos);
            },
            () => undefined,
          );
          return () => {
            vivo = false;
          };
        },
        // Sin sesión que esperar: la lectura va por HTTP.
        whenSession: (leer) => {
          leer();
          return () => undefined;
        },
        nodeHref: (id) => d.nodeHref(id),
        go: (href) => {
          d.go(href);
        },
        ...(d.grouping ? { grouping: d.grouping } : {}),
        ...(d.mountGraph ? { mountGraph: d.mountGraph } : {}),
        ...(d.language ? { language: d.language } : {}),
      });
    })());
  }
}
