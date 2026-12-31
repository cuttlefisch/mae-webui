// SPDX-License-Identifier: GPL-3.0-or-later
// El proveedor MAE (ADR-0004): habla el sobre de MAE (JSON-RPC) por una conexión, une la sesión a la
// KB, abre nodos y les lleva y trae cambios. Vive en el SharedWorker; no sabe de pestañas ni de
// CodeMirror. La conexión es la del transporte C de MAE (transporte-c.ts), la única.
//
// - Se une a la KB con kb/join, que es lo que suscribe la sesión a los cambios de otros. La
//   presencia pide además awareness_update con notifications/subscribe, siempre con
//   sync_update en la misma petición: hasta MAE 0.14.137 subscribe *sustituía* la lista, y sin él
//   dejaría de llegar lo de otros (desde #867 añade; pedirlo igual no cuesta nada).
// - El documento de colección de la KB (kbc:<kb>) es estado vivo: llega con kb/join y después con
//   cada sync_update. De él salen los nodos que existen, el rol y la época de esta identidad.
//   Lo que cambia ahí (un nodo quitado, un cambio de rol, dejar de ser miembro) se trata cuando
//   llega, como algo esperado, y no cuando una petición falla.
// - Cada fallo se queda en su alcance: la conexión se recupera reconectando; un nodo que ya no está,
//   o cuyo cambio MAE rechaza sin que la colección lo explique, se para solo él (con su texto, lo no
//   enviado incluido, en las pestañas); un nodo que existe pero no se pudo traer se reintenta solo
//   él. Solo lo que es de la sesión (dejar de ser miembro, otro escribiendo con la misma identidad)
//   para el proveedor entero.
// - Al volver no se manda nada hasta terminar el saludo y traer el estado de cada nodo (lo que otros
//   escribieron mientras tanto). Reenviar lo que el demonio ya tenía no estropea nada (Yjs).
// - Si cambia la época con cambios sin mandar (un cambio de rol, sin conexión o no), se trae el
//   estado del nodo y se reautorizan con el identificador nuevo (NodoCompartido.reautorizar)
//   antes de mandarlos.
// - Con C (ADR-0004, enmienda del 2026-11-14): el principal sale de session/hello y tiene que ser el
//   de kb/join; ningún mensaje pasa del tope de una trama (los cambios grandes se escriben en partes,
//   y uno que aun así no cabe para solo su nodo); un cierre 4403 (la renovación traía otra identidad)
//   termina la sesión, uno 4401 reconecta, y uno 1009 para los nodos con un cambio en vuelo (no se
//   reenvía); session/doc_closed vuelve a unirse a la KB y trae otra vez lo cerrado. La presencia va en
//   la forma de y-protocols, y el nombre de quien la manda sale del principal que sella MAE.
// - kb/join va por páginas (ADR-022 de MAE, enmienda 1; union-paginada.ts): el demonio llena cada
//   respuesta hasta su tope de salida (limits.max_outbound_bytes), así que una KB de cualquier tamaño
//   se une por C. La unión solo cuenta como hecha con la última página; un fallo a medias se trata
//   como el de una unión de una sola respuesta.
// - Un cierre 1011 «response_too_large» (una respuesta que aun así pasa del tope de salida: MAE pone
//   al menos un nodo en cada página, así que pasa si un nodo, o la colección con un nodo, no cabe en
//   él) para esta KB sin reintentar: volver a unirse daría otra vez lo mismo. Cada KB tiene su
//   proveedor (su SharedWorker): las demás siguen.
import { rpcRequest } from "./rpc.ts";
import { documentoDePaginaNueva, esKbOrgLiteral, idDePaginaNueva } from "./pagina-nueva.ts";
import type { ManifiestoPorFirmar, RollbackToSign } from "./llavero.ts";
import type { ContentOpHeader, SignedManifestOp, SignedRollbackOp } from "mae-crypto";
import type { OperacionPorFirmar } from "./llavero.ts";
import * as Y from "yjs";
import { aBase64, deBase64 } from "../comun/base64.ts";
import { datosDeError, tipoDeError } from "../demonio/errores.ts";
import { listarKb, titulosDeLista } from "../demonio/lista-kb.ts";
import { idClienteKb } from "../demonio/kb.ts";
import { type HeldState, holdsConfirmed } from "./confirmed-state.ts";
import { clasificar, type Decision } from "./clasificar-error.ts";
import { codificarAwareness, descodificarAwareness } from "./awareness-yjs.ts";
import { CerradaAntesDelSaludo, TicketThrottled, TramaDemasiadoGrande } from "./conexion.ts";
import {
  type Motivo,
  MENSAJE_REINTENTANDO,
  MENSAJE_SIN_CLAVE,
  MENSAJE_SIN_REINTENTAR,
  LECTURAS_POR_SESION,
} from "./mensajes.ts";
import { ESPERA_MAXIMA_MS, esperaDeReintento, MAX_REINTENTOS_GUARDADO } from "./reintento.ts";
import { NodoBloqueado, NodoCompartido, TOPE_CUERPO_NODO } from "./nodo.ts";
import { WRITING_ROLES } from "./papel-kb.ts";
import {
  EncarnacionCambiada,
  NoEsMiembro,
  UnionImposible,
  unirsePorPaginas,
} from "./union-paginada.ts";
import {
  estadoAwareness,
  type FilaColumna,
  leerPresencia,
  type PresenciaMae,
} from "./presencia.ts";

type Mensaje = Record<string, unknown>;

/** Los límites de una sesión de C (session/hello, B2). */
export interface LimitesSesion {
  /** Lo más que puede llevar una trama, en bytes (max_frame_bytes). */
  maxBytesTrama: number;
  /** Cuántos documentos puede tener abiertos la sesión (max_open_docs; 0, sin tope). Una KB unida
   * cuenta uno: el proveedor solo se une a la suya. */
  maxDocs: number;
}

/** Una conexión con el demonio que lleva el sobre tal cual: un objeto JSON-RPC por mensaje. */
export interface Conexion {
  /** Lanza TramaDemasiadoGrande si el mensaje no cabe en una trama (y entonces no sale). */
  enviar(mensaje: Mensaje): void;
  alRecibir(oyente: (m: Mensaje) => void): void;
  /** Una vez, cuando la conexión se cierra (por cualquier lado), con el código de cierre si lo hay. */
  alCerrar(oyente: (motivo: string, codigo?: number) => void): void;
  cerrar(): void;
  /**
   * El principal de la sesión (C: session/hello). Sin él no se sigue: el identificador de cliente Yjs
   * sale de él.
   */
  readonly principal?: string;
  /** Los límites de la sesión, si los dice el transporte (C: session/hello). */
  readonly limites?: LimitesSesion;
  /** Si el demonio exige firmar en esta conexión (C: session/hello, content_ops.signed). */
  readonly firmaRequerida?: boolean;
}

/**
 * Lo que se deja en cada trama para el sobre de un kb/node_update (método, identificadores, KB y
 * nodo): de sobra para los de verdad; uno que no quepa igual no sale (TramaDemasiadoGrande).
 */
export const MARGEN_SOBRE = 4096;

/** Lo más que se une en un kb/node_update para que quepa en una trama: el update va en base64. */
export function bytesDeUpdateParaTrama(trama: number): number {
  return Math.max(0, Math.floor((trama - MARGEN_SOBRE) / 4) * 3);
}

/**
 * Lo más que se inserta en un solo cambio de Yjs para que quepa en una trama: cada unidad UTF-16 son
 * 3 bytes de UTF-8 como mucho, y Yjs añade algo (de sobra con 1024 bytes).
 */
export function unidadesParaTrama(trama: number): number {
  return Math.max(2, Math.floor((bytesDeUpdateParaTrama(trama) - 1024) / 3));
}

/** Un identificador de cliente de presencia al azar (de 1 a 2^32-1: MAE no admite el 0). */
function idPresenciaAlAzar(): number {
  const v = new Uint32Array(1);
  crypto.getRandomValues(v);
  return (v[0] ?? 0) || 1;
}

export type EstadoProveedor =
  "conectando" | "en-linea" | "sincronizando" | "sin-conexion" | "bloqueado" | "cerrado";

export interface OpcionesProveedor {
  kb: string;
  conectar: () => Promise<Conexion>;
  /** Espera antes del intento `n` de reconexión (1, 2, …), en milisegundos. */
  espera?: (n: number) => number;
  /** Plazo de cada petición, en milisegundos: pasado, la conexión se da por perdida. */
  plazoMs?: number;
  /** Lo más que se une en un solo kb/node_update, en bytes. */
  maxBytesUpdate?: number;
  /** El tope del cuerpo de cada nodo, en bytes de UTF-8 (ADR-109 D6; 0, sin tope). */
  topeCuerpoNodo?: number;
  /**
   * Cada cuánto se vuelven a pedir los títulos de los nodos (kb/query.list), en milisegundos: un
   * nodo que se renombra cambia su documento, no la colección, y no hay aviso de eso todavía (llegará
   * con el aviso de cambios de MAE). Por omisión 30 s: renombrar es raro, el índice del editor no tiene un
   * objetivo de frescura propio, y cada vuelta recorre la KB entera (una vez por navegador y KB: el
   * SharedWorker). Si falla, se espera el doble cada vez, hasta 5 min. Además se piden cuando cambian
   * los nodos de la colección, salvo si la última petición falló: entonces, en el siguiente intento.
   */
  refrescoTitulosMs?: number;
  /** Cuánto se conserva un nodo que ya nadie tiene (soltarNodo), en milisegundos. */
  graciaLiberarMs?: number;
  /**
   * La firma de las operaciones de contenido (ADR-0017, enmienda del 2026-11-21): si `debe()`, cada
   * kb/node_update sale con la cabecera de `firmar`, y sin ella (la clave no está abierta: null) no
   * sale nada; lo escrito espera, como sin conexión, hasta mandarPendientes. Sin esto, sin firmar.
   */
  firma?: {
    debe: () => boolean;
    firmar: (o: OperacionPorFirmar) => ContentOpHeader | null;
    /** Las operaciones de lista (crear, renombrar, borrar una página); null sin la clave abierta. */
    firmarManifiesto?: (o: ManifiestoPorFirmar) => SignedManifestOp | null;
    /** La petición de restaurar una versión (ADR-116 P4 de MAE); null sin la clave abierta. */
    signRollback?: (o: RollbackToSign) => SignedRollbackOp | null;
    /**
     * La sesión acabó o cambió de identidad (para olvidar la clave): un cierre 4401 (el servidor de
     * sesión al acabarla, o el demonio cuando no se pudo renovar) o 4403 (otra identidad), o el
     * principal de session/hello al conectar. O 4410: la clave se sustituyó (revocada, en otro
     * navegador). Un corte sin trama de cierre no cuenta.
     */
    alCerrar?: (codigo: 4401 | 4403 | 4410, huella: string | undefined) => void;
    /** El proveedor terminó (otra identidad, ya no es miembro, una negativa del demonio): se olvida. */
    alTerminar?: () => void;
    alPrincipal?: (huella: string) => void;
    /**
     * Al conectar, si el demonio exige firmar (session/hello, content_ops.signed: "required"): quien
     * da `debe` lo suma a lo suyo (firmaEfectiva). Solo puede añadir firma, nunca quitarla.
     */
    alFirmaRequerida?: (requerida: boolean) => void;
  };
}

