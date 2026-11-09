// SPDX-License-Identifier: GPL-3.0-or-later
// El almacén de lectura (docs/arquitectura.org, "Servicio de lectura"): por nodo, el HTML que
// compone mae-org y sus metadatos, con la versión de origen y la del compositor de las que sale.
//
// Se pone al día *sondeando* (MAE #869): recorre =kb/query.list=, compara la versión de
// cada nodo con la suya y trae y compone solo lo que cambió. Compone con la misma función y el
// mismo mapa de enlaces que la vista previa del editor (src/mae-org/componer.ts,
// src/mae-org/enlaces.ts).
//
// La página de un nodo depende también de los títulos de los nodos a los que enlaza (y de si
// existen). Cuando un título cambia, o un nodo aparece o desaparece, se recomponen *todas*: el campo
// =links= del nodo no tiene por qué listar todos los enlaces del cuerpo, y quedarse corto dejaría
// páginas viejas sin ningún error. Los títulos cambian poco; afinar esto, cuando se mida.
//
// Nunca se publica algo a medias ni en silencio: un cuerpo truncado por el demonio o una
// composición que falla dejan la página anterior (si la había) y lo dicen en el índice; un nodo que
// el demonio no puede leer se queda como estaba, marcado, y nunca se borra por eso.
//
// La lógica no toca ni la red ni el disco: lee de una FuenteKb y escribe en un DestinoAlmacen.
import type { Composicion, EntradaComposicion } from "../mae-org/componer.ts";
import { mapaDeEnlaces } from "../mae-org/enlaces.ts";

/** Un nodo, como lo da =kb/query.list=. */
export interface NodoListado {
  id: string;
  version?: string;
  title?: unknown;
  unavailable?: boolean;
}

export interface PaginaLista {
  nodes: NodoListado[];
  next_after: string | null;
}

/** Un nodo, como lo da =kb/query.get= (lo que usa el almacén). */
export interface NodoTraido {
  version: string;
  body: string;
  body_truncated: boolean;
}

export interface FuenteKb {
  listar(after: string | undefined): Promise<PaginaLista>;
  traer(id: string): Promise<NodoTraido>;
}

export type EstadoEntrada = "al-dia" | "no-disponible" | "error";

/** Lo que el almacén sabe de un nodo (el índice). */
export interface EntradaIndice {
  id: string;
  titulo: string;
  /** La versión de origen de la página que hay (vacía si nunca hubo una). */
  version: string;
  /** El compositor de la página que hay. */
  compositor: string;
  estado: EstadoEntrada;
  /** Si el estado es "error" o "no-disponible", por qué. */
  motivo?: string;
  diagnosticos: string[];
  /** Si hay una página escrita para este nodo. */
  pagina: boolean;
}

export interface DestinoAlmacen {
  /** El índice que hay (vacío la primera vez). */
  leerIndice(): Map<string, EntradaIndice>;
  escribirPagina(id: string, html: string): void;
  /** De una vez: quien lo lee nunca ve uno a medias. */
  escribirIndice(entradas: readonly EntradaIndice[]): void;
  /** Quita las páginas que no son de `conservar` (las de nodos que se fueron, o huérfanas). */
  podar(conservar: ReadonlySet<string>): void;
  /** Cómo fue la última pasada completa: quien lee sabe si el almacén sigue vivo. */
  escribirEstado(estado: EstadoPasada): void;
}

export interface Resumen {
  compuestos: number;
  borrados: number;
  errores: number;
}

export interface EstadoPasada extends Resumen {
  /** Cuándo acabó la última pasada completa (ISO 8601). */
  ultimaPasada: string;
  nodos: number;
}

/** El título de un nodo para el mapa de enlaces: el mismo criterio que el índice del editor. */
export function tituloDe(n: NodoListado): string {
  return typeof n.title === "string" && n.title.trim() !== "" ? n.title.trim() : n.id;
}

/**
 * Toda la lista, página a página, en el orden del demonio (nunca se reordena: el orden es el de los
 * bytes del identificador, no el de JavaScript). Si la lista no avanza (un `next_after` que se
 * repite), es un error y no un bucle sin fin.
 */
export async function listarTodo(fuente: FuenteKb): Promise<NodoListado[]> {
  const todos: NodoListado[] = [];
  const vistos = new Set<string>();
  let after: string | undefined;
  for (;;) {
    const pagina = await fuente.listar(after);
    todos.push(...pagina.nodes);
    if (pagina.next_after === null) return todos;
    if (vistos.has(pagina.next_after) || pagina.next_after === after) {
      throw new Error(`la lista del demonio no avanza (next_after: ${pagina.next_after})`);
    }
    vistos.add(pagina.next_after);
    after = pagina.next_after;
  }
}

export class Almacen {
  private readonly fuente: FuenteKb;
  private readonly destino: DestinoAlmacen;
  private readonly componer: (e: EntradaComposicion) => Composicion;
  private readonly compositor: string;
  private readonly ahora: () => Date;

