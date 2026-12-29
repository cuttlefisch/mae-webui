// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que se dicen las pestañas y el SharedWorker (ADR-0004): un MessagePort por pestaña. Los cambios
// viajan como ChangeSet.toJSON (se pueden clonar), con el clientID de collab de la pestaña que los hizo.
// Los campos (ADR-0016) viajan como intención (de la pestaña) y como valor (del SharedWorker).
import type { CamposNodo, Conjunto, Marca } from "./campos.ts";

/** Un nodo del índice de la KB, como llega a la pestaña. */
export interface NodoDelIndice {
  id: string;
  titulo: string;
  alias: string[];
  etiquetas: string[];
  /** Su tipo (:KIND:), si la lista del demonio lo trae. */
  tipo?: string;
}

/** Un cambio de collab, serializable: ChangeSet.toJSON y quién lo hizo. */
export interface CambioSerial {
  changes: unknown;
  clientID: string;
}

/**
 * Por qué está así la sesión, cuando la interfaz hace algo según el caso: se decide por esto; el
 * detalle es solo lo que se enseña, y cambiar su redacción o traducirlo no cambia nada.
 */
export type Motivo =
  /** not_member: sin acceso a la KB, o no existe. */
  | "sin-acceso"
  /** kb/join «pending»: la entrada espera a que la acepten. */
  | "pendiente"
  /** kb_withdrawn. */
  | "retirada"
  /** published_view_only. */
  | "solo-publicada"
  /** identity_not_bound: la cuenta no tiene clave vinculada. */
  | "sin-vincular"
  /**
   * /ws 4410 (key_revoked): la clave de la sesión se revocó (se sustituyó aquí, en otro navegador, o la
   * quitó un administrador).
   */
  | "clave-sustituida"
  /** Lo escrito espera la clave para firmarse. */
  | "sin-clave"
  /** Se reintenta guardar tras un fallo pasajero. */
  | "reintentando"
  /** Se dejó de reintentar. */
  | "sin-guardar";

/** Cómo está un nodo para las pestañas. */
/**
 * El kind (de mae-web, no de MAE) de un acto firmado que no salió porque la clave no está abierta
 * (proveedor.ts, SinClaveAbierta): las pestañas deciden por él, nunca por el texto.
 */
export const KIND_CLAVE_CERRADA = "key_not_open";

/** El detalle del estado mientras lo escrito espera la clave para firmarse (proveedor.ts). */
export const MENSAJE_SIN_CLAVE = "abre tu clave para guardar: lo escrito espera, sin firmar";
/** El detalle del estado mientras se reintenta guardar tras un fallo pasajero de MAE (reintento.ts). */
export const MENSAJE_REINTENTANDO = "MAE no pudo guardar: reintentando";
/** Y cuando se acabaron los reintentos. */
export const MENSAJE_SIN_REINTENTAR =
  "MAE sigue sin poder guardar: se dejó de reintentar; guarda una copia";

export interface ModoNodo {
  soloLectura: boolean;
  /** Si el nodo dejó de escribir: por qué (MotivoBloqueo) y el mensaje. */
  parado?: { motivo: string; mensaje: string; motivoSesion?: Motivo };
}