/** Lo que dice el estado mientras lo escrito espera la clave para firmarse (en mensajes.ts). */
export { MENSAJE_SIN_CLAVE };

export class ErrorMae extends Error {
  override name = "ErrorMae";
  readonly codigo: number;
  /** El tipo que da MAE en error.data.kind, si lo da: se decide por él, nunca por el texto. */
  readonly tipo: string | undefined;
  readonly datos: Record<string, unknown> | undefined;
  constructor(codigo: number, mensaje: string, datos?: Record<string, unknown>) {
    super(mensaje);
    this.codigo = codigo;
    this.datos = datos;
    this.tipo = tipoDeError(datos);
  }
}

/** Una operación que tiene que ir firmada, sin la clave abierta. */
export class SinClaveAbierta extends Error {
  override name = "SinClaveAbierta";
  constructor(
    mensaje = "abre tu clave: en esta KB, crear, renombrar o borrar una página va firmado",
  ) {
    super(mensaje);
  }
}

/** Por qué terminó la sesión: su texto y, si la interfaz hace algo según el caso, su motivo. */
export class SesionTerminada extends Error {
  readonly motivo: Motivo | undefined;
  constructor(mensaje: string, motivo?: Motivo) {
    super(mensaje);
    this.motivo = motivo;
  }
}

/** Una petición que no pudo salir o volver: sin conexión con el demonio (el SharedWorker lo dice con «no_connection»). */
export class SinConexion extends Error {
  override name = "SinConexion";
}

/**
 * Una petición que ya salió y cuya respuesta no llegó (venció su plazo, o se cayó la conexión): sin
 * conexión, pero el demonio puede haberla hecho. Quien no tiene que distinguirlo la ve como SinConexion.
 */
export class SinRespuesta extends SinConexion {
  override name = "SinRespuesta";
}

const esperaPorOmision = (n: number) => Math.min(500 * 2 ** (n - 1), 10_000);

/**
 * Lo que se dice cuando el demonio cierra con 1011 «response_too_large» (el estado «bloqueado» de la
 * página lo enseña tal cual). Con kb/join por páginas, solo pasa si una página con un solo nodo no
 * cabe: MAE llena cada página hasta su tope menos la colección (en base64) y 4096 bytes, pero pone
 * siempre al menos un nodo; así que un nodo más grande que el tope, o una colección que con un nodo
 * pasa de él (ADR-022 de MAE, enmienda 1; kb_membership.rs, JoinPage).
 */
export const KB_DEMASIADO_GRANDE =
  "Esta KB no se puede abrir: una página de MAE no cabe en su tope de salida (un nodo, o la colección con un nodo, pasa de él)";

/**
 * MAE cerró con 4410 (key_revoked): la clave de esta sesión se sustituyó (en otro navegador, o la
 * quitó un administrador) y ya no vale en ninguna parte. No se reconecta con ella.
 */
export const CLAVE_SUSTITUIDA =
  "La clave de esta sesión se sustituyó (aquí, en otro navegador, o la quitó un administrador) y ya no vale. Abre «Tu clave de MAE» en este navegador para seguir.";

/**
 * Si el motivo de un cierre (el de Conexion.alCerrar: «<código> <motivo del WebSocket>») es
 * «response_too_large»: el tipo que da mae-daemon (0.14.153) en el motivo del cierre 1011.
 */
function esDemasiadoGrande(motivo: string): boolean {
  return motivo.replace(/^\d+ /, "") === "response_too_large";
}

/**
 * Cuánto se conserva un nodo que ya no tiene ninguna pestaña: volver atrás, reabrir la página o
 * recargar la pestaña dentro de ese plazo (cosa de segundos) la encuentra sin traerla; pasado,
 * soltarlo de más solo cuesta un kb/node_fetch al reabrir, y conservarlo cuesta memoria (su Y.Doc y
 * el registro de cambios) y un kb/node_fetch en cada reconexión.
 */
export const GRACIA_LIBERAR_MS = 30_000;

/** Cuántas veces se intenta traer un nodo que está en la colección pero MAE no da. */
const MAX_INTENTOS_ABRIR = 6;

const mismos = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** Un nodo de la KB tal como lo da la lista del demonio (kb/query.list): su identificador, su título,
 * y sus alias y etiquetas (para el buscador del enlace; vacíos si la lista no los trae). */
export interface NodoDeLaKb {
  id: string;
  titulo: string;
  alias: string[];
  etiquetas: string[];
  /** Su tipo (kb/query.list, `kind`), si lo trae: el explorador agrupa por él. */
  tipo?: string;
}

/** Lo que dice la colección: los nodos de la KB y, si es miembro, el rol y la época de `huella`. */
export interface Coleccion {
  /** Los nodos de la KB. Su título no sale de aquí: el de "nodes" es solo una pista de cuando se creó
   * el nodo (MAE); vale el de su documento (kb/query.list). */
  nodos: ReadonlySet<string>;
  miembro: { rol: string; epoca: bigint } | undefined;
}

export function leerColeccion(doc: Y.Doc, huella: string): Coleccion {
  const raiz = doc.getMap("collection");
  const nodos = raiz.get("nodes");
  const roles = raiz.get("member_roles");
  const entrada: unknown = roles instanceof Y.Map ? roles.get(huella) : undefined;
  const campo = (k: string): unknown =>
    entrada instanceof Y.Map
      ? entrada.get(k)
      : typeof entrada === "object" && entrada !== null
        ? (entrada as Record<string, unknown>)[k]
        : undefined;
  const rol = campo("role");
  const epoca = campo("epoch");
  return {
    nodos: new Set(nodos instanceof Y.Map ? nodos.keys() : []),
    miembro:
      typeof rol === "string" && typeof epoca === "string" && /^[0-9]+$/.test(epoca)
        ? { rol, epoca: BigInt(epoca) }
        : undefined,
  };
}

/** La época de un miembro en el estado (v1, base64) de la colección. */
export function epocaDe(estadoColeccion: string, huella: string): bigint {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, deBase64(estadoColeccion));
  const m = leerColeccion(doc, huella).miembro;
  if (!m) throw new Error("esta identidad no es miembro de la KB (no tiene época)");
  return m.epoca;
}

type OyenteEstado = (e: EstadoProveedor, detalle?: string, motivo?: Motivo) => void;

export class ProveedorMae {
  private readonly op: Required<Omit<OpcionesProveedor, "firma">> &
    Pick<OpcionesProveedor, "firma">;
  private conexion: Conexion | undefined;
  /**
   * La conexión actual terminó el saludo (identidad, kb/join, colección, estado de los nodos). Antes
   * de eso no se manda nada.
   */
  private listo = false;
  /** Un error de la sesión del que no se sale reconectando (dejar de ser miembro). */
  private terminado: SesionTerminada | undefined;
  /** Terminó por algo que se arregla fuera de aquí (vincular la clave, el alta en la KB): reanudable. */
  private arreglable = false;
  private cerrado = false;
  private temporizador: ReturnType<typeof setTimeout> | undefined;
  private siguiente = 1;
  private readonly peticiones = new Map<
    number,
    { ok: (r: unknown) => void; mal: (e: Error) => void; plazo: ReturnType<typeof setTimeout> }
  >();
  private coleccion = new Y.Doc();
  /** Por cada unión en curso, lo que llega de la colección desde que se pidió la página. */
  private readonly coleccionDesde = new Set<string[]>();
  private huella: string | undefined;
  private idCliente: number | undefined;
  private lector = false;
  private readonly nodos = new Map<string, NodoCompartido>();
  /** La época de este principal en la KB (la de la colección): la que se firma. */
  private epoca: bigint | undefined;
  /**
   * La encarnación de la KB que dio el último kb/join (0n: nunca restaurada, o un demonio de antes).
   * Entra en el identificador de cliente: tras una restauración, cada autor escribe con uno nuevo.
   */
  private encarnacion = 0n;
  /** Algo no salió porque faltaba la clave para firmarlo (MENSAJE_SIN_CLAVE). */
  private esperandoClave = false;
  /** Nodos con su estado traído en esta conexión: solo esos mandan. */
  private readonly alDia = new Set<string>();
  private readonly reintentos = new Map<string, { n: number; t: ReturnType<typeof setTimeout> }>();
  /**
   * Nodos cuyo último kb/node_update falló por algo pasajero: cuántas veces seguidas, el reintento
   * que espera (t) y, agotados, desde cuándo vale probar otra vez al escribir (hasta).
   */
  private readonly guardados = new Map<
    string,
    { n: number; t: ReturnType<typeof setTimeout> | undefined; hasta: number }
  >();
  private readonly abriendo = new Map<string, Promise<NodoCompartido>>();
  /** Cambios de MAE que llegan para un nodo mientras se trae su estado: se aplican después. */
  private readonly retenidos = new Map<string, string[]>();
  private readonly enVuelo = new Set<string>();
  /** Cuántas veces se está trayendo otra vez cada nodo (traerOtraVez). */
  private readonly trayendo = new Map<string, number>();
  /** Nodos que ya nadie tiene, con el plazo para soltarlos (soltarNodo). */
  private readonly liberaciones = new Map<string, ReturnType<typeof setTimeout>>();
  /** Nodos con un kb/node_update en vuelo (un 1009 los para: ver perdida). */
  private readonly actualizando = new Set<string>();
  /** Los límites de la conexión de ahora (C); sin ellos, los de siempre. */
  private limites: LimitesSesion | undefined;
  /** El clientID de la presencia (y-protocols): uno por proveedor; otro si MAE dice que no es suyo. */
  private idPresencia = idPresenciaAlAzar();
  private relojPresencia = 0;
  /** Lo que session/doc_closed pide traer otra vez ("*": todos), y si ya se está haciendo. */
  private readonly porReunir = new Set<string>();
  private reuniendo = false;
  private estadoActual: EstadoProveedor = "conectando";
  private ultimoDetalle: string | undefined;
  private ultimoMotivo: Motivo | undefined;
  private readonly oyentesEstado = new Set<OyenteEstado>();
  private intentos = 0;
  private esperando: { ok: () => void; mal: (e: Error) => void }[] = [];
  private readonly oyentesPresencia = new Set<(nodo: string, p: PresenciaMae) => void>();
  private readonly oyentesNodoListo = new Set<(nodo: string) => void>();
  private readonly oyentesNodos = new Set<(nodos: readonly NodoDeLaKb[]) => void>();
  private readonly oyentesFalloLista = new Set<(motivo: string | undefined) => void>();
  private ultimaLista: readonly NodoDeLaKb[] | undefined;
  /**
   * El título de cada nodo de la última lista, el de su propio documento (kb/query.list): el que vale
   * (MAE). El de la colección es solo una pista de cuando se creó el nodo y se queda viejo
   * al renombrarlo; el almacén de lectura usa este, y la vista previa tiene que componer con el mismo.
   * Son los anteriores de la siguiente lista (la regla del almacén, no sus datos: ver
   * refrescarTitulos). Hasta tenerlos no se dice la lista de nodos.
   */
  private titulos: Map<string, string> | undefined;
  /** Los nodos de la colección la última vez que se miró: si cambian, cambia la lista. */
  private nodosDeLaColeccion: ReadonlySet<string> | undefined;
  private relojTitulos: ReturnType<typeof setTimeout> | undefined;
  private pidiendoTitulos = false;
  private otraVezTitulos = false;
  /** Por qué no llegan los títulos (se dice en el estado), y cuántas veces seguidas. */
  private errorTitulos: string | undefined;
  private fallosTitulos = 0;