  constructor(opciones: {
    fuente: FuenteKb;
    destino: DestinoAlmacen;
    componer: (e: EntradaComposicion) => Composicion;
    /** La versión del compositor (la huella del WASM de mae-org y la del formato del almacén). */
    compositor: string;
    /** El reloj (las pruebas dan uno fijo). */
    ahora?: () => Date;
  }) {
    this.fuente = opciones.fuente;
    this.destino = opciones.destino;
    this.componer = opciones.componer;
    this.compositor = opciones.compositor;
    this.ahora = opciones.ahora ?? (() => new Date());
  }

  /** Una pasada: deja el almacén como la KB ahora. */
  async sincronizar(): Promise<Resumen> {
    const lista = await listarTodo(this.fuente);
    const antes = this.destino.leerIndice();
    const resumen: Resumen = { compuestos: 0, borrados: 0, errores: 0 };

    // El título de cada nodo: el de su propio documento, el que da kb/query.list (el que vale, según
    // MAE; el de la colección es solo una pista de cuando se creó). Uno que el demonio no puede leer
    // ahora se queda con el que tenía, aunque llegue con alguno: ese es el de la colección, no fiable
    // (MAE). Si no, las páginas que lo enlazan cambiarían de texto y volverían al leerlo.
    const titulos = new Map(
      lista.map((n) => [n.id, n.unavailable ? (antes.get(n.id)?.titulo ?? n.id) : tituloDe(n)]),
    );
    // El mapa de enlaces, de la lista (el mismo que compone la vista previa).
    const enlaces = mapaDeEnlaces([...titulos].map(([id, titulo]) => ({ id, titulo })));
    // ¿Cambió algo de lo que dependen todas las páginas? Un título, o un nodo que aparece o se va.
    const ahora = titulos;
    const cambioElMapa =
      ahora.size !== antes.size ||
      [...ahora].some(([id, titulo]) => antes.get(id)?.titulo !== titulo);

    const despues: EntradaIndice[] = [];
    for (const n of lista) {
      const previa = antes.get(n.id);
      const titulo = titulos.get(n.id) ?? n.id;
      if (n.unavailable) {
        // El demonio no puede leerlo ahora: se queda lo que había, marcado. Nunca se borra por esto.
        despues.push({
          ...(previa ?? {
            id: n.id,
            version: "",
            compositor: "",
            diagnosticos: [],
            pagina: false,
          }),
          titulo,
          estado: "no-disponible",
          motivo: "el demonio no puede leer este nodo ahora",
        });
        continue;
      }
      const alDia =
        previa !== undefined &&
        previa.estado === "al-dia" &&
        previa.version === n.version &&
        previa.compositor === this.compositor &&
        !cambioElMapa;
      if (alDia) {
        despues.push(previa);
        continue;
      }
      despues.push(await this.componerNodo(n.id, titulo, previa, enlaces, resumen));
    }

    // Lo que ya no está en la lista se va: primero el índice (que ya no lo nombra), después sus
    // páginas, y con ellas cualquier página que el índice no nombre (de una pasada que se cortó).
    const listados = new Set(lista.map((n) => n.id));
    for (const id of antes.keys()) if (!listados.has(id)) resumen.borrados++;
    this.destino.escribirIndice(despues);
    this.destino.podar(new Set(despues.filter((e) => e.pagina).map((e) => e.id)));
    this.destino.escribirEstado({
      ...resumen,
      nodos: despues.length,
      ultimaPasada: this.ahora().toISOString(),
    });
    return resumen;
  }

  private async componerNodo(
    id: string,
    titulo: string,
    previa: EntradaIndice | undefined,
    enlaces: ReturnType<typeof mapaDeEnlaces>,
    resumen: Resumen,
  ): Promise<EntradaIndice> {
    const mal = (motivo: string): EntradaIndice => {
      resumen.errores++;
      return {
        id,
        titulo,
        version: previa?.version ?? "",
        compositor: previa?.compositor ?? "",
        diagnosticos: previa?.diagnosticos ?? [],
        pagina: previa?.pagina ?? false,
        estado: "error",
        motivo,
      };
    };
    let nodo: NodoTraido;
    try {
      nodo = await this.fuente.traer(id);
    } catch (e) {
      return mal(`no se pudo traer: ${e instanceof Error ? e.message : String(e)}`);
    }
    // Un cuerpo truncado no es el documento: no se publica.
    if (nodo.body_truncated)
      return mal("el demonio dio el cuerpo truncado (más grande que su tope)");
    let c: Composicion;
    try {
      c = this.componer({ texto: nodo.body, enlaces });
    } catch (e) {
      return mal(`mae-org no pudo componer: ${e instanceof Error ? e.message : String(e)}`);
    }
    try {
      this.destino.escribirPagina(id, c.html);
    } catch (e) {
      // Una página que no se puede escribir es un error de ese nodo, no de la pasada entera.
      return mal(`no se pudo escribir la página: ${e instanceof Error ? e.message : String(e)}`);
    }
    resumen.compuestos++;
    return {
      id,
      titulo,
      version: nodo.version,
      compositor: this.compositor,
      estado: "al-dia",
      diagnosticos: [...new Set(c.diagnosticos.map((d) => d.kind))],
      pagina: true,
    };
  }
}