export type DePestana =
  /**
   * El primer mensaje de cada pestaña: con qué editor y KB trabaja el SharedWorker (`url`: la ruta de
   * /ws de C; parametros.ts).
   */
  | { t: "hola"; editor: string; kb: string; url: string }
  | { t: "abrir"; nodo: string }
  /** «Try again» after not_member (no-access.ts): one new kb/join. */
  | { t: "retry-access" }
  | { t: "empujar"; nodo: string; version: number; cambios: CambioSerial[] }
  /** Pide los cambios desde `version` (le falta alguno). */
  | { t: "traer"; nodo: string; version: number }
  /** Ya tiene hasta `version` (para que el SharedWorker pueda olvidar lo anterior). */
  | { t: "visto"; nodo: string; version: number }
  | { t: "cerrar"; nodo: string }
  /**
   * Un cambio del título: lo tenía en `base` (el último que le dio el SharedWorker) y lo quiere en
   * `valor`. Uno en vuelo a la vez por nodo: el siguiente, tras la respuesta ("campos" con `eco`).
   */
  | { t: "titulo"; nodo: string; base: string; valor: string }
  /**
   * Poner un valor en un conjunto (etiquetas o alias) o quitarlo. Uno en vuelo a la vez por nodo,
   * aparte del título: el siguiente, tras la respuesta ("campos" con `eco: "conjunto"`).
   */
  | { t: "conjunto"; nodo: string; campo: Conjunto; op: "poner" | "quitar"; valor: string }
  /**
   * Poner el TODO o la prioridad (null: quitarlo). En la misma cola que los conjuntos: uno en vuelo
   * a la vez, el siguiente tras la respuesta ("campos" con `eco: "marca"`).
   */
  | { t: "marca"; nodo: string; campo: Marca; valor: string | null }
  /**
   * Poner una propiedad (null: quitarla), con la clave y el valor como se guardan. En la misma cola
   * ("campos" con `eco: "propiedad"`).
   */
  | { t: "propiedad"; nodo: string; clave: string; valor: string | null }
  /**
   * Dónde está el cursor de quien edita (presencia): posiciones del texto de la `version` que
   * la pestaña tiene confirmada (sin lo suyo aún sin aceptar). Solo la pestaña con el foco.
   */
  | { t: "cursor"; nodo: string; version: number; anchor: number; head: number }
  /** La página no se ve (otra pestaña, minimizada, en la caché de ida y vuelta): su cursor, fuera. */
  | { t: "oculta" }
  /** Quiere la lista de nodos de la KB (el índice), ahora y cada vez que cambie. */
  | { t: "indice" }
  /**
   * Una lectura del demonio por la sesión (/ws) del SharedWorker: solo las de LECTURAS_POR_SESION, y
   * siempre de la KB de la sesión (el SharedWorker pone su kb_id). Contesta «leido» con el mismo id.
   */
  | { t: "leer"; id: number; metodo: string; params: Record<string, unknown> }
  /**
   * Crear, renombrar (en la lista) o borrar una página (ADR-036, enmienda 2, de MAE): lo hace el
   * proveedor del SharedWorker, firmado si la KB firma. Contesta «leido» con el mismo id (crear: con
   * el id de la página nueva).
   */
  | { t: "pagina"; id: number; accion: "crear"; titulo: string }
  | { t: "pagina"; id: number; accion: "renombrar"; nodo: string; titulo: string }
  | { t: "pagina"; id: number; accion: "borrar"; nodo: string }
  /** Restaurar la versión `seq` de una página, vista con `baseSeq` la última (ADR-116 de MAE). */
  | { t: "restore"; id: number; node: string; seq: number; baseSeq: number }
  | { t: "adios" };

/**
 * Las lecturas que una pestaña puede pedir por la sesión del SharedWorker: el historial de una página
 * (ADR-116 de MAE), el mapa de las plantas, el grafo de la KB, la búsqueda en su texto y los
 * títulos con los de su papelera.
 * Ninguna escribe; lo demás se niega sin llegar al demonio.
 */
export const LECTURAS_POR_SESION: ReadonlySet<string> = new Set([
  "kb/history.list",
  "kb/history.get",
  "kb/history.diff",
  // El mapa de las plantas (ADR-122 de MAE): una página de la KB con el modelo en un bloque json, con
  // el permiso de la KB (y la vista publicada para quien solo lee).
  "kb/query.get",
  // El grafo de la KB (la columna derecha de una página: vista-derecha.ts): sus páginas y sus enlaces,
  // en una lectura con su tope. Es la copia de trabajo, con los borradores: solo para el editor.
  "kb/query.graph",
  // La búsqueda en el texto de la KB (el buscador de la columna izquierda: buscar.ts): solo lee, y el
  // demonio pone sus topes (kb_query_max_search_results resultados; max_scan_nodes páginas miradas).
  "kb/query.search",
  // Cuántas páginas enlazan a una, en el diálogo de borrarla (vista-paginas.ts; ADR-125 D2 de MAE).
  "kb/query.links",
  // Las páginas de la KB y las de su papelera con el título que tenían (ADR-125 D6 de MAE, 0.14.291):
  // la vista previa compone «borrado» un enlace a una de ellas. Solo lee.
  "kb/query.titles",
]);

