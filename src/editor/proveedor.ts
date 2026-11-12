// SPDX-License-Identifier: GPL-3.0-or-later
// El proveedor MAE (ADR-0004): habla el sobre de MAE (JSON-RPC) por una conexión (al principio, el
// puente de desarrollo), une la sesión a la KB, abre nodos y les lleva y trae cambios. Vive en el
// SharedWorker; no sabe de pestañas ni de CodeMirror.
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
import * as Y from "yjs";
import { aBase64, deBase64 } from "../comun/base64.ts";
import { datosDeError, tipoDeError } from "../demonio/errores.ts";
import { listarKb, titulosDeLista } from "../demonio/lista-kb.ts";
import { idClienteKb } from "../demonio/kb.ts";
import { NodoBloqueado, NodoCompartido, TOPE_CUERPO_NODO } from "./nodo.ts";
import {
  estadoAwareness,
  type FilaColumna,
  leerPresencia,
  type PresenciaMae,
} from "./presencia.ts";

type Mensaje = Record<string, unknown>;

/** Una conexión con el demonio que lleva el sobre tal cual: un objeto JSON-RPC por mensaje. */
export interface Conexion {
  enviar(mensaje: Mensaje): void;
  alRecibir(oyente: (m: Mensaje) => void): void;
  /** Una vez, cuando la conexión se cierra (por cualquier lado). */
  alCerrar(oyente: (motivo: string) => void): void;
  cerrar(): void;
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
}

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

class SinConexion extends Error {
  override name = "SinConexion";
}

const esperaPorOmision = (n: number) => Math.min(500 * 2 ** (n - 1), 10_000);

/** Cuántas veces se intenta traer un nodo que está en la colección pero MAE no da. */
const MAX_INTENTOS_ABRIR = 6;

/** Los roles que pueden escribir (los demás, como "viewer", solo leen). */
const ROLES_QUE_ESCRIBEN = new Set(["owner", "editor"]);