  constructor(op: OpcionesProveedor) {
    this.op = {
      espera: esperaPorOmision,
      plazoMs: 15_000,
      maxBytesUpdate: 1024 * 1024,
      topeCuerpoNodo: TOPE_CUERPO_NODO,
      refrescoTitulosMs: 30_000,
      graciaLiberarMs: GRACIA_LIBERAR_MS,
      ...op,
    };
    void this.conectar();
  }

  get estado(): EstadoProveedor {
    return this.estadoActual;
  }

  /**
   * Si algún nodo tiene cambios sin mandar, también uno parado: se perderían si se cierra el
   * SharedWorker (al irse a entrar la última pestaña, sesion.ts).
   */
  get hayPendiente(): boolean {
    for (const n of this.nodos.values()) if (n.hayPendiente) return true;
    return false;
  }

  alCambiarEstado(oyente: OyenteEstado): () => void {
    this.oyentesEstado.add(oyente);
    this.llamar(oyente);
    return () => this.oyentesEstado.delete(oyente);
  }

  /**
   * Abre un nodo: espera a que la conexión esté lista y trae su estado (si la conexión cae a medias,
   * o el nodo existe pero no se pudo traer, lo intenta otra vez). Abrirlo dos veces, aunque sea a la
   * vez, da el mismo nodo. Rechaza si el nodo no está en la KB, o si el proveedor termina o se cierra.
   */
  abrirNodo(id: string): Promise<NodoCompartido> {
    this.olvidarLiberacion(id);
    const abierto = this.nodos.get(id);
    if (abierto) return Promise.resolve(abierto);
    const ya = this.abriendo.get(id);
    if (ya) return ya;
    const p = this.traerNodo(id).finally(() => this.abriendo.delete(id));
    this.abriendo.set(id, p);
    return p;
  }

  /**
   * Ya nadie tiene el nodo (lo dice el despacho): pasado el plazo se suelta, salvo que se abra antes.
   * Con algo sin mandar, en vuelo o trayéndose, se queda y se vuelve a mirar pasado otro plazo.
   */
  soltarNodo(id: string): void {
    this.olvidarLiberacion(id);
    if (this.detenido() || !this.nodos.has(id)) return;
    this.liberaciones.set(
      id,
      setTimeout(() => {
        this.liberar(id);
      }, this.op.graciaLiberarMs),
    );
  }

  private olvidarLiberacion(id: string): void {
    clearTimeout(this.liberaciones.get(id));
    this.liberaciones.delete(id);
  }

  private liberar(id: string): void {
    const nodo = this.nodos.get(id);
    if (!nodo) return;
    if (
      nodo.hayPendiente ||
      this.enVuelo.has(id) ||
      this.trayendo.has(id) ||
      this.reintentos.has(id)
    ) {
      this.soltarNodo(id);
      return;
    }
    this.liberaciones.delete(id);
    this.nodos.delete(id);
    this.alDia.delete(id);
    this.porReunir.delete(id);
    this.olvidarGuardado(id);
    nodo.doc.destroy();
  }

  /**
   * Dice a los demás dónde está el cursor de esta sesión en un nodo (sync/awareness), en la forma
   * de y-protocols (B5): un update de awareness con un cliente, el de este proveedor. Sin conexión
   * lista, o con el nodo sin traer, no sale nada (la presencia no se guarda): sale cuando el nodo esté
   * listo otra vez (alNodoListo). Es una petición: si MAE dice que ese clientID es de otro principal
   * (awareness_not_owned), se toma otro y sale con el siguiente aviso.
   */
  enviarPresencia(
    nodoId: string,
    nombre: string,
    cursor: FilaColumna,
    seleccion: [FilaColumna, FilaColumna] | undefined,
  ): void {
    const c = this.conexion;
    if (!c || !this.listo || this.terminado || !this.alDia.has(nodoId)) return;
    const id = this.idPresencia;
    const update = codificarAwareness([
      {
        cliente: id,
        reloj: ++this.relojPresencia,
        estado: estadoAwareness(nombre, cursor, seleccion),
      },
    ]);
    this.pedir(
      "sync/awareness",
      { kb_id: this.op.kb, node_id: nodoId, update: aBase64(update) },
      false,
    ).catch((e: unknown) => {
      if (e instanceof ErrorMae && e.tipo === "awareness_not_owned" && this.idPresencia === id) {
        this.idPresencia = idPresenciaAlAzar();
      }
    });
  }

  /**
   * Cuando un nodo ya puede anunciar presencia en esta conexión: traído y con la conexión lista (al
   * terminar el saludo, por cada nodo; o al traer uno que falló, si ya estaba lista).
   */
  alNodoListo(oyente: (nodo: string) => void): () => void {
    this.oyentesNodoListo.add(oyente);
    return () => this.oyentesNodoListo.delete(oyente);
  }

  private nodoListo(id: string): void {
    for (const o of this.oyentesNodoListo) {
      try {
        o(id);
      } catch (e) {
        console.error("un oyente de nodo listo falló:", e);
      }
    }
  }

  /**
   * Los nodos de la KB (los de la lista del demonio, kb/query.list), cada vez que cambian; y, si ya se
   * conocen, enseguida. Para el índice de la página y el mapa de enlaces de la vista previa.
   */
  alCambiarNodos(oyente: (nodos: readonly NodoDeLaKb[]) => void): () => void {
    this.oyentesNodos.add(oyente);
    if (this.ultimaLista) {
      try {
        oyente(this.ultimaLista);
      } catch (e) {
        console.error("un oyente de los nodos falló:", e);
      }
    }
    return () => this.oyentesNodos.delete(oyente);
  }

  /**
   * Por qué no llega la lista de nodos (kb/query.list): el motivo cuando falla, y undefined cuando
   * vuelve a llegar; y, si ahora falla, enseguida. Para que la página lo diga donde iría el índice, y
   * no solo en el estado de la cabecera.
   */
  alFallarLista(oyente: (motivo: string | undefined) => void): () => void {
    this.oyentesFalloLista.add(oyente);
    if (this.errorTitulos !== undefined) this.avisarFalloLista(oyente);
    return () => this.oyentesFalloLista.delete(oyente);
  }

  private avisarFalloLista(oyente: (motivo: string | undefined) => void): void {
    try {
      oyente(this.errorTitulos);
    } catch (e) {
      console.error("un oyente del fallo de la lista falló:", e);
    }
  }

  /** Cuando llega el cursor de otro en un nodo de la KB. */
  alPresencia(oyente: (nodo: string, p: PresenciaMae) => void): () => void {
    this.oyentesPresencia.add(oyente);
    return () => this.oyentesPresencia.delete(oyente);
  }

  /** Cierra la conexión y deja de reconectar. */
  cerrar(): void {
    if (this.cerrado) return;
    this.cerrado = true;
    this.ponerEstado("cerrado");
    this.soltar(new Error("el proveedor se cerró"));
  }

  private async traerNodo(id: string): Promise<NodoCompartido> {
    for (let intento = 1; ; intento++) {
      await this.esperarListo();
      this.retenidos.set(id, []);
      const estaba = this.estaEnLaColeccion(id);
      try {
        const r = (await this.pedir("kb/node_fetch", { kb_id: this.op.kb, node_id: id })) as
          { state?: unknown } | null | undefined;
        if (typeof r?.state !== "string") throw new Error("kb/node_fetch sin estado");
        // Lo quitaron mientras se traía (el aviso llegó antes que el estado): MAE seguiría aceptando
        // lo que se escriba en él, en un documento que ya no es de la KB.
        if (estaba && !this.estaEnLaColeccion(id)) {
          throw new NodoBloqueado("retirado", `el nodo ${id} se quitó de la KB mientras se abría`);
        }
        if (this.idCliente === undefined) throw new SinConexion("sin identificador de cliente");
        const nodo = new NodoCompartido(r.state, this.idCliente, this.op.topeCuerpoNodo);
        nodo.maxUnidadesPorCambio = this.unidadesPorCambio();
        for (const u of this.retenidos.get(id) ?? []) nodo.aplicarRemoto(u);
        nodo.ponerSoloLectura(this.lector);
        this.nodos.set(id, nodo);
        this.alDia.add(id);
        nodo.alCambiar(() => {
          this.mandar(id);
        });
        nodo.alCambiarCampos(() => {
          this.mandar(id);
        });
        nodo.alBloquearse((e) => {
          this.nodoBloqueado(id, nodo, e);
        });
        return nodo;
      } catch (e) {
        if (e instanceof SinConexion) continue;
        if (!(e instanceof ErrorMae)) throw e;
        const d = clasificar(e, "open");
        // La KB, retirada o solo publicada: termina la sesión, como en los demás caminos.
        if (this.terminarSi(d)) throw this.terminado ?? e;
        if (d.action === "stop-node") {
          throw new Error(`MAE no deja abrir más documentos en esta sesión: ${e.message}`, {
            cause: e,
          });
        }
        // MAE da el mismo error si el nodo no existe y si no pudo cargar la colección: lo decide la
        // colección. Si el nodo está en ella, es pasajero: se reintenta, unas cuantas veces.
        if (!this.estaEnLaColeccion(id)) {
          throw new NodoBloqueado("retirado", `el nodo ${id} no está en la KB`);
        }
        if (intento >= MAX_INTENTOS_ABRIR) {
          throw new Error(`el nodo ${id} no se pudo traer: ${e.message}`, { cause: e });
        }
        await new Promise((r) => setTimeout(r, this.op.espera(intento)));
      } finally {
        this.retenidos.delete(id);
      }
    }
  }

