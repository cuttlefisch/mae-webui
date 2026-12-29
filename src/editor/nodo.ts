// SPDX-License-Identifier: GPL-3.0-or-later
// Un nodo abierto en el SharedWorker: su Y.Doc (el único del navegador para ese nodo, ADR-0004), la
// autoridad de sus pestañas y lo que falta por mandar a MAE.
//
// - El identificador de cliente derivado se pone *después* de cargar el estado: si el estado trae
//   operaciones de ese identificador, Yjs lo cambiaría por uno al azar.
// - Tras cada cambio remoto se comprueba que sigue siendo el derivado. Si Yjs lo cambió, otro escribe
//   con la misma identidad (otro navegador de la misma persona, otra copia): el nodo deja de escribir
//   y lo dice, en vez de mandar operaciones que la valla de época rechazaría.
// - La autoridad y el Y.Text tienen que tener siempre el mismo texto: se comprueba tras cada cambio y,
//   si no, el nodo se bloquea (un fallo nuestro, no algo que arreglar por las bravas).
// - Si cambia la época con cambios sin mandar, esos cambios se reautorizan con el identificador nuevo
//   (ver reautorizar): no se pierden ni se para el nodo.
// - Los campos tipados (ADR-0016; hoy, el título) van por el mismo camino: las pestañas piden un
//   cambio (ponerTitulo) y se escribe aquí, con la misma cola, el mismo modo y la misma
//   reautorización.
import type { Motivo } from "./mensajes.ts";
import type { Update } from "@codemirror/collab";
import { ChangeSet } from "@codemirror/state";
import * as Y from "yjs";
import { deBase64 } from "../comun/base64.ts";
import { aplicarBase64 } from "../demonio/kb.ts";
import { Autoridad, type CambioAceptado, TopeDelNodo } from "./autoridad.ts";
import { type HeldState, holdsConfirmed } from "./confirmed-state.ts";
import {
  aplicarACadena,
  CampoInvalido,
  type CamposNodo,
  type Conjunto,
  cambiarConjunto,
  cambioSobre,
  comprobarConjunto,
  igualarCampos,
  leerCampos,
  marcarLineaDeConjunto,
  marcarLineaDeTitulo,
  MARCAS,
  type Marca,
  ponerMarca,
  ponerPropiedad,
  claveGuardada,
  clavesDe,
  esOrgLiteral,
  valorGuardado,
  validarMarca,
  validarPropiedad,
  tituloDe,
  validarConjunto,
  validarTitulo,
  validarTope,
} from "./campos.ts";
import { aplicarAYText, aplicarAYTextPorPartes, deltaAChangeSet } from "./yjs.ts";

export const ORIGEN_LOCAL = Symbol("pestañas");
export const ORIGEN_REMOTO = Symbol("mae");

/**
 * Por qué un nodo deja de escribir, que decide hasta dónde llega (el proveedor):
 * - "identidad": otro escribe con esta misma identidad: afecta a toda la sesión.
 * - "retirado": el nodo ya no está en la KB (lo dice la colección): solo este nodo.
 * - "rechazado": MAE rechazó un cambio por algo que la colección no explica: solo este nodo.
 * - "kb-solo-lectura": la KB pasó a solo lectura (MAE kb_read_only): ya no toma nada. Se para
 *   cada nodo al mandar su próximo cambio.
 * - "restaurado": MAE ya no tiene lo que esta página le tenía confirmado (confirmed-state.ts): solo este
 *   nodo, y abrirlo otra vez lo trae como está ahora.
 * - "incoherente", "remoto-invalido": un fallo nuestro o un cambio que no se puede aplicar.
 * - "detenido": lo pidió el proveedor (no puede seguir).
 * En todos los casos el texto de las pestañas (con lo no enviado) sigue en la autoridad.
 */
export type MotivoBloqueo =
  | "identidad"
  | "retirado"
  | "rechazado"
  | "kb-solo-lectura"
  | "restaurado"
  | "incoherente"
  | "remoto-invalido"
  | "detenido";