export type DeTrabajador =
  /** `pendiente`: hay cambios sin mandar en el SharedWorker (se pierden si se cierra la última pestaña). */
  | { t: "estado"; estado: string; detalle?: string; motivo?: Motivo; pendiente?: boolean }
  /** La respuesta a «leer»: su resultado, o el error (su texto y, si MAE lo da, su kind). */
  | { t: "leido"; id: number; resultado: unknown }
  | { t: "leido"; id: number; error: string; kind?: string }
  | {
      t: "abierto";
      nodo: string;
      texto: string;
      version: number;
      modo: ModoNodo;
      campos: CamposNodo;
    }
  | {
      t: "no-abierto";
      nodo: string;
      mensaje: string;
      /** «retirado»: el nodo no está en la KB (ni en su lista: borrado, en la papelera o nunca estuvo). */
      motivo?: "retirado";
      /** Si no se abrió porque la sesión terminó: por qué. */
      motivoSesion?: Motivo;
    }
  /** El título de la lista de una página no se pudo cambiar (MAE lo negó), o ya sí (null). */
  | { t: "titulo-lista"; nodo: string; error: string | null }
  /** Cambios aceptados, en orden, desde la versión `desde`. */
  | { t: "cambios"; nodo: string; desde: number; cambios: CambioSerial[] }
  /** La pestaña está tan atrás que no se la puede poner al día cambio a cambio: texto nuevo. */
  | { t: "recargar"; nodo: string; texto: string; version: number }
  | { t: "modo"; nodo: string; modo: ModoNodo }
  /**
   * Los campos del nodo, cada vez que cambian. Con `eco`, la respuesta a un "titulo" o un "conjunto"
   * de esta pestaña (ya escrito, o no: `error` dice por qué). Como en "rechazado": "modo", el nodo es de solo lectura
   * o está parado (la pestaña guarda lo suyo y lo manda cuando se pueda); "invalido", no se podrá
   * escribir nunca (la pestaña lo deja).
   */
  | {
      t: "campos";
      nodo: string;
      campos: CamposNodo;
      eco?: "titulo" | "conjunto" | "marca" | "propiedad";
      error?: { motivo: "modo" | "invalido"; mensaje: string };
    }
  /**
   * Un empujón que no se aceptó (un fallo, no un conflicto: esos se rebasan). "modo": el nodo es de
   * solo lectura o está parado (la pestaña guarda lo suyo y espera al modo). "invalido": no se podrá
   * aceptar nunca (detrás llega "recargar", y lo no enviado se pierde: la pestaña lo dice). "tope":
   * igual, porque dejaría el nodo por encima de su tope de tamaño (ADR-109 D6), y la pestaña dice eso;
   * pero los `aceptados` primeros cambios del empujón sí caben y se aceptaron (van en el texto de
   * "recargar"): no se pierden, y el cursor se queda detrás de ellos.
   */
  | { t: "rechazado"; nodo: string; motivo: "modo" | "invalido"; mensaje: string }
  | { t: "rechazado"; nodo: string; motivo: "tope"; mensaje: string; aceptados: number }
  /**
   * El cursor de otro (`quien`: su sesión del demonio), en posiciones del texto de la `version` del
   * nodo en el SharedWorker. Una pestaña que no está en esa versión lo deja pasar: llegará otro.
   */
  | {
      t: "presencia";
      nodo: string;
      quien: number;
      nombre: string;
      version: number;
      anchor: number;
      head: number;
    }
  /** Ese otro ya no está (pasó un rato sin decir nada, o se fue). */
  | { t: "presencia-fuera"; nodo: string; quien: number }
  /** Los nodos de la KB, con su título, sus alias y sus etiquetas (a quien pidió el índice). */
  | { t: "indice"; nodos: NodoDelIndice[] }
  /**
   * La lista de nodos no llega (kb/query.list falló): por qué; sin `motivo`, que ya llega otra vez.
   * Se reintenta sola (proveedor.ts, refrescarTitulos).
   */
  | { t: "indice-fallo"; motivo?: string };