  private estaEnLaColeccion(id: string): boolean {
    return this.huella !== undefined && leerColeccion(this.coleccion, this.huella).nodos.has(id);
  }

  /** Lo más que se une en un kb/node_update: el de las opciones, y que quepa en una trama (C). */
  private bytesPorUpdate(): number {
    const t = this.limites?.maxBytesTrama;
    return t === undefined
      ? this.op.maxBytesUpdate
      : Math.min(this.op.maxBytesUpdate, bytesDeUpdateParaTrama(t));
  }

  /** Lo más que inserta un cambio de Yjs de un nodo (C: que quepa en una trama; si no, sin partir). */
  private unidadesPorCambio(): number | undefined {
    const t = this.limites?.maxBytesTrama;
    return t === undefined ? undefined : unidadesParaTrama(t);
  }

  private detenido(): boolean {
    return this.cerrado || this.terminado !== undefined;
  }

  private esperarListo(): Promise<void> {
    if (this.terminado) return Promise.reject(this.terminado);
    if (this.cerrado) return Promise.reject(new Error("el proveedor se cerró"));
    if (this.listo) return Promise.resolve();
    return new Promise((ok, mal) => this.esperando.push({ ok, mal }));
  }

  /** A cada oyente, aparte: uno que falla no corta lo que estaba haciendo quien cambió el estado. */
  private llamar(oyente: OyenteEstado): void {
    try {
      oyente(this.estadoActual, this.ultimoDetalle, this.ultimoMotivo);
    } catch (e) {
      console.error("un oyente del estado del proveedor falló:", e);
    }
  }

  private ponerEstado(e: EstadoProveedor, detalle?: string, motivo?: Motivo): void {
    if (this.estadoActual === "bloqueado" || this.estadoActual === "cerrado") return;
    const igual = this.ultimoDetalle === detalle && this.ultimoMotivo === motivo;
    if (e === this.estadoActual && igual) return;
    this.estadoActual = e;
    this.ultimoDetalle = detalle;
    this.ultimoMotivo = motivo;
    for (const o of this.oyentesEstado) this.llamar(o);
  }

  /** El principal de session/hello (la huella de la cuenta vinculada), si ya se conectó. */
  get principal(): string | undefined {
    return this.huella;
  }

  /**
   * Manda lo que esperaba (la clave se acaba de abrir): cada nodo con algo pendiente, como si se
   * acabara de escribir.
   */
  mandarPendientes(): void {
    this.esperandoClave = false;
    this.olvidarGuardados();
    for (const [id, n] of this.nodos) if (n.hayPendiente) this.mandar(id);
    this.estadoTrasCambio();
  }

  private estadoTrasCambio(): void {
    if (!this.listo || this.terminado) return;
    const falta = [...this.nodos.values()].filter((n) => n.hayPendiente && !n.bloqueado);
    if (falta.length === 0) this.esperandoClave = false;
    if (falta.length > 0 && this.esperandoClave && !falta.every((n) => n.soloLectura)) {
      this.ponerEstado("sincronizando", MENSAJE_SIN_CLAVE, "sin-clave");
      return;
    }
    const fallidos = [...this.nodos]
      .filter(([, n]) => n.hayPendiente && !n.bloqueado && !n.soloLectura)
      .flatMap(([id]) => this.guardados.get(id) ?? []);
    if (fallidos.length > 0) {
      const agotado = fallidos.some((g) => g.n > MAX_REINTENTOS_GUARDADO);
      if (agotado) this.ponerEstado("sincronizando", MENSAJE_SIN_REINTENTAR, "sin-guardar");
      else this.ponerEstado("sincronizando", MENSAJE_REINTENTANDO, "reintentando");
      return;
    }
    if (falta.length === 0) {
      this.ponerEstado(
        "en-linea",
        this.errorTitulos === undefined
          ? undefined
          : `los títulos de los nodos no llegan (${this.errorTitulos}): el índice y la vista previa esperan`,
      );
    }
    // Un lector guarda lo que tenía sin mandar (sale al volver a editor): no está al día, y se dice.
    else if (falta.every((n) => n.soloLectura)) {
      this.ponerEstado(
        "sincronizando",
        "solo lectura: hay cambios sin mandar, que saldrán al volver a poder escribir",
      );
    } else this.ponerEstado("sincronizando");
  }

  /** Corta la conexión, rechaza lo pendiente y lo que espera, y para la reconexión. */
  private soltar(motivo: Error): void {
    clearTimeout(this.temporizador);
    this.temporizador = undefined;
    clearTimeout(this.relojTitulos);
    this.relojTitulos = undefined;
    this.otraVezTitulos = false;
    for (const r of this.reintentos.values()) clearTimeout(r.t);
    this.reintentos.clear();
    for (const t of this.liberaciones.values()) clearTimeout(t);
    this.liberaciones.clear();
    this.olvidarGuardados();
    const c = this.conexion;
    this.conexion = undefined;
    this.listo = false;
    this.alDia.clear();
    this.enVuelo.clear();
    this.actualizando.clear();
    this.porReunir.clear();
    for (const p of this.peticiones.values()) {
      clearTimeout(p.plazo);
      p.mal(new SinConexion(motivo.message));
    }
    this.peticiones.clear();
    for (const w of this.esperando.splice(0)) w.mal(motivo);
    c?.cerrar();
  }

  /**
   * Si la sesión terminó porque el demonio aún no la admitía, y eso se arregla fuera de aquí: la cuenta
   * sin clave vinculada (identity_not_bound, al pedir el ticket) o la identidad aún sin ser miembro de
   * la KB (kb/join «pending», al unirse). Tras vincular, o al llegar el alta, otro proveedor puede
   * conectar (Despachador.reconectar); este no vuelve.
   */
  get reanudable(): boolean {
    return this.terminado !== undefined && this.arreglable && !this.cerrado;
  }

  /** Termina si la decisión lo dice (clasificar-error.ts): da si era eso. */
  private terminarSi(d: Decision): boolean {
    if (d.action !== "terminate" && d.action !== "resumable") return false;
    this.terminar(d.text, d.action === "resumable", d.motivo);
    return true;
  }

  /** Un error de la sesión: se deja de escribir en todos los nodos y se avisa. */
  private terminar(texto: string, arreglable = false, motivo?: Motivo): void {
    if (this.terminado) return;
    this.arreglable = arreglable;
    this.op.firma?.alTerminar?.();
    this.terminado = new SesionTerminada(texto, motivo);
    this.ponerEstado("bloqueado", texto, motivo);
    for (const n of this.nodos.values()) n.detener("detenido", texto, motivo);
    this.soltar(this.terminado);
  }

  /**
   * Un nodo se paró. Por la identidad, es de toda la sesión. Si es solo de él, deja el
   * proveedor (las pestañas siguen teniendo su texto) y abrirlo otra vez lo trae de nuevo.
   */
  private nodoBloqueado(id: string, nodo: NodoCompartido, e: NodoBloqueado): void {
    this.olvidarGuardado(id);
    if (e.motivo === "identidad") {
      this.terminar(e.message);
      return;
    }
    if (e.motivo !== "detenido" && this.nodos.get(id) === nodo) {
      this.nodos.delete(id);
      this.alDia.delete(id);
      this.olvidarReintento(id);
      this.olvidarLiberacion(id);
    }
    this.estadoTrasCambio();
  }

  /**
   * Lo que dice la colección, cada vez que cambia: los nodos que ya no están se paran; un cambio de
   * rol o de época llega a cada nodo; dejar de ser miembro termina la sesión.
   */
  private revisarColeccion(): void {
    if (this.huella === undefined || this.terminado) return;
    const { nodos, miembro } = leerColeccion(this.coleccion, this.huella);
    // La lista del demonio es el conjunto de la colección (MAE): si cambian los nodos,
    // cambia ella, y se pide otra vez (el índice sale con ella, nunca de esta copia de la colección).
    // Si hay una petición en vuelo, otra al acabar (una sola, lleguen los cambios que lleguen); si la
    // última falló, ninguna: el siguiente intento ya está programado con su espera, y traerá la lista
    // de entonces.
    const antes = this.nodosDeLaColeccion;
    this.nodosDeLaColeccion = nodos;
    const cambiaron =
      antes === undefined || antes.size !== nodos.size || [...nodos].some((id) => !antes.has(id));
    if (cambiaron && (this.pidiendoTitulos || this.fallosTitulos === 0)) {
      void this.refrescarTitulos();
    }
    if (!miembro) {
      this.terminar("esta identidad ya no es miembro de la KB");
      return;
    }
    this.idCliente = idClienteKb(this.huella, miembro.epoca, this.encarnacion);
    const sinEpoca = this.epoca === undefined;
    this.epoca = miembro.epoca;
    // Lo que no salió por no saber aún la época (la firma la lleva), sale ahora.
    if (sinEpoca && this.op.firma !== undefined)
      queueMicrotask(() => {
        if (!this.terminado) for (const [id, n] of this.nodos) if (n.hayPendiente) this.mandar(id);
      });
    this.lector = !WRITING_ROLES.has(miembro.rol);
    for (const [id, nodo] of this.nodos) {
      if (nodo.bloqueado) continue;
      if (!nodos.has(id)) {
        nodo.detener("retirado", `el nodo ${id} ya no está en la KB`);
        continue;
      }
      nodo.ponerSoloLectura(this.lector);
      nodo.cambiarIdCliente(this.idCliente);
    }
    this.estadoTrasCambio();
    // Lo que haya que reautorizar con la época nueva (mandar lo empieza, si se puede ya).
    for (const [id, nodo] of this.nodos) if (nodo.porReautorizar) this.mandar(id);
  }