/** Un nodo de la KB tal como lo da la lista del demonio (kb/query.list): su identificador y su título. */
export interface NodoDeLaKb {
  id: string;
  titulo: string;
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

export class ProveedorMae {
  private readonly op: Required<OpcionesProveedor>;
  private conexion: Conexion | undefined;
  /**
   * La conexión actual terminó el saludo (identidad, kb/join, colección, estado de los nodos). Antes
   * de eso no se manda nada.
   */
  private listo = false;
  /** Un error de la sesión del que no se sale reconectando (dejar de ser miembro). */
  private terminado: Error | undefined;
  private cerrado = false;
  private temporizador: ReturnType<typeof setTimeout> | undefined;
  private siguiente = 1;
  private readonly peticiones = new Map<
    number,
    { ok: (r: unknown) => void; mal: (e: Error) => void; plazo: ReturnType<typeof setTimeout> }
  >();
  private readonly coleccion = new Y.Doc();
  private huella: string | undefined;
  private idCliente: number | undefined;
  private lector = false;
  private readonly nodos = new Map<string, NodoCompartido>();
  /** Nodos con su estado traído en esta conexión: solo esos mandan. */
  private readonly alDia = new Set<string>();
  private readonly reintentos = new Map<string, { n: number; t: ReturnType<typeof setTimeout> }>();
  private readonly abriendo = new Map<string, Promise<NodoCompartido>>();
  /** Cambios de MAE que llegan para un nodo mientras se trae su estado: se aplican después. */
  private readonly retenidos = new Map<string, string[]>();
  private readonly enVuelo = new Set<string>();
  private estadoActual: EstadoProveedor = "conectando";
  private ultimoDetalle: string | undefined;
  private readonly oyentesEstado = new Set<(e: EstadoProveedor, detalle?: string) => void>();
  private intentos = 0;
  private esperando: { ok: () => void; mal: (e: Error) => void }[] = [];
  private readonly oyentesPresencia = new Set<(nodo: string, p: PresenciaMae) => void>();
  private readonly oyentesNodoListo = new Set<(nodo: string) => void>();
  private readonly oyentesNodos = new Set<(nodos: readonly NodoDeLaKb[]) => void>();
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
      ...op,
    };
    void this.conectar();
  }

  get estado(): EstadoProveedor {
    return this.estadoActual;
  }

  alCambiarEstado(oyente: (e: EstadoProveedor, detalle?: string) => void): () => void {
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
    const abierto = this.nodos.get(id);
    if (abierto) return Promise.resolve(abierto);
    const ya = this.abriendo.get(id);
    if (ya) return ya;
    const p = this.traerNodo(id).finally(() => this.abriendo.delete(id));
    this.abriendo.set(id, p);
    return p;
  }

  /**
   * Dice a los demás dónde está el cursor de esta sesión en un nodo (sync/awareness). Sin
   * conexión lista, o con el nodo sin traer, no sale nada (la presencia no se guarda): sale cuando el
   * nodo esté listo otra vez (alNodoListo).
   */
  enviarPresencia(
    nodoId: string,
    nombre: string,
    cursor: FilaColumna,
    seleccion: [FilaColumna, FilaColumna] | undefined,
  ): void {
    const c = this.conexion;
    if (!c || !this.listo || this.terminado || !this.alDia.has(nodoId)) return;
    c.enviar({
      jsonrpc: "2.0",
      method: "sync/awareness",
      params: {
        doc: `kbn:${this.op.kb}:${nodoId}`,
        state: estadoAwareness(nombre, cursor, seleccion),
      },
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
  private llamar(oyente: (e: EstadoProveedor, detalle?: string) => void): void {
    try {
      oyente(this.estadoActual, this.ultimoDetalle);
    } catch (e) {
      console.error("un oyente del estado del proveedor falló:", e);
    }
  }

  private ponerEstado(e: EstadoProveedor, detalle?: string): void {
    if (this.estadoActual === "bloqueado" || this.estadoActual === "cerrado") return;
    if (e === this.estadoActual && detalle === this.ultimoDetalle) return;
    this.estadoActual = e;
    this.ultimoDetalle = detalle;
    for (const o of this.oyentesEstado) this.llamar(o);
  }

  private estadoTrasCambio(): void {
    if (!this.listo || this.terminado) return;
    const falta = [...this.nodos.values()].filter((n) => n.hayPendiente && !n.bloqueado);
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
    const c = this.conexion;
    this.conexion = undefined;
    this.listo = false;
    this.alDia.clear();
    this.enVuelo.clear();
    for (const p of this.peticiones.values()) {
      clearTimeout(p.plazo);
      p.mal(new SinConexion(motivo.message));
    }
    this.peticiones.clear();
    for (const w of this.esperando.splice(0)) w.mal(motivo);
    c?.cerrar();
  }

  /** Un error de la sesión: se deja de escribir en todos los nodos y se avisa. */
  private terminar(motivo: string): void {
    if (this.terminado) return;
    this.terminado = new Error(motivo);
    this.ponerEstado("bloqueado", motivo);
    for (const n of this.nodos.values()) n.detener("detenido", motivo);
    this.soltar(this.terminado);
  }

  /**
   * Un nodo se paró. Por la identidad, es de toda la sesión. Si es solo de él, deja el
   * proveedor (las pestañas siguen teniendo su texto) y abrirlo otra vez lo trae de nuevo.
   */
  private nodoBloqueado(id: string, nodo: NodoCompartido, e: NodoBloqueado): void {
    if (e.motivo === "identidad") {
      this.terminar(e.message);
      return;
    }
    if (e.motivo !== "detenido" && this.nodos.get(id) === nodo) {
      this.nodos.delete(id);
      this.alDia.delete(id);
      clearTimeout(this.reintentos.get(id)?.t);
      this.reintentos.delete(id);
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
    this.idCliente = idClienteKb(this.huella, miembro.epoca);
    this.lector = !ROLES_QUE_ESCRIBEN.has(miembro.rol);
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
      if (this.errorTitulos !== undefined) {
        this.errorTitulos = undefined;
        this.estadoTrasCambio();
      }
      this.fallosTitulos = 0;
      this.avisarNodos([...nuevos].map(([id, titulo]) => ({ id, titulo })));
    } catch (e) {
      // Se intenta otra vez, cada vez más tarde; la lista que había (si la había) sigue, y el estado
      // dice por qué no llega (sin conexión ya lo dice el estado de la conexión).
      if (!(e instanceof SinConexion) && this.conexion === c) {
        this.fallosTitulos++;
        this.errorTitulos = e instanceof Error ? e.message : String(e);
        this.estadoTrasCambio();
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
        return o !== undefined && n.id === o.id && n.titulo === o.titulo;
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
    c.alRecibir((m) => {
      this.recibir(m);
    });
    c.alCerrar((motivo) => {
      this.perdida(c, motivo);
    });
    try {
      const identidad = (await this.pedir("puente/identidad")) as { huella?: unknown };
      if (typeof identidad.huella !== "string") throw new Error("sin huella de la sesión");
      if (this.huella !== undefined && identidad.huella !== this.huella) {
        throw new Error("la sesión volvió con otra identidad");
      }
      this.huella = identidad.huella;
      const union = (await this.pedir("kb/join", { kb_id: this.op.kb })) as {
        status?: unknown;
        collection_state?: unknown;
      };
      if (typeof union.collection_state !== "string") {
        throw new Error(
          union.status === "pending"
            ? "esta identidad no es miembro de la KB (solicitud pendiente)"
            : "kb/join sin estado de la colección",
        );
      }
      this.aplicarColeccion(union.collection_state);
      if (this.detenido()) return;
      // La presencia, sin perder sync_update (subscribe sustituye la lista).
      await this.pedir("notifications/subscribe", { types: ["sync_update", "awareness_update"] });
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
    } catch (e) {
      // Sin conexión: perdida() ya programó el siguiente intento.
      if (e instanceof SinConexion) return;
      // Un error de MAE en el saludo puede ser pasajero (MAE da el mismo texto si no encuentra la KB
      // y si no pudo leer la colección): se reconecta. Solo "pending" (o no estar en
      // member_roles) dice que la sesión no puede seguir.
      if (e instanceof ErrorMae) {
        this.perdida(c, e.message);
        c.cerrar();
        return;
      }
      this.terminar(e instanceof Error ? e.message : String(e));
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
    try {
      const r = (await this.pedir("kb/node_fetch", { kb_id: this.op.kb, node_id: id })) as
        { state?: unknown } | null | undefined;
      // Una respuesta sin estado, como un error de MAE: se reintenta con espera.
      if (typeof r?.state !== "string") throw new ErrorMae(0, "kb/node_fetch sin estado");
      nodo.reautorizar(r.state, epoca);
      this.alDia.add(id);
      if (this.listo) this.nodoListo(id);
      // El reintento se olvida después de reautorizar: mientras, lo que avise el nodo (mandar) ve que
      // se está reintentando y no lo trae otra vez.
      this.reintentos.delete(id);
    } catch (e) {
      if (!(e instanceof ErrorMae)) throw e;
      // Si es que ya no está, lo dirá la colección (revisarColeccion lo para). Mientras, pasajero:
      // se reintenta él solo. Si al cumplirse el plazo la conexión aún no está lista, espera a que lo
      // esté (no se pierde el reintento).
      const n = (this.reintentos.get(id)?.n ?? 0) + 1;
      const t = setTimeout(() => {
        void this.esperarListo()
          .then(() => this.traerOtraVez(id))
          .then(() => {
            this.mandar(id);
          })
          .catch(() => undefined);
      }, this.op.espera(n));
      this.reintentos.set(id, { n, t });
    }
  }

  private perdida(c: Conexion | undefined, motivo: string): void {
    if (c !== undefined && this.conexion !== c) return;
    this.conexion = undefined;
    this.listo = false;
    this.alDia.clear();
    for (const r of this.reintentos.values()) clearTimeout(r.t);
    this.reintentos.clear();
    this.enVuelo.clear();
    for (const p of this.peticiones.values()) {
      clearTimeout(p.plazo);
      p.mal(new SinConexion(motivo));
    }
    this.peticiones.clear();
    // Tras cerrar() o terminar() la conexión ya se soltó (no llega aquí); si llega, conectar() no hace
    // nada.
    this.ponerEstado("sin-conexion", motivo);
    this.intentos++;
    this.temporizador = setTimeout(() => void this.conectar(), this.op.espera(this.intentos));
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
          mal(new SinConexion(`${method} no contestó a tiempo`));
          c.cerrar();
        } else mal(new Error(`${method} no contestó a tiempo`));
      }, this.op.plazoMs);
      this.peticiones.set(id, { ok, mal, plazo });
      c.enviar({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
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
    const p = nodo.pendiente(this.op.maxBytesUpdate);
    if (!p) return;
    this.enVuelo.add(nodoId);
    this.pedir("kb/node_update", {
      kb_id: this.op.kb,
      node_id: nodoId,
      update: aBase64(p.update),
    }).then(
      () => {
        this.enVuelo.delete(nodoId);
        nodo.confirmar(p.cuantos);
        this.mandar(nodoId);
      },
      (e: unknown) => {
        // Sin conexión: se manda cuando vuelva a estar lista.
        if (e instanceof SinConexion) {
          this.enVuelo.delete(nodoId);
          return;
        }
        // El demonio no acepta más en este documento (su tope, ADR-109 D6): lo dice su tipo, no hace
        // falta mirar la colección. Se para solo este nodo, con su texto; nada se reenvía.
        if (e instanceof ErrorMae && e.tipo === "quota_exceeded") {
          this.enVuelo.delete(nodoId);
          const tope =
            typeof e.datos?.["limit"] === "number" ? ` de ${String(e.datos["limit"])} bytes` : "";
          nodo.detener("rechazado", `MAE no acepta más en este nodo: pasaría de su tope${tope}`);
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
      const union = (await this.pedir("kb/join", { kb_id: this.op.kb })) as {
        collection_state?: unknown;
      };
      if (typeof union.collection_state === "string") this.aplicarColeccion(union.collection_state);
      else this.terminar("esta identidad ya no es miembro de la KB");
    } catch (e) {
      if (e instanceof SinConexion) return;
      // No se pudo mirar la colección (un error de MAE, quizá pasajero): se reconecta, y el saludo la
      // trae; no se para el nodo por algo que no se ha podido comprobar.
      if (e instanceof ErrorMae && c !== undefined) {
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