export class NodoBloqueado extends Error {
  override name = "NodoBloqueado";
  readonly motivo: MotivoBloqueo;
  /** Si se paró porque la sesión terminó: por qué. */
  readonly motivoSesion: Motivo | undefined;
  constructor(motivo: MotivoBloqueo, mensaje: string, motivoSesion?: Motivo) {
    super(mensaje);
    this.motivo = motivo;
    this.motivoSesion = motivoSesion;
  }
}

/** Quien edita perdió el permiso de escribir (es lector): el nodo sigue recibiendo cambios. */
export class NodoSoloLectura extends Error {
  override name = "NodoSoloLectura";
}

/** El tamaño máximo de un cambio que acepta MAE (DEFAULT_MAX_UPDATE_SIZE, doc_store.rs). */
export const MAX_UPDATE_MAE = 4 * 1024 * 1024;

/**
 * El tope del cuerpo de un nodo, en bytes de UTF-8 (ADR-109 D6 de MAE: =kb_max_node_bytes=, el
 * mismo en su editor). Lo que lo agranda por encima no se acepta; 0, sin tope. El demonio tiene
 * además el suyo, más alto (10 MB: quota_exceeded), por si un cliente no lo mira.
 */
export const TOPE_CUERPO_NODO = 1024 * 1024;

/**
 * Lo más que se inserta en un cambio al reautorizar, en unidades UTF-16: lo reautorizado es un solo
 * cambio de texto, y sin partirlo lo escrito en muchos cambios pequeños podría pasar de
 * MAX_UPDATE_MAE. Una unidad son 3 bytes de UTF-8 como mucho (un par sustituto, 4 por 2): 3 MiB y lo
 * que añade Yjs, por debajo de los 4 MiB.
 */
export const MAX_UNIDADES_REAUTORIZAR = 1024 * 1024;

function cuerpoDe(doc: Y.Doc): Y.Text {
  const cuerpo = doc.getMap("node").get("body");
  if (!(cuerpo instanceof Y.Text)) throw new TypeError("el nodo no tiene un cuerpo Y.Text");
  return cuerpo;
}

/** Cuántas unidades UTF-16 inserta un cambio. */
function insertadas(c: ChangeSet): number {
  let n = 0;
  c.iterChanges((_a, _b, _c, _d, texto) => {
    n += texto.length;
  });
  return n;
}