  /**
   * Pide la lista de nodos (kb/query.list) y la dice a los oyentes: es el índice. Una petición a la
   * vez; lo que se pida mientras, una vez al acabar (si no falló: entonces, con la espera). Programa
   * la siguiente. Un nodo que el demonio no puede leer ahora se queda con el título que tenía (el que
   * llegue con él no vale: MAE), o su identificador si no tenía.
   *
   * La regla es la del almacén de lectura (titulosDeLista), pero los títulos anteriores no son los
   * mismos: los del almacén salen de su índice guardado; los de aquí, de la última lista de este
   * proveedor, que se pierde al reiniciarse el SharedWorker. Un nodo que no se puede leer cuando el
   * editor arranca de cero sale aquí con su identificador (en el índice y en los enlaces de la vista
   * previa), y en el lector con su último título bueno: lo único en que la vista previa puede
   * enlazar distinto que el lector.
   */
  private async refrescarTitulos(): Promise<void> {
    if (this.pidiendoTitulos) {
      this.otraVezTitulos = true;
      return;
    }
    const c = this.conexion;
    if (!c || !this.listo || this.cerrado || this.terminado) return;
    this.pidiendoTitulos = true;
    clearTimeout(this.relojTitulos);
    try {
      // Una página que tarda no corta la conexión: los títulos no valen eso (editar sigue).
      const lista = await listarKb((m, p) => this.pedir(m, p, false), this.op.kb);
      if (this.conexion !== c) return;
      // La lista es el conjunto (MAE): sus nodos, en su orden y con la regla de títulos
      // del almacén de lectura (que la vista previa enlace lo mismo que el lector, salvo lo dicho
      // arriba de los anteriores). No se cruza con esta
      // copia de la colección: serían dos fotos distintas, y el índice se desviaría del almacén. Lo
      // que se fue o llegó después de esta foto, lo trae la siguiente (ya pedida).
      const nuevos = titulosDeLista(lista, this.titulos);
      this.titulos = nuevos;
      // Los alias y las etiquetas, con la regla de los títulos: uno que no se puede leer ahora se
      // queda con los que tenía (los que lleguen con él no valen), y si no tenía, ninguno.
      const anteriores = new Map((this.ultimaLista ?? []).map((n) => [n.id, n]));
      const porId = new Map(lista.map((n) => [n.id, n]));
      const conjuntos = (id: string) => {
        const n = porId.get(id);
        if (!n || n.unavailable) {
          const a = anteriores.get(id);
          return {
            alias: a?.alias ?? [],
            etiquetas: a?.etiquetas ?? [],
            ...(a?.tipo !== undefined ? { tipo: a.tipo } : {}),
          };
        }
        return {
          alias: n.aliases ?? [],
          etiquetas: n.tags ?? [],
          ...(n.kind !== undefined ? { tipo: n.kind } : {}),
        };
      };
      if (this.errorTitulos !== undefined) {
        this.errorTitulos = undefined;
        this.estadoTrasCambio();
        for (const o of this.oyentesFalloLista) this.avisarFalloLista(o);
      }
      this.fallosTitulos = 0;
      this.avisarNodos([...nuevos].map(([id, titulo]) => ({ id, titulo, ...conjuntos(id) })));
    } catch (e) {
      // Se intenta otra vez, cada vez más tarde; la lista que había (si la había) sigue, y el estado
      // dice por qué no llega (sin conexión ya lo dice el estado de la conexión).
      if (!(e instanceof SinConexion) && this.conexion === c) {
        this.fallosTitulos++;
        const antes = this.errorTitulos;
        this.errorTitulos = e instanceof Error ? e.message : String(e);
        this.estadoTrasCambio();
        if (this.errorTitulos !== antes)
          for (const o of this.oyentesFalloLista) this.avisarFalloLista(o);
      }
    } finally {
      this.pidiendoTitulos = false;
      const otraVez = this.otraVezTitulos;
      this.otraVezTitulos = false;
      // La misma conexión: soltarla quita la conexión y el saludo a la vez.
      if (this.conexion === c) {
        // Lo pedido mientras, enseguida; pero si esta falló, con la espera, como cualquier reintento.
        if (otraVez && this.fallosTitulos === 0) void this.refrescarTitulos();
        else {
          const espera = Math.min(
            300_000,
            this.op.refrescoTitulosMs * 2 ** Math.min(this.fallosTitulos, 10),
          );
          this.relojTitulos = setTimeout(() => {
            void this.refrescarTitulos();
          }, espera);
        }
      }
    }
  }

  /** A cada oyente de los nodos, solo si la lista cambió. */
  private avisarNodos(lista: readonly NodoDeLaKb[]): void {
    const antes = this.ultimaLista;
    if (
      antes?.length === lista.length &&
      antes.every((n, i) => {
        const o = lista[i];
        return (
          o !== undefined &&
          n.id === o.id &&
          n.titulo === o.titulo &&
          mismos(n.alias, o.alias) &&
          mismos(n.etiquetas, o.etiquetas) &&
          n.tipo === o.tipo
        );
      })
    ) {
      return;
    }
    this.ultimaLista = lista;
    for (const o of this.oyentesNodos) {
      try {
        o(lista);
      } catch (e) {
        console.error("un oyente de los nodos falló:", e);
      }
    }
  }

  private aplicarColeccion(estadoBase64: string): void {
    try {
      Y.applyUpdate(this.coleccion, deBase64(estadoBase64));
    } catch (e) {
      this.terminar(
        `la colección de la KB no se pudo leer: ${e instanceof Error ? e.message : String(e)}`,
      );
      return;
    }
    this.revisarColeccion();
  }

  private async conectar(): Promise<void> {
    this.temporizador = undefined;
    if (this.detenido()) return;
    let c: Conexion;
    try {
      c = await conPlazo(this.op.conectar(), this.op.plazoMs);
    } catch (e) {
      // La clave se revocó al abrir: el demonio cierra con 4410 en lugar de saludar. Como un 4410 de
      // después (perdida), no como un corte: si no, se reconectaba solo y nadie decía que la clave ya
      // no valía (#73, en Firefox).
      if (e instanceof CerradaAntesDelSaludo && e.codigo === 4410) {
        this.terminar(CLAVE_SUSTITUIDA, true, "clave-sustituida");
        return;
      }
      // El demonio no admite esta sesión (sin vincular, fuera del grupo…): reconectar no lo arregla.
      if (this.terminarSi(clasificar(e, "connect"))) return;
      // El servidor está y pide esperar (su tope de tickets por persona, 429): otro intento, sin cambiar el
      // estado. Antes de la primera sesión sigue «conectando»: con «sin conexión», quien espera a la sesión
      // (SessionGate, las plantas) la daría por perdida y leería sin ella (#28). Tras un corte, ya lo es.
      if (e instanceof TicketThrottled) {
        this.programarReintento();
        return;
      }
      this.perdida(undefined, e instanceof Error ? e.message : String(e));
      return;
    }
    // cerrar() o terminar() pueden haber llegado mientras se abría.
    if (this.detenido()) {
      c.cerrar();
      return;
    }
    this.conexion = c;
    this.listo = false;
    // Los límites de esta conexión (C), también para los nodos que ya están abiertos.
    this.limites = c.limites;
    for (const n of this.nodos.values()) n.maxUnidadesPorCambio = this.unidadesPorCambio();
    c.alRecibir((m) => {
      this.recibir(m);
    });
    c.alCerrar((motivo, codigo) => {
      this.perdida(c, motivo, codigo);
    });
    try {
      // Quién es la sesión: el principal de session/hello.
      const huella = c.principal;
      if (typeof huella !== "string" || huella === "") {
        throw new Error("la conexión no dice el principal de la sesión (session/hello)");
      }
      this.op.firma?.alPrincipal?.(huella);
      this.op.firma?.alFirmaRequerida?.(c.firmaRequerida === true);
      if (this.huella !== undefined && huella !== this.huella) {
        throw new Error("la sesión volvió con otra identidad");
      }
      this.huella = huella;
      // Página a página; cada una comprueba el principal antes de aplicar su colección (una solicitud
      // pendiente, otro principal o ninguno: UnionImposible, y se termina abajo). A medias (otra
      // conexión, o el proveedor terminado al aplicar la colección), no se sigue.
      if (!(await this.unirse(c, huella))) return;
      // La presencia, sin perder sync_update (subscribe sustituye la lista): la de y-protocols
      // (awareness_yjs, la de los navegadores por C; MAE la da también a quien solo mira) y la de los
      // editores nativos (awareness_update).
      await this.pedir("notifications/subscribe", {
        types: ["sync_update", "awareness_update", "awareness_yjs"],
      });
      // Lo que otros escribieron mientras no había conexión, antes de mandar nada.
      for (const id of this.nodos.keys()) await this.traerOtraVez(id);
      if (this.conexion !== c) return;
      this.listo = true;
      // Los títulos de los nodos (la lista de nodos sale cuando están).
      void this.refrescarTitulos();
      this.intentos = 0;
      for (const w of this.esperando.splice(0)) w.ok();
      this.estadoTrasCambio();
      for (const id of this.nodos.keys()) this.mandar(id);
      for (const id of this.alDia) this.nodoListo(id);
      // Lo que session/doc_closed cerró a medio saludo.
      if (this.porReunir.size > 0) void this.reunir();
    } catch (e) {
      // Sin conexión: perdida() ya programó el siguiente intento.
      if (e instanceof SinConexion) return;
      // Un error de MAE en el saludo: termina la sesión (sin acceso, retirada…) o puede ser pasajero
      // (MAE da el mismo texto si no encuentra la KB y si no pudo leer la colección) y se
      // reconecta. Una encarnación que cambió a mitad de la unión, también: la unión nueva trae la de
      // ahora.
      if (e instanceof ErrorMae || e instanceof EncarnacionCambiada) {
        if (this.terminarSi(clasificar(e, "join", { unsent: this.hayPendiente }))) return;
        this.perdida(c, e.message);
        c.cerrar();
        return;
      }
      // Aún sin ser miembro (la solicitud pendiente): se arregla con el alta en la KB, reanudable.
      this.terminar(
        e instanceof Error ? e.message : String(e),
        e instanceof NoEsMiembro,
        e instanceof UnionImposible ? e.motivo : undefined,
      );
    }
  }

  /**
   * Trae otra vez el estado de un nodo abierto. Si MAE no lo da: si ya no está en la colección, se
   * para (solo él); si está, es pasajero y se reintenta solo él, sin parar a los demás.
   */
  private async traerOtraVez(id: string): Promise<void> {
    const nodo = this.nodos.get(id);
    if (!nodo || nodo.bloqueado) return;
    // Lo no enviado solo se reautoriza sobre un estado pedido después de ver la época nueva (ver
    // NodoCompartido.reautorizar); si no, el nodo lo aplica como cualquier cambio, y quien llamó
    // (mandar) lo trae otra vez.
    const epoca = nodo.epocaPorReautorizar;
    const held = nodo.held;
    this.trayendo.set(id, (this.trayendo.get(id) ?? 0) + 1);
    try {
      const r = (await this.pedir("kb/node_fetch", { kb_id: this.op.kb, node_id: id })) as
        { state?: unknown } | null | undefined;
      // Una respuesta sin estado, como un error de MAE: se reintenta con espera.
      if (typeof r?.state !== "string") throw new ErrorMae(0, "kb/node_fetch sin estado");
      // Antes de aplicarlo: si MAE volvió a una copia anterior, el nodo se para aquí (y deja el
      // proveedor: nodoBloqueado).
      if (!nodo.checkConfirmed(r.state, held)) return;
      nodo.reautorizar(r.state, epoca);
      this.alDia.add(id);
      if (this.listo) this.nodoListo(id);
      // El reintento se olvida después de reautorizar: mientras, lo que avise el nodo (mandar) ve que
      // se está reintentando y no lo trae otra vez.
      this.olvidarReintento(id);
    } catch (e) {
      if (!(e instanceof ErrorMae)) throw e;
      // Retirada o solo publicada: reintentar daría lo mismo. A medio saludo, lo termina conectar.
      const d = clasificar(e, "refetch");
      if (d.action === "terminate") {
        if (!this.listo) throw e;
        this.terminarSi(d);
        return;
      }
      // Si es que ya no está, lo dirá la colección (revisarColeccion lo para). Mientras, pasajero:
      // se reintenta él solo. Si al cumplirse el plazo la conexión aún no está lista, espera a que lo
      // esté (no se pierde el reintento).
      const n = (this.reintentos.get(id)?.n ?? 0) + 1;
      // Una sola cadena por nodo: otro motivo para traerlo pudo fallar con un reintento esperando.
      this.olvidarReintento(id);
      const t = setTimeout(() => {
        void this.esperarListo()
          .then(() => this.traerOtraVez(id))
          .then(() => {
            this.mandar(id);
          })
          .catch(() => undefined);
      }, this.op.espera(n));
      this.reintentos.set(id, { n, t });
    } finally {
      const quedan = (this.trayendo.get(id) ?? 1) - 1;
      if (quedan > 0) this.trayendo.set(id, quedan);
      else this.trayendo.delete(id);
    }
  }

  private olvidarReintento(id: string): void {
    clearTimeout(this.reintentos.get(id)?.t);
    this.reintentos.delete(id);
  }

  /**
   * Se une a la KB por `c` con kb/join por páginas (union-paginada.ts) y aplica la colección de cada
   * página. true solo con la última página por esta misma conexión. Lanza UnionImposible si la sesión
   * no puede seguir (no es miembro, otro principal), y lo de pedir (SinConexion, ErrorMae) tal cual.
   */
  private unirse(c: Conexion, huella = this.huella): Promise<boolean> {
    if (huella === undefined) {
      return Promise.reject(new SinConexion("sin el principal de la sesión"));
    }
    const desde: string[] = [];
    this.coleccionDesde.add(desde);
    let held: HeldState = { state: new Uint8Array(), unsent: [] };
    return unirsePorPaginas({
      kb: this.op.kb,
      huella,
      pedir: (parametros) => {
        held = { state: Y.encodeStateAsUpdate(this.coleccion), unsent: [] };
        desde.length = 0;
        return this.pedir("kb/join", parametros);
      },
      aplicar: (estado, encarnacion) => {
        // Antes de aplicar: aplicarColeccion vuelve a mirar al miembro (revisarColeccion) y pone el
        // identificador de cliente con ella, también si la colección restaurada es igual.
        this.encarnacion = encarnacion;
        this.replaceRestoredCollection(estado, held, desde);
        this.aplicarColeccion(estado);
      },
      sigue: () => this.conexion === c && !this.detenido(),
    }).finally(() => this.coleccionDesde.delete(desde));
  }

  /**
   * Si MAE volvió a una copia anterior de la colección, vale la suya: la de aquí, que nunca tiene nada
   * sin mandar, se tira. `desde`: lo que llegó después de pedirla (puede no estar en `estado`). Uno que no se puede
   * leer lo dice aplicarColeccion.
   */
  private replaceRestoredCollection(
    estado: string,
    held: HeldState,
    desde: readonly string[],
  ): void {
    const nueva = new Y.Doc();
    try {
      if (holdsConfirmed(deBase64(estado), held)) return;
      for (const u of [estado, ...desde]) Y.applyUpdate(nueva, deBase64(u));
    } catch {
      return;
    }
    this.coleccion.destroy();
    this.coleccion = nueva;
  }

  private perdida(c: Conexion | undefined, motivo: string, codigo?: number): void {
    if (c !== undefined && this.conexion !== c) return;
    // Con la huella de la clave de esta sesión: un 4410 dice que ESA se revocó, no la que esté abierta
    // ahora (tras sustituirla, la nueva ya puede estarlo cuando llega el cierre de la vieja).
    if (codigo === 4401 || codigo === 4403 || codigo === 4410)
      this.op.firma?.alCerrar?.(codigo, this.huella);
    // La clave se sustituyó (MAE la revocó: key_revoked): no vale en ninguna parte, y este proveedor
    // no vuelve a conectar. Se arregla fuera de aquí (otra clave vinculada a la cuenta): reanudable,
    // como sin vincular. Otro proveedor (Despachador.reconectar, desde la página de la clave) es otra
    // sesión que MAE autentica de nuevo, y nunca con algo sin mandar. Sin esto, la página de la clave
    // se quedaba en «Comprobando…» sin pedir nada más (#73).
    if (codigo === 4410) {
      this.terminar(CLAVE_SUSTITUIDA, true, "clave-sustituida");
      return;
    }
    // C (B3): la renovación traía otra identidad. Nunca se sigue como otro, ni se reconecta.
    if (codigo === 4403) {
      this.terminar(
        `MAE cerró la sesión: la renovación traía otra identidad, o la cuenta se desvinculó de su clave (${motivo})`,
      );
      return;
    }
    // Una respuesta no cabe en el tope de salida del demonio (con kb/join por páginas, una página con
    // un solo nodo: un nodo, o la colección con un nodo, pasa de él): reconectar pediría lo mismo y volvería a cerrar, en bucle. Se para esta KB (este
    // proveedor) y se dice por qué. Otro 1011 (un error del demonio) es un corte más.
    if (codigo === 1011 && esDemasiadoGrande(motivo)) {
      this.terminar(KB_DEMASIADO_GRANDE);
      return;
    }
    // Una trama más grande que el tope (el demonio cierra con 1009). No debería salir ninguna
    // (TramaDemasiadoGrande); si sale, se paran los nodos con un cambio en vuelo, que si no se
    // reenviaría al reconectar y volvería a cerrar la conexión.
    if (codigo === 1009) {
      for (const id of [...this.actualizando]) {
        this.nodos
          .get(id)
          ?.detener(
            "rechazado",
            "MAE cerró la conexión por una trama más grande que su tope (1009): este cambio no se reenvía",
          );
      }
    }
    this.conexion = undefined;
    this.listo = false;
    this.alDia.clear();
    this.actualizando.clear();
    this.porReunir.clear();
    for (const r of this.reintentos.values()) clearTimeout(r.t);
    this.reintentos.clear();
    // Una conexión nueva empieza de cero: la reconexión ya lleva su espera.
    this.olvidarGuardados();
    this.enVuelo.clear();
    for (const p of this.peticiones.values()) {
      clearTimeout(p.plazo);
      // Ya salieron: el demonio puede haberlas hecho.
      p.mal(new SinRespuesta(motivo));
    }
    this.peticiones.clear();
    // Tras cerrar() o terminar() la conexión ya se soltó (no llega aquí); si llega, conectar() no hace
    // nada.
    this.ponerEstado("sin-conexion", motivo);
    this.programarReintento();
  }

  /** Otro intento de conectar, tras la espera de este intento. */
  private programarReintento(): void {
    this.intentos++;
    // Con azar («full jitter»: entre 0 y la espera del intento), solo aquí: tras reiniciarse el demonio,
    // los navegadores no vuelven todos en el mismo instante. abrirNodo y traerOtraVez se rinden a los seis
    // intentos: con azar, los seis podrían caer en menos de un segundo y un reinicio corto pararía la página.
    this.temporizador = setTimeout(
      () => void this.conectar(),
      Math.random() * this.op.espera(this.intentos),
    );
  }

  /**
   * Crea una página (ADR-036, enmienda 2, de MAE; pruebas/datos/paginas/): primero su contenido
   * (kb/node_update del documento entero, firmado como cualquier cambio, con base_sv vacío), sin
   * listar; después su alta en la lista (kb/collection_node_add con su título, firmada con
   * signManifestOp). Nunca al revés: una página listada sin contenido saldría vacía. Devuelve su id.
   */
  async crearPagina(titulo: string): Promise<string> {
    const epoca = this.epoca;
    const idCliente = this.idCliente;
    if (epoca === undefined || idCliente === undefined)
      throw new SinConexion("aún no se sabe la época: vuelve a probar en un momento");
    const id = idDePaginaNueva();
    const doc = documentoDePaginaNueva({
      id,
      titulo,
      creada: Math.floor(Date.now() / 1000),
      idCliente,
      orgLiteral: esKbOrgLiteral(this.coleccion),
    });
    const update = aBase64(Y.encodeStateAsUpdate(doc));
    doc.destroy();
    let cabecera: ContentOpHeader | Record<string, never> = {};
    if (this.op.firma?.debe() === true) {
      const h = this.op.firma.firmar({ kb: this.op.kb, nodo: id, baseSv: "", epoca, update });
      if (h === null) throw new SinClaveAbierta();
      cabecera = h;
    }
    await this.pedir("kb/node_update", { ...cabecera, kb_id: this.op.kb, node_id: id, update });
    await this.pedirLista(id, "add", titulo);
    return id;
  }

  /** El título con que se lista una página (renombrarla: el del contenido ya cambió). */
  async renombrarEnLista(id: string, titulo: string): Promise<void> {
    await this.pedirLista(id, "add", titulo);
  }