const textoDeError = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class NodoCompartido {
  /**
   * Lo más que inserta un solo cambio de Yjs (unidades UTF-16): lo que escribe una pestaña se parte
   * así si pasa de eso, y lo reautorizado también. Lo pone el proveedor para que cada cambio quepa en
   * una trama de C; sin él, lo de una pestaña va en un cambio, y lo reautorizado en partes de
   * MAX_UNIDADES_REAUTORIZAR.
   */
  maxUnidadesPorCambio: number | undefined;
  private documento: Y.Doc;
  readonly autoridad: Autoridad;
  private id: number;
  /** La época cambió con cambios sin mandar: el identificador nuevo, hasta reautorizarlos. */
  private idPorPoner: number | undefined;
  /** Lo que llegó de MAE desde entonces (para reautorizar sobre todo lo que ya se tiene de otros). */
  private readonly remotosDesdeLaEpoca: Uint8Array[] = [];
  private lector = false;
  private cuerpo: Y.Text;
  private readonly pendientes: Uint8Array[] = [];
  /**
   * El vector de estado del Y.Doc justo antes de cada cambio pendiente (el mismo índice): el base_sv de
   * su firma (ADR-0017, enmienda del 2026-11-21; ADR-036 D1 de MAE, «el estado del autor al
   * escribir»). Un lote firma con el del primero.
   */
  private readonly svAntes: Uint8Array[] = [];
  /** El de la transacción local en curso, hasta su «update». */
  private svDeLaTransaccion: Uint8Array | undefined;
  private bloqueo: NodoBloqueado | undefined;
  private readonly oyentes = new Set<(nuevos: readonly CambioAceptado[]) => void>();
  private readonly alBloquear = new Set<(e: NodoBloqueado) => void>();
  private readonly oyentesModo = new Set<() => void>();
  private readonly oyentesAlDia = new Set<() => void>();
  private readonly oyentesCampos = new Set<() => void>();

  /** `estado`: el estado del nodo (v1, base64) tal como lo da kb/node_fetch. */
  private readonly topeBytes: number;

  /** `topeBytes`: el tope del cuerpo (TOPE_CUERPO_NODO; 0, sin tope). */
  constructor(estado: string, idCliente: number, topeBytes = TOPE_CUERPO_NODO) {
    this.topeBytes = topeBytes;
    this.documento = new Y.Doc();
    aplicarBase64(this.documento, estado);
    // Después de cargar.
    this.documento.clientID = idCliente;
    this.id = idCliente;
    this.cuerpo = cuerpoDe(this.documento);
    this.autoridad = new Autoridad(this.cuerpo.toJSON());
    this.ligar(this.documento);
  }

  /** El Y.Doc del nodo. Tras reautorizar es otro. */
  get doc(): Y.Doc {
    return this.documento;
  }

  /** Los oyentes del Y.Doc del nodo (el anterior, al reautorizar, se destruye: ya no cambia). */
  private ligar(doc: Y.Doc): void {
    doc.on("beforeTransaction", (tr: Y.Transaction) => {
      if (tr.origin === ORIGEN_LOCAL) this.svDeLaTransaccion = Y.encodeStateVector(doc);
    });
    doc.on("update", (update: Uint8Array, origen: unknown) => {
      if (origen !== ORIGEN_LOCAL) return;
      this.pendientes.push(update);
      this.svAntes.push(this.svDeLaTransaccion ?? Y.encodeStateVector(doc));
      this.svDeLaTransaccion = undefined;
    });
    // Solo cambia por aplicarRemoto: si algo falla aquí, Yjs lo relanza desde applyUpdate y
    // aplicarRemoto bloquea el nodo.
    cuerpoDe(doc).observe((evento) => {
      if (evento.transaction.origin === ORIGEN_LOCAL || this.bloqueo) return;
      this.autoridad.externo(deltaAChangeSet(evento.delta, this.autoridad.longitud));
      this.avisar(this.autoridad.desde(this.autoridad.version - 1));
    });
    // Los campos: lo que no es el cuerpo. Lo de las pestañas lo avisa ponerTitulo.
    const cuerpo = cuerpoDe(doc);
    doc.getMap("node").observeDeep((eventos, transaccion) => {
      if (transaccion.origin === ORIGEN_LOCAL || this.bloqueo) return;
      if (eventos.some((e) => e.target !== cuerpo)) this.avisarCampos();
    });
  }

  /** Los campos del nodo, tal como están ahora. */
  get campos(): CamposNodo {
    return leerCampos(this.documento);
  }

  /**
   * Un cambio del título de una pestaña, que lo tenía en `base` y lo quiere en `valor` (ADR-0016): se
   * escribe la diferencia mínima, llevada por encima de lo que cambió desde `base` (lo de otros no se
   * pisa). En una KB org-literal-v1, un título en un nodo sin línea =#+title:= la pone. Como empujar:
   * nada en un nodo parado o de solo lectura; y lo que un fichero org no puede llevar, tampoco
   * (CampoInvalido).
   */
  ponerTitulo(base: string, valor: string): void {
    if (this.bloqueo) throw this.bloqueo;
    if (this.lector)
      throw new NodoSoloLectura("solo lectura: este editor ya no puede cambiar el título");
    let titulo: Y.Text;
    try {
      titulo = tituloDe(this.documento);
    } catch (e) {
      throw new CampoInvalido(textoDeError(e));
    }
    const actual = titulo.toJSON();
    let cambio;
    try {
      cambio = cambioSobre(base, valor, actual);
    } catch (e) {
      throw new CampoInvalido(`el cambio del título no cuadra: ${textoDeError(e)}`);
    }
    if (cambio.empty) return;
    const nuevo = aplicarACadena(actual, cambio);
    validarTitulo(nuevo, this.topeBytes);
    try {
      this.documento.transact(() => {
        aplicarAYText(titulo, cambio);
        marcarLineaDeTitulo(this.documento, nuevo);
      }, ORIGEN_LOCAL);
    } catch (e) {
      const parado = new NodoBloqueado(
        "incoherente",
        `el título no se pudo escribir: ${textoDeError(e)}`,
      );
      this.bloquear(parado);
      throw parado;
    }
    this.avisarCampos();
  }

  /**
   * Un cambio de un conjunto (etiquetas o alias) de una pestaña (ADR-0016): poner `valor` si no está,
   * o quitarlo en todas sus apariciones. En una KB org-literal-v1, poner una etiqueta en un nodo sin
   * línea =#+filetags:= la pone. Como ponerTitulo: nada en un nodo parado o de solo lectura, ni lo que
   * un fichero org no puede llevar (CampoInvalido). Lo que ya está así no escribe nada.
   */
  cambiarConjunto(c: Conjunto, op: "poner" | "quitar", valor: string): void {
    if (this.bloqueo) throw this.bloqueo;
    if (this.lector)
      throw new NodoSoloLectura(`solo lectura: este editor ya no puede cambiar ${c}`);
    if (op === "poner") {
      validarConjunto(c, valor);
      validarTope(valor, this.topeBytes);
    }
    comprobarConjunto(this.documento, c);
    let cambio: boolean;
    try {
      cambio = this.documento.transact(() => {
        const hubo = cambiarConjunto(this.documento, c, op, valor, {
          tope: this.topeBytes,
          estricto: true,
        });
        if (hubo && op === "poner") marcarLineaDeConjunto(this.documento, c);
        return hubo;
      }, ORIGEN_LOCAL);
    } catch (e) {
      // Se dice antes de cambiar nada (ver cambiarConjunto): no es un fallo del nodo.
      if (e instanceof CampoInvalido) throw e;
      const roto = new NodoBloqueado("incoherente", `${c} no se pudo escribir: ${textoDeError(e)}`);
      this.bloquear(roto);
      throw roto;
    }
    if (cambio) this.avisarCampos();
  }

  /**
   * El TODO o la prioridad de una pestaña (ADR-0016): uno de sus valores, o null para quitarlo
   * (borra la clave). Gana la última escritura. Como los demás campos: nada en un nodo parado o de
   * solo lectura, ni lo que no se puede llevar (CampoInvalido; en una KB org-literal-v1, nada).
   */
  ponerMarca(m: Marca, valor: string | null): void {
    if (this.bloqueo) throw this.bloqueo;
    if (this.lector)
      throw new NodoSoloLectura(`solo lectura: este editor ya no puede cambiar ${MARCAS[m]}`);
    validarMarca(this.documento, m, valor);
    let cambio: boolean;
    try {
      cambio = this.documento.transact(() => ponerMarca(this.documento, m, valor), ORIGEN_LOCAL);
    } catch (e) {
      const caido = new NodoBloqueado(
        "incoherente",
        `${m} no se pudo escribir: ${textoDeError(e)}`,
      );
      this.bloquear(caido);
      throw caido;
    }
    if (cambio) this.avisarCampos();
  }

  /**
   * Una propiedad de una pestaña (ADR-0016, enmienda 2), con la clave y el valor como se guardan; null
   * la quita. Gana la última escritura. Como los demás campos: nada en un nodo parado o de solo
   * lectura, ni lo que no se puede llevar (CampoInvalido, antes de tocar el Y.Doc).
   */
  ponerPropiedad(claveDada: string, valorDado: string | null): void {
    if (this.bloqueo) throw this.bloqueo;
    if (this.lector)
      throw new NodoSoloLectura("solo lectura: este editor ya no puede cambiar las propiedades");
    validarPropiedad(this.documento, claveDada, valorDado);
    // Como se guardan, aunque la pestaña ya lo haga: lo que se escribe no depende de ella.
    const clave = claveGuardada(claveDada, esOrgLiteral(this.documento), clavesDe(this.documento));
    const valor = valorDado === null ? null : valorGuardado(valorDado);
    if (valor !== null) validarTope(valor, this.topeBytes);
    let cambio: boolean;
    try {
      cambio = this.documento.transact(
        () => ponerPropiedad(this.documento, clave, valor),
        ORIGEN_LOCAL,
      );
    } catch (e) {
      const caido = new NodoBloqueado(
        "incoherente",
        `la propiedad ${clave} no se pudo escribir: ${textoDeError(e)}`,
      );
      this.bloquear(caido);
      throw caido;
    }
    if (cambio) this.avisarCampos();
  }

  /** Cuando cambian los campos (de una pestaña o de MAE). */
  alCambiarCampos(oyente: () => void): () => void {
    this.oyentesCampos.add(oyente);
    return () => this.oyentesCampos.delete(oyente);
  }

  private avisarCampos(): void {
    for (const o of this.oyentesCampos) {
      try {
        o();
      } catch (e) {
        console.error("un oyente de los campos de un nodo falló:", e);
      }
    }
  }

  get bloqueado(): NodoBloqueado | undefined {
    return this.bloqueo;
  }

  /** El identificador de cliente con que escribe (cambia con la época, ver cambiarIdCliente). */
  get idCliente(): number {
    return this.id;
  }

  get soloLectura(): boolean {
    return this.lector;
  }

  /** Quien edita pasa a lector, o vuelve a poder escribir. Sigue recibiendo cambios. */
  ponerSoloLectura(lector: boolean): void {
    if (lector === this.lector) return;
    this.lector = lector;
    this.avisarModo();
  }

  /** Cuando cambia el modo del nodo: pasa a solo lectura o deja de estarlo, o se para. */
  alCambiarModo(oyente: () => void): () => void {
    this.oyentesModo.add(oyente);
    return () => this.oyentesModo.delete(oyente);
  }

  private avisarModo(): void {
    for (const o of this.oyentesModo) {
      try {
        o();
      } catch (e) {
        console.error("un oyente del modo de un nodo falló:", e);
      }
    }
  }

  /**
   * La época cambió: lo que se escriba desde ahora sale con el identificador nuevo. Si hay cambios sin
   * mandar de la anterior, la valla los rechazaría: quedan por reautorizar (reautorizar, con el estado
   * del servidor), y hasta entonces no sale nada de este nodo. Lo que se siga escribiendo mientras
   * tanto se reautoriza con ellos.
   */
  cambiarIdCliente(nuevo: number): void {
    if (this.pendientes.length > 0 && nuevo !== this.id) {
      this.idPorPoner = nuevo;
      return;
    }
    this.documento.clientID = nuevo;
    this.id = nuevo;
    this.idPorPoner = undefined;
    this.remotosDesdeLaEpoca.length = 0;
  }

  /** Hay cambios sin mandar de una época anterior: hay que reautorizarlos antes de mandar nada. */
  get porReautorizar(): boolean {
    return this.idPorPoner !== undefined;
  }

  /**
   * Con qué época (su identificador) hay que reautorizar, si hay que hacerlo: se lee al pedir el
   * estado, y se le pasa a reautorizar con lo traído.
   */
  get epocaPorReautorizar(): number | undefined {
    return this.idPorPoner;
  }

  /** Lo que tiene ahora, para comprobar el estado que se le pide a MAE a continuación (checkConfirmed). */
  get held(): HeldState {
    return { state: Y.encodeStateAsUpdate(this.documento), unsent: [...this.pendientes] };
  }

  /**
   * Si `estado` (kb/node_fetch, v1 base64), pedido después de tomar `held`, tiene lo que este nodo ya le
   * tenía confirmado a MAE. Si no, el nodo se para con su texto y no sale nada más de él. Uno que no se
   * puede leer lo dice quien lo aplica (reautorizar).
   */
  checkConfirmed(estado: string, held: HeldState): boolean {
    try {
      if (holdsConfirmed(deBase64(estado), held)) return true;
    } catch {
      return true;
    }
    this.detener(
      "restaurado",
      "MAE ya no tiene lo último de esta página: se volvió a una copia anterior",
    );
    return false;
  }

  /**
   * Reaplica lo no enviado con el identificador de la época nueva. `estado` es el del servidor
   * (kb/node_fetch, v1 base64), y `pedidoCon`, lo que decía epocaPorReautorizar al pedirlo. Solo sobre
   * un estado pedido después de ver la época nueva: lo que llegó de MAE entre un estado de antes y la
   * época nueva no estaría ni en él ni en lo guardado desde la época, y lo de la anterior aún se podía
   * aceptar. Si no (`pedidoCon` no es la época por reautorizar), `estado` se aplica como cualquier
   * cambio de MAE y no se reautoriza nada: hay que traerlo otra vez.
   *
   * 1. `estado` llega al Y.Doc de ahora como cualquier cambio de MAE: lo que escribieron otros llega a
   *    las pestañas.
   * 2. Lo no enviado se aplica sobre una copia de lo que ya tiene MAE (`estado` y lo que llegó
   *    después), y se mira qué le hace al texto. Yjs lo une con lo de los demás como a cualquier
   *    edición concurrente (nada se sobrescribe), y lo que MAE ya tenía (una respuesta que se perdió)
   *    no hace nada. MAE no puede aceptar más tarde un cambio de la época anterior (la valla lo
   *    rechaza): lo que no está en `estado` no llegará nunca.
   * 3. Ese cambio del texto se escribe, como operaciones nuevas con el identificador nuevo, en un
   *    Y.Doc nuevo cargado con lo que tiene MAE (el identificador, después de cargar). Es lo
   *    nuevo pendiente.
   *
   * Los campos, igual: lo que dan en la copia se escribe en el Y.Doc nuevo como operaciones nuevas.
   *
   * El texto no cambia (se comprueba): las pestañas no notan nada.
   */
  reautorizar(estado: string, pedidoCon: number | undefined): void {
    const nuevo = this.idPorPoner;
    if (nuevo === undefined || pedidoCon !== nuevo) {
      this.aplicarRemoto(estado);
      return;
    }
    if (this.bloqueo) return;
    let actual: Uint8Array;
    try {
      actual = deBase64(estado);
    } catch (e) {
      this.bloquear(
        new NodoBloqueado(
          "remoto-invalido",
          `el estado de MAE no se pudo leer: ${textoDeError(e)}`,
        ),
      );
      return;
    }
    if (!this.aplicar(actual)) return;
    const servidor = [actual, ...this.remotosDesdeLaEpoca];
    if (this.pendientes.length === 0) {
      // Lo que quedaba ya se confirmó mientras tanto.
      this.cambiarIdCliente(nuevo);
      return;
    }
    let cambios: ChangeSet;
    let nuevoDoc: Y.Doc;
    // Lo que pedía lo pendiente, también en los campos: se iguala después del cuerpo.
    const copia = new Y.Doc();
    try {
      for (const u of servidor) Y.applyUpdate(copia, u, ORIGEN_REMOTO);
      const cuerpoCopia = cuerpoDe(copia);
      let acumulado = ChangeSet.empty(cuerpoCopia.length);
      cuerpoCopia.observe((evento) => {
        acumulado = acumulado.compose(deltaAChangeSet(evento.delta, acumulado.newLength));
      });
      for (const u of this.pendientes) Y.applyUpdate(copia, u, ORIGEN_REMOTO);
      cambios = acumulado;
      nuevoDoc = new Y.Doc();
      for (const u of servidor) Y.applyUpdate(nuevoDoc, u, ORIGEN_REMOTO);
      nuevoDoc.clientID = nuevo;
    } catch (e) {
      copia.destroy();
      this.bloquear(
        new NodoBloqueado("incoherente", `no se pudo reaplicar lo no enviado: ${textoDeError(e)}`),
      );
      return;
    }
    const viejo = this.documento;
    this.documento = nuevoDoc;
    this.cuerpo = cuerpoDe(nuevoDoc);
    this.ligar(nuevoDoc);
    this.pendientes.length = 0;
    this.svAntes.length = 0;
    this.id = nuevo;
    this.idPorPoner = undefined;
    this.remotosDesdeLaEpoca.length = 0;
    viejo.destroy();
    try {
      const partes = Math.min(MAX_UNIDADES_REAUTORIZAR, this.maxUnidadesPorCambio ?? Infinity);
      aplicarAYTextPorPartes(this.cuerpo, cambios, partes, (f) => {
        nuevoDoc.transact(f, ORIGEN_LOCAL);
      });
      nuevoDoc.transact(() => {
        igualarCampos(copia, nuevoDoc);
      }, ORIGEN_LOCAL);
    } catch (e) {
      copia.destroy();
      this.bloquear(
        new NodoBloqueado("incoherente", `no se pudo reaplicar lo no enviado: ${textoDeError(e)}`),
      );
      return;
    }
    copia.destroy();
    this.comprobar();
  }

  /** Si hay cambios de las pestañas sin confirmar por MAE. */
  get hayPendiente(): boolean {
    return this.pendientes.length > 0;
  }

  /** Deja de escribir, por algo de fuera del nodo (el proveedor no puede seguir). */
  detener(motivo: MotivoBloqueo, mensaje: string, motivoSesion?: Motivo): void {
    this.bloquear(new NodoBloqueado(motivo, mensaje, motivoSesion));
  }

  /** Cambios de una pestaña (ver Autoridad.empujar). Se llevan al Y.Doc con el identificador derivado. */
  empujar(version: number, cambios: readonly Update[]): readonly CambioAceptado[] {
    if (this.bloqueo) throw this.bloqueo;
    if (this.lector) throw new NodoSoloLectura("solo lectura: este editor ya no puede escribir");
    // Si algún cambio pasaría del tope, los de delante que caben ya están en la autoridad: se llevan
    // al Y.Doc, pero no se anuncian: quien llama (el SharedWorker) primero rechaza y recarga la
    // pestaña que empujó, y después los anuncia (anunciar). Si no, la pestaña vería confirmados los
    // suyos antes del rechazo y volvería a mandar lo rechazado.
    let nuevos: readonly CambioAceptado[];
    let tope: TopeDelNodo | undefined;
    try {
      nuevos = this.autoridad.empujar(version, cambios, this.topeBytes);
    } catch (e) {
      if (!(e instanceof TopeDelNodo)) throw e;
      nuevos = e.aceptados;
      tope = e;
    }
    if (nuevos.length === 0) {
      if (tope) throw tope;
      return nuevos;
    }
    try {
      const tope = this.maxUnidadesPorCambio;
      if (tope !== undefined && nuevos.some((c) => insertadas(c.changes) > tope)) {
        // Uno que inserta más de lo que cabe en un cambio: en partes, cada una en su transacción.
        for (const c of nuevos) {
          aplicarAYTextPorPartes(this.cuerpo, c.changes, tope, (f) => {
            this.documento.transact(f, ORIGEN_LOCAL);
          });
        }
      } else {
        this.documento.transact(() => {
          for (const c of nuevos) aplicarAYText(this.cuerpo, c.changes);
        }, ORIGEN_LOCAL);
      }
    } catch (e) {
      // La autoridad ya los aceptó: si el Y.Doc no puede, los dos ya no coinciden.
      const bloqueo = new NodoBloqueado(
        "incoherente",
        `el texto de las pestañas y el del Y.Doc no coinciden: ${textoDeError(e)}`,
      );
      this.bloquear(bloqueo);
      throw bloqueo;
    }
    this.comprobar();
    if (tope) throw tope;
    this.avisar(nuevos);
    return nuevos;
  }

  /** Anuncia cambios ya aceptados que empujar no anunció (los de delante de un TopeDelNodo). */
  anunciar(nuevos: readonly CambioAceptado[]): void {
    if (nuevos.length > 0) this.avisar(nuevos);
  }

  /** Un cambio que llega de MAE (sync_update, o el estado al reconectar), en v1 base64. */
  aplicarRemoto(updateBase64: string): void {
    if (this.bloqueo) return;
    let update: Uint8Array;
    try {
      update = deBase64(updateBase64);
    } catch (e) {
      this.bloquear(
        new NodoBloqueado(
          "remoto-invalido",
          `un cambio de MAE no se pudo aplicar: ${textoDeError(e)}`,
        ),
      );
      return;
    }
    if (this.idPorPoner !== undefined) this.remotosDesdeLaEpoca.push(update);
    this.aplicar(update);
  }

  /** Si sigue sin bloquear después. */
  private aplicar(update: Uint8Array): boolean {
    try {
      Y.applyUpdate(this.documento, update, ORIGEN_REMOTO);
    } catch (e) {
      this.bloquear(
        new NodoBloqueado(
          "remoto-invalido",
          `un cambio de MAE no se pudo aplicar: ${textoDeError(e)}`,
        ),
      );
      return false;
    }
    this.comprobar();
    return this.bloqueo === undefined;
  }

  /**
   * Lo siguiente que hay que mandar: los primeros cambios pendientes, unidos, hasta `maxBytes` (al
   * menos uno), y cuántos recoge. Un solo cambio más grande que lo que acepta MAE no se puede mandar
   * nunca: el nodo se para (con el texto en las pestañas) en vez de reintentarlo para siempre.
   */
  pendiente(
    maxBytes = 1024 * 1024,
  ): { update: Uint8Array; cuantos: number; baseSv: Uint8Array } | undefined {
    // Parado, nada sale; con la época anterior, la valla lo rechazaría.
    if (this.bloqueo) return undefined;
    if (this.idPorPoner !== undefined) return undefined;
    const primero = this.pendientes[0];
    if (primero === undefined) return undefined;
    if (primero.length > MAX_UPDATE_MAE) {
      this.bloquear(
        new NodoBloqueado(
          "rechazado",
          `un cambio de ${String(primero.length)} bytes, más de lo que acepta MAE (${String(MAX_UPDATE_MAE)})`,
        ),
      );
      return undefined;
    }
    // Nunca más de lo que acepta MAE, aunque se pida más.
    const tope = Math.min(maxBytes, MAX_UPDATE_MAE);
    let cuantos = 1;
    let bytes = primero.length;
    for (const u of this.pendientes.slice(1)) {
      if (bytes + u.length > tope) break;
      bytes += u.length;
      cuantos++;
    }
    const baseSv = this.svAntes[0];
    if (baseSv === undefined || this.svAntes.length !== this.pendientes.length) {
      this.bloquear(
        new NodoBloqueado(
          "incoherente",
          "lo pendiente y sus vectores de estado no casan: no se firma",
        ),
      );
      return undefined;
    }
    return { update: Y.mergeUpdates(this.pendientes.slice(0, cuantos)), cuantos, baseSv };
  }

  /** MAE confirmó los `cuantos` primeros cambios pendientes. */
  confirmar(cuantos: number): void {
    this.pendientes.splice(0, cuantos);
    this.svAntes.splice(0, cuantos);
    // Lo que quedaba de la época anterior (un lote en vuelo al cambiar) se aceptó: ya no hay nada
    // que reautorizar.
    if (this.pendientes.length === 0 && this.idPorPoner !== undefined) {
      this.cambiarIdCliente(this.idPorPoner);
    }
    if (this.pendientes.length === 0) {
      for (const o of this.oyentesAlDia) {
        try {
          o();
        } catch (e) {
          console.error("un oyente de un nodo al día falló:", e);
        }
      }
    }
  }

  /** Cuando MAE ya tiene todo lo de este nodo (no queda nada pendiente). */
  alQuedarAlDia(oyente: () => void): () => void {
    this.oyentesAlDia.add(oyente);
    return () => this.oyentesAlDia.delete(oyente);
  }

  alCambiar(oyente: (nuevos: readonly CambioAceptado[]) => void): () => void {
    this.oyentes.add(oyente);
    return () => this.oyentes.delete(oyente);
  }

  alBloquearse(oyente: (e: NodoBloqueado) => void): void {
    if (this.bloqueo) oyente(this.bloqueo);
    else this.alBloquear.add(oyente);
  }

  private comprobar(): void {
    if (this.documento.clientID !== this.id) {
      this.bloquear(
        new NodoBloqueado(
          "identidad",
          "otro escribe con esta misma identidad (Yjs cambió el identificador de cliente): este nodo deja de escribir",
        ),
      );
      return;
    }
    if (this.cuerpo.toJSON() !== this.autoridad.texto) {
      this.bloquear(
        new NodoBloqueado("incoherente", "el texto de las pestañas y el del Y.Doc no coinciden"),
      );
    }
  }

  private bloquear(e: NodoBloqueado): void {
    if (this.bloqueo) return;
    this.bloqueo = e;
    for (const o of this.alBloquear) o(e);
    this.alBloquear.clear();
    this.avisarModo();
  }

  /** A cada oyente, aparte: uno que falla no deja sin aviso a los demás (su error se informa). */
  private avisar(nuevos: readonly CambioAceptado[]): void {
    for (const o of this.oyentes) {
      try {
        o(nuevos);
      } catch (e) {
        console.error("un oyente de un nodo falló:", e);
      }
    }
  }
}