  /** Quita una página de la lista (una con revisiones de la revisión de documentos, MAE la niega). */
  async borrarPagina(id: string): Promise<void> {
    await this.pedirLista(id, "remove");
  }

  /**
   * Restaura la versión `seq` de la página `id`, vista con `baseSeq` la última (kb/history.rollback;
   * ADR-116 P4 de MAE). Va firmada siempre, en cualquier KB (MAE no acepta una sin firmar): sin la
   * clave abierta, SinClaveAbierta y no sale nada. La KB y la época son las de esta sesión. Devuelve el
   * registro de la versión nueva.
   */
  async restoreVersion(id: string, seq: number, baseSeq: number): Promise<unknown> {
    const epoch = this.epoca;
    if (epoch === undefined) throw new SinConexion("aún no se sabe la época");
    const sign = this.op.firma?.signRollback;
    const signed =
      sign === undefined ? null : sign({ kb: this.op.kb, node: id, seq, baseSeq, epoch });
    if (signed === null)
      throw new SinClaveAbierta("abre tu clave: restaurar una versión va firmado");
    // Los parámetros son lo firmado, tal cual (el ejemplo de MAE: rollback.json).
    return this.pedir("kb/history.rollback", { ...signed });
  }

  private async pedirLista(id: string, accion: "add" | "remove", titulo?: string): Promise<void> {
    const metodo = accion === "add" ? "kb/collection_node_add" : "kb/collection_node_remove";
    const epoca = this.epoca;
    if (epoca === undefined) throw new SinConexion("aún no se sabe la época");
    let cabecera: Record<string, unknown> = {};
    if (this.op.firma?.debe() === true) {
      const firmar = this.op.firma.firmarManifiesto;
      const h =
        firmar === undefined
          ? null
          : firmar({
              kb: this.op.kb,
              nodo: id,
              accion,
              ...(titulo === undefined ? {} : { titulo }),
              epoca,
            });
      if (h === null) throw new SinClaveAbierta();
      // Lo firmado va junto a los parámetros del método (el ejemplo de MAE): sin «action».
      cabecera = {
        author: h.author,
        author_pubkey: h.author_pubkey,
        epoch: h.epoch,
        issued_at: h.issued_at,
        sig: h.sig,
      };
    }
    await this.pedir(metodo, {
      ...cabecera,
      kb_id: this.op.kb,
      node_id: id,
      ...(accion === "add" && titulo !== undefined ? { title: titulo } : {}),
    });
    // El índice, enseguida: un cambio de título no cambia los nodos de la colección (que es lo que pide
    // otra vez la lista), y esperaba al refresco periódico (30 s): el índice no seguía al renombrar
    // (el flujo 14). Con una petición en vuelo, otra al acabar (refrescarTitulos).
    void this.refrescarTitulos();
  }

  /**
   * Una lectura de una pestaña (despacho.ts, «leer»): solo las de LECTURAS_POR_SESION y solo con el
   * saludo terminado (si no, SinConexion); si pasa del plazo falla ella sola, sin cerrar la conexión.
   */
  leer(metodo: string, params: Record<string, unknown>): Promise<unknown> {
    if (!LECTURAS_POR_SESION.has(metodo))
      return Promise.reject(new Error(`${metodo}: no es una lectura permitida`));
    // Reconectado pero aún en el saludo sigue siendo sin conexión (el estado lo dice): no sale nada.
    if (!this.listo) return Promise.reject(new SinConexion("sin conexión"));
    return this.pedir(metodo, { ...params, kb_id: this.op.kb }, false);
  }

  /**
   * Una petición al demonio, con plazo. Pasado, por omisión la conexión se da por perdida y se cierra;
   * con `cerrarAlVencer` en false (lo que no es esencial, como los títulos) solo falla esa petición.
   */
  private pedir(method: string, params?: unknown, cerrarAlVencer = true): Promise<unknown> {
    const c = this.conexion;
    if (c === undefined) return Promise.reject(new SinConexion("sin conexión"));
    const id = this.siguiente++;
    return new Promise((ok, mal) => {
      const plazo = setTimeout(() => {
        this.peticiones.delete(id);
        if (cerrarAlVencer) {
          mal(new SinRespuesta(`${method} no contestó a tiempo`));
          c.cerrar();
        } else mal(new Error(`${method} no contestó a tiempo`));
      }, this.op.plazoMs);
      this.peticiones.set(id, { ok, mal, plazo });
      try {
        c.enviar({ ...rpcRequest(method, params, id) });
      } catch (e) {
        // No salió (no cabe en una trama): falla esta petición, no la conexión.
        clearTimeout(plazo);
        this.peticiones.delete(id);
        mal(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  private recibir(m: Mensaje): void {
    const id = m["id"];
    if (typeof id === "number" && !("method" in m)) {
      const p = this.peticiones.get(id);
      if (!p) return;
      this.peticiones.delete(id);
      clearTimeout(p.plazo);
      const error = m["error"] as
        { code?: unknown; message?: unknown; data?: unknown } | null | undefined;
      if (error) {
        p.mal(
          new ErrorMae(
            typeof error.code === "number" ? error.code : 0,
            typeof error.message === "string" ? error.message : "error del demonio",
            datosDeError(error.data),
          ),
        );
      } else p.ok(m["result"]);
      return;
    }
    if (m["method"] === "notifications/awareness_update") {
      this.recibirPresencia(m);
      return;
    }
    if (m["method"] === "sync/awareness") {
      this.recibirPresenciaYjs(m);
      return;
    }
    if (m["method"] === "session/doc_closed") {
      this.documentoCerrado(m);
      return;
    }
    if (m["method"] !== "notifications/sync_update") return;
    const ev = (
      m["params"] as { event?: { type?: unknown; data?: Record<string, unknown> } } | undefined
    )?.event;
    const nombre = ev?.data?.["buffer_name"];
    const update = ev?.data?.["update_base64"];
    if (ev?.type !== "sync_update" || typeof nombre !== "string" || typeof update !== "string") {
      return;
    }
    if (nombre === `kbc:${this.op.kb}`) {
      for (const desde of this.coleccionDesde) desde.push(update);
      this.aplicarColeccion(update);
      return;
    }
    const prefijo = `kbn:${this.op.kb}:`;
    if (!nombre.startsWith(prefijo)) return;
    const nodoId = nombre.slice(prefijo.length);
    const retenido = this.retenidos.get(nodoId);
    if (retenido) retenido.push(update);
    this.nodos.get(nodoId)?.aplicarRemoto(update);
  }

  /** La etiqueta de un principal en la KB (member_roles, la que puso quien lo hizo miembro). */
  private etiquetaDe(principal: string): string {
    const roles = this.coleccion.getMap("collection").get("member_roles");
    const e: unknown = roles instanceof Y.Map ? roles.get(principal) : undefined;
    const etiqueta =
      e instanceof Y.Map
        ? (e as Y.Map<unknown>).get("label")
        : typeof e === "object" && e !== null
          ? (e as Record<string, unknown>)["label"]
          : undefined;
    return typeof etiqueta === "string" && etiqueta !== "" ? etiqueta : principal;
  }

  /**
   * La presencia de otro en la forma de y-protocols (B5): cada cliente del update, con el nombre de su
   * principal sellado por MAE (principals), nunca el que diga su estado. Un cliente sin principal, o
   * con el estado vacío (se fue: lo quita la caducidad), no cuenta.
   */
  private recibirPresenciaYjs(m: Mensaje): void {
    const p = m["params"] as Record<string, unknown> | null | undefined;
    const nodo = p?.["node_id"];
    const update = p?.["update"];
    const principales = p?.["principals"];
    if (
      p?.["kb_id"] !== this.op.kb ||
      typeof nodo !== "string" ||
      typeof update !== "string" ||
      typeof principales !== "object" ||
      principales === null
    ) {
      return;
    }
    let clientes;
    try {
      clientes = descodificarAwareness(deBase64(update));
    } catch {
      return;
    }
    for (const c of clientes) {
      const principal = (principales as Record<string, unknown>)[String(c.cliente)];
      if (typeof principal !== "string" || typeof c.estado !== "object" || c.estado === null) {
        continue;
      }
      const presencia = leerPresencia({
        ...(c.estado as Record<string, unknown>),
        client_id: c.cliente,
        user_name: this.etiquetaDe(principal),
      });
      if (!presencia) continue;
      for (const o of this.oyentesPresencia) {
        try {
          o(nodo, presencia);
        } catch (e) {
          console.error("un oyente de la presencia falló:", e);
        }
      }
    }
  }

  /**
   * session/doc_closed (B3, B4): MAE dejó de mandar un documento a esta sesión (reason not_member, tras
   * renovar; slow_consumer, si no leía a tiempo). Lo que se perdió se recupera uniéndose otra vez a la
   * KB y trayendo el estado de lo cerrado (de la colección, todos los nodos); mientras, esos nodos no
   * mandan. Si ya no es miembro, kb/join lo dice (pending) y la sesión termina, como siempre.
   */
  private documentoCerrado(m: Mensaje): void {
    const p = m["params"] as Record<string, unknown> | null | undefined;
    if (p?.["kb_id"] !== this.op.kb || !this.conexion) return;
    // Solo la versión publicada (ADR-113 enmienda 5 de MAE: le bajaron el rol, o se encendió la
    // revisión): volver a unirse daría lo mismo; la sesión de esta KB termina y se dice.
    if (this.terminarSi(clasificar({ tipo: p["reason"] }, "doc_closed"))) return;
    const nodo = p["node_id"];
    const ids = typeof nodo === "string" ? [nodo] : [...this.nodos.keys()];
    for (const id of ids) {
      this.alDia.delete(id);
      this.porReunir.add(id);
    }
    if (typeof nodo !== "string") this.porReunir.add("*");
    // A medio saludo, al terminarlo (conectar).
    if (this.listo) void this.reunir();
  }

  /** Une otra vez a la KB y trae lo que pidió session/doc_closed; uno a la vez, lo de mientras después. */
  private async reunir(): Promise<void> {
    if (this.reuniendo) return;
    this.reuniendo = true;
    try {
      while (this.porReunir.size > 0) {
        const c = this.conexion;
        if (!c || !this.listo || this.detenido()) return;
        const ids = [...this.porReunir].filter((id) => id !== "*");
        this.porReunir.clear();
        try {
          if (!(await this.unirse(c))) return;
          for (const id of ids) {
            if (this.conexion !== c) return;
            await this.traerOtraVez(id);
            this.mandar(id);
          }
        } catch (e) {
          if (e instanceof SinConexion) return;
          // Ya no es miembro (o la respuesta no deja seguir): la sesión termina, como al saludar.
          if (e instanceof UnionImposible) {
            this.terminar(e.message, false, e.motivo);
            return;
          }
          // Retirada o solo publicada: una conexión nueva daría lo mismo.
          if (e instanceof ErrorMae && this.terminarSi(clasificar(e, "rejoin"))) return;
          // No se pudo (o la encarnación cambió a mitad): una conexión nueva lo trae todo (el saludo).
          if ((e instanceof ErrorMae || e instanceof EncarnacionCambiada) && this.conexion === c) {
            this.perdida(c, e.message);
            c.cerrar();
          }
          return;
        }
      }
    } finally {
      this.reuniendo = false;
    }
  }

  private recibirPresencia(m: Mensaje): void {
    const ev = (
      m["params"] as { event?: { type?: unknown; data?: Record<string, unknown> } } | undefined
    )?.event;
    const doc = ev?.data?.["doc_id"];
    const prefijo = `kbn:${this.op.kb}:`;
    if (ev?.type !== "awareness_update" || typeof doc !== "string" || !doc.startsWith(prefijo)) {
      return;
    }
    const p = leerPresencia(ev.data ?? {});
    if (!p) return;
    const nodo = doc.slice(prefijo.length);
    for (const o of this.oyentesPresencia) {
      try {
        o(nodo, p);
      } catch (e) {
        console.error("un oyente de la presencia falló:", e);
      }
    }
  }

  private mandar(nodoId: string): void {
    this.estadoTrasCambio();
    const nodo = this.nodos.get(nodoId);
    if (
      // Un nodo parado deja el proveedor (nodoBloqueado), y no da nada que mandar.
      !nodo ||
      this.terminado ||
      // Solo un nodo traído en esta conexión: uno cuyo kb/node_fetch falló (MAE no pudo cargar la
      // colección) fallaría igual al escribir, y se pararía por algo pasajero.
      !this.alDia.has(nodoId) ||
      this.enVuelo.has(nodoId)
    ) {
      return;
    }
    if (nodo.porReautorizar) {
      this.reautorizar(nodoId);
      return;
    }
    // Un lector no puede escribir: lo que tenga sin mandar (de cuando era editor) espera, y se
    // reautoriza con la época que traiga volver a editor (un cambio de rol siempre la cambia).
    if (nodo.soloLectura) return;
    // Tras un fallo pasajero, cada tecla no manda: se espera al reintento. Agotados, lo que se escriba
    // pasada la espera más larga prueba una vez más (si no, con la conexión en pie no habría salida).
    const g = this.guardados.get(nodoId);
    if (g !== undefined && (g.t !== undefined || Date.now() < g.hasta)) return;
    const p = nodo.pendiente(this.bytesPorUpdate());
    if (!p) return;
    const update = aBase64(p.update);
    let cabecera: ContentOpHeader | undefined;
    const firma = this.op.firma;
    if (firma?.debe() === true) {
      // Sin época no hay firma que valga (la valla la rechazaría): se espera a la colección.
      if (this.epoca === undefined) return;
      let h: ContentOpHeader | null;
      try {
        h = firma.firmar({
          kb: this.op.kb,
          nodo: nodoId,
          baseSv: aBase64(p.baseSv),
          epoca: this.epoca,
          update,
        });
      } catch (e) {
        nodo.detener(
          "rechazado",
          `no se pudo firmar un cambio: ${e instanceof Error ? e.message : String(e)}`,
        );
        return;
      }
      if (h === null) {
        // Sin la clave abierta: no sale, y espera (mandarPendientes, al abrirla).
        this.esperandoClave = true;
        this.estadoTrasCambio();
        return;
      }
      cabecera = h;
    }
    this.enVuelo.add(nodoId);
    this.actualizando.add(nodoId);
    this.pedir("kb/node_update", {
      ...cabecera,
      kb_id: this.op.kb,
      node_id: nodoId,
      update,
    }).then(
      () => {
        this.enVuelo.delete(nodoId);
        this.actualizando.delete(nodoId);
        this.olvidarGuardado(nodoId);
        nodo.confirmar(p.cuantos);
        this.mandar(nodoId);
      },
      (e: unknown) => {
        this.actualizando.delete(nodoId);
        // Sin conexión: se manda cuando vuelva a estar lista.
        if (e instanceof SinConexion) {
          this.enVuelo.delete(nodoId);
          return;
        }
        // No cabe en una trama (un solo cambio más grande que eso: los de texto ya se escriben en
        // partes que caben). Nunca saldrá: se para solo este nodo, con su texto, sin cerrar la conexión.
        if (e instanceof TramaDemasiadoGrande) {
          this.enVuelo.delete(nodoId);
          nodo.detener(
            "rechazado",
            `un cambio de este nodo no cabe en una trama de MAE (${String(e.bytes)} bytes; tope ${String(e.tope)})`,
          );
          return;
        }
        const d: Decision = e instanceof ErrorMae ? clasificar(e, "save") : { action: "check" };
        // El demonio no acepta más en este documento (su tope, ADR-109 D6): lo dice su tipo, no hace
        // falta mirar la colección. Se para solo este nodo, con su texto; nada se reenvía.
        if (e instanceof ErrorMae && d.action === "stop-node" && d.cause === "tope") {
          this.enVuelo.delete(nodoId);
          const tope =
            typeof e.datos?.["limit"] === "number" ? ` de ${String(e.datos["limit"])} bytes` : "";
          nodo.detener("rechazado", `MAE no acepta más en este nodo: pasaría de su tope${tope}`);
          return;
        }
        // MAE falló, sin decir nada de lo escrito: lo pendiente se queda y sale otra vez, con espera.
        if (d.action === "retry") {
          this.enVuelo.delete(nodoId);
          this.aplazarGuardado(nodoId);
          return;
        }
        this.olvidarGuardado(nodoId);
        // La KB pasó a solo lectura (su operador): MAE no toma nada de nadie en ella. Lo dice su
        // tipo; se para este nodo, con su texto (lo no enviado sigue en la autoridad), y nada se reenvía.
        if (e instanceof ErrorMae && d.action === "stop-node" && d.cause === "kb-solo-lectura") {
          this.enVuelo.delete(nodoId);
          nodo.detener("kb-solo-lectura", e.message);
          return;
        }
        // Mientras se mira la colección, el nodo sigue ocupado: nada sale otra vez.
        void this.rechazado(nodoId, e instanceof Error ? e.message : String(e)).finally(() => {
          this.enVuelo.delete(nodoId);
          this.mandar(nodoId);
        });
      },
    );
  }

  /** Un fallo pasajero más al guardar `nodoId`: programa el reintento, o deja de reintentar. */
  private aplazarGuardado(nodoId: string): void {
    const n = (this.guardados.get(nodoId)?.n ?? 0) + 1;
    const g = {
      n,
      t: undefined as ReturnType<typeof setTimeout> | undefined,
      hasta: Date.now() + ESPERA_MAXIMA_MS,
    };
    if (n <= MAX_REINTENTOS_GUARDADO) {
      g.hasta = 0;
      g.t = setTimeout(() => {
        g.t = undefined;
        this.mandar(nodoId);
      }, esperaDeReintento(n));
    }
    this.guardados.set(nodoId, g);
    this.estadoTrasCambio();
  }

  private olvidarGuardado(nodoId: string): void {
    clearTimeout(this.guardados.get(nodoId)?.t);
    this.guardados.delete(nodoId);
  }

  private olvidarGuardados(): void {
    for (const id of [...this.guardados.keys()]) this.olvidarGuardado(id);
  }

  /**
   * Trae el estado del nodo para reautorizar lo no enviado con la época nueva. Mientras, el nodo está
   * ocupado (enVuelo): no sale nada más. Si MAE no lo da, traerOtraVez lo reintenta (y entonces manda).
   */
  private reautorizar(nodoId: string): void {
    // Ya se está reintentando traerlo.
    if (this.reintentos.has(nodoId)) return;
    this.enVuelo.add(nodoId);
    void this.traerOtraVez(nodoId)
      .catch(() => undefined)
      .finally(() => {
        this.enVuelo.delete(nodoId);
        this.mandar(nodoId);
      });
  }

  /**
   * MAE rechazó un cambio de un nodo. Primero se mira la colección al día (kb/join la trae): un cambio
   * de rol o de época, o el nodo quitado, lo explican y ya se tratan. Si no lo explica nada, se para
   * ese nodo (solo él) en vez de reenviarlo con cada tecla.
   */
  private async rechazado(nodoId: string, mensaje: string): Promise<void> {
    const c = this.conexion;
    try {
      // A medias (otra conexión, o la sesión terminada al aplicar la colección): nada que decidir aquí.
      if (c === undefined || !(await this.unirse(c))) return;
    } catch (e) {
      if (e instanceof SinConexion) return;
      // Ya no es miembro (o la respuesta no deja seguir): la sesión termina.
      if (e instanceof UnionImposible) {
        this.terminar(e.message, false, e.motivo);
        return;
      }
      // Retirada o solo publicada: como al volver a unirse (reunir).
      if (e instanceof ErrorMae && this.terminarSi(clasificar(e, "rejoin"))) return;
      // No se pudo mirar la colección (un error de MAE, quizá pasajero): se reconecta, y el saludo la
      // trae; no se para el nodo por algo que no se ha podido comprobar. Lo mismo si la encarnación
      // cambió a mitad de la unión.
      if ((e instanceof ErrorMae || e instanceof EncarnacionCambiada) && c !== undefined) {
        this.perdida(c, e.message);
        c.cerrar();
      }
      return;
    }
    const nodo = this.nodos.get(nodoId);
    // Si la colección lo explica, ya se trata: quitado o sesión terminada (el nodo ya está parado), u
    // otra época (lo no enviado se reautoriza).
    if (!nodo || nodo.bloqueado || nodo.porReautorizar) return;
    nodo.detener("rechazado", `MAE rechazó un cambio: ${mensaje}`);
  }
}

/** Una conexión que tiene que abrirse a tiempo; si se abre tarde, se cierra. */
function conPlazo(abriendo: Promise<Conexion>, ms: number): Promise<Conexion> {
  return new Promise((ok, mal) => {
    let tarde = false;
    const plazo = setTimeout(() => {
      tarde = true;
      mal(new Error("la conexión no se abrió a tiempo"));
    }, ms);
    abriendo.then(
      (c) => {
        clearTimeout(plazo);
        if (tarde) c.cerrar();
        else ok(c);
      },
      (e: unknown) => {
        clearTimeout(plazo);
        mal(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}
