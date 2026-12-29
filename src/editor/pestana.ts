// SPDX-License-Identifier: GPL-3.0-or-later
// Una pestaña frente al SharedWorker (ADR-0004): sin Y.Doc; un EditorState de CodeMirror con collab
// por nodo abierto. Empuja sus cambios con la versión sobre la que los hizo y aplica, en orden, los
// que el SharedWorker acepta (los suyos también). Sin DOM: la vista de verdad (vista.ts) y las pruebas
// le dan un "lienzo" con el estado.
import {
  collab,
  getClientID,
  getSyncedVersion,
  receiveUpdates,
  sendableUpdates,
} from "@codemirror/collab";
import {
  ChangeSet,
  Compartment,
  EditorState,
  type Extension,
  type TransactionSpec,
} from "@codemirror/state";
import {
  aplicarACadena,
  type CamposNodo,
  type Conjunto,
  cambioSobre,
  claveGuardada,
  type Marca,
  type Propiedad,
  valorGuardado,
} from "./campos.ts";

/** Un cambio de la cabecera sin escribir: en un conjunto, o en una marca (TODO o prioridad). */
type Pendiente =
  | { t: "conjunto"; campo: Conjunto; op: "poner" | "quitar"; valor: string }
  | { t: "marca"; campo: Marca; valor: string | null }
  | { t: "propiedad"; clave: string; valor: string | null };
import type {
  CambioSerial,
  DePestana,
  DeTrabajador,
  ModoNodo,
  Motivo,
  NodoDelIndice,
} from "./mensajes.ts";
import { ponerPresencia, presencias, quitarPresencia } from "./presencia-cm.ts";

/** El estado de la sesión como le llega a la pestaña. */
export interface EstadoDePestana {
  estado: string;
  /** Lo que se enseña; lo que se decide, por `motivo`. */
  detalle?: string;
  motivo?: Motivo;
  pendiente?: boolean;
}

/** Una página que no se abrió, con por qué terminó la sesión si fue por eso. */
export class PaginaNoAbierta extends Error {
  readonly motivoSesion: Motivo | undefined;
  constructor(mensaje: string, motivoSesion?: Motivo) {
    super(mensaje);
    this.motivoSesion = motivoSesion;
  }
}

/** Lo que se usa del puerto de la pestaña (un MessagePort). */
/** No se abrió: la página no está en la KB (borrada, en la papelera, o una dirección mal escrita). */
export class PaginaFueraDeKb extends Error {
  override name = "PaginaFueraDeKb";
}

export interface PuertoPestana {
  postMessage(m: DePestana): void;
  addEventListener(tipo: "message", f: (e: { data: unknown }) => void): void;
  start(): void;
}

/** Donde vive el estado: una EditorView, o uno en memoria en las pruebas. */
export interface Lienzo {
  readonly state: EditorState;
  dispatch(...specs: TransactionSpec[]): void;
  setState(estado: EditorState): void;
}

export class NodoEnPestana {
  readonly id: string;
  private readonly enviar: (m: DePestana) => void;
  private readonly idPestana: string;
  private readonly extra: readonly Extension[];
  private readonly soloLectura = new Compartment();
  private lienzo: Lienzo | undefined;
  /** Lo que llega antes de tener lienzo (entre "abierto" y ligar): se aplica al ligar. */
  private readonly antesDeLigar: DeTrabajador[] = [];
  private enVuelo = false;
  /** El último cursor que se mandó (para no mandar el mismo otra vez). */
  private ultimoCursor = "";
  /** El último rechazo por el tope, hasta el "recargar" que lo sigue. */
  private rechazoTope: { mensaje: string; aceptados: number } | undefined;
  /** Un cursor que espera a que se acepte lo de la pestaña (ver trasCursor); si hay que forzarlo. */
  private cursorPendiente: { forzar: boolean } | undefined;
  /** Cuántas veces ha empezado el estado: cada vez, otro clientID de collab (ver estadoInicial). */
  private inicios = 0;
  modo: ModoNodo = { soloLectura: false };
  /** Los campos que dio el SharedWorker la última vez. */
  private camposServidor: CamposNodo = {
    titulo: "",
    etiquetas: [],
    alias: [],
    todo: null,
    prioridad: null,
    orgLiteral: false,
    propiedades: [],
  };
  /** El título en esta pestaña: el del SharedWorker con lo suyo aún sin aceptar. */
  private tituloLocal = "";
  /** El cambio del título en vuelo (uno a la vez; el siguiente sale con su respuesta). */
  private tituloEnVuelo: { base: string; valor: string } | undefined;
  /** Para la vista: el título de la pestaña (titulo) cambió por algo que no escribió ella. */
  alCambiarTitulo: () => void = () => undefined;
  /**
   * Lo suyo en los conjuntos y las marcas aún sin escribir, en orden. El primero está en vuelo si
   * `colaEnVuelo`; si el nodo no acepta, esperan (como el cuerpo y el título).
   */
  private readonly cola: Pendiente[] = [];
  private colaEnVuelo = false;
  /**
   * Un campo se rechazó por el modo: no sale nada más de los campos hasta que llegue un "modo" (si la
   * pestaña aún no lo sabía, lo reenviaría en bucle).
   */
  private esperaModo = false;
  /** Para la vista: las etiquetas, los alias, el TODO o la prioridad de la pestaña cambiaron. */
  alCambiarCabecera: () => void = () => undefined;
  /** El título de la lista de la página no se pudo cambiar (MAE lo negó: su texto), o ya sí (null). */
  alTituloLista: (error: string | null) => void = () => undefined;
  /** Para la vista: el modo cambió o hubo que recargar. */
  alCambiarModo: (m: ModoNodo) => void = () => undefined;
  /** Para la vista: algo que quien edita tiene que saber (lo suyo sin enviar se perdió). */
  alAviso: (mensaje: string) => void = () => undefined;

  constructor(
    id: string,
    enviar: (m: DePestana) => void,
    idPestana: string,
    extra: readonly Extension[],
  ) {
    this.id = id;
    this.enviar = enviar;
    this.idPestana = idPestana;
    this.extra = extra;
  }

  /**
   * El estado con que empieza (o vuelve a empezar, al recargar) el nodo en esta pestaña. Cada vez con
   * otro clientID de collab: collab reconoce lo suyo por el clientID y la posición, y un cambio viejo
   * de esta pestaña aceptado tras recargar se tomaría por la confirmación de uno nuevo.
   */
  estadoInicial(texto: string, version: number): EditorState {
    return EditorState.create({
      doc: texto,
      extensions: [
        // Solo "\n" separa líneas: un "\r" es un carácter más y se guarda tal cual.
        EditorState.lineSeparator.of("\n"),
        collab({ startVersion: version, clientID: `${this.idPestana}.${String(this.inicios++)}` }),
        this.soloLectura.of(EditorState.readOnly.of(this.bloqueado)),
        presencias,
        ...this.extra,
      ],
    });
  }

  /** Los campos al abrir. */
  iniciarCampos(c: CamposNodo): void {
    this.camposServidor = c;
    this.tituloLocal = c.titulo;
  }

  /** El título como lo ve esta pestaña (con lo suyo sin aceptar). */
  get titulo(): string {
    return this.tituloLocal;
  }

  /** Un conjunto como lo ve esta pestaña: el del SharedWorker con lo suyo sin escribir. */
  conjunto(c: Conjunto): string[] {
    let v = [...this.camposServidor[c]];
    for (const p of this.cola) {
      if (p.t !== "conjunto" || p.campo !== c) continue;
      if (p.op === "quitar") v = v.filter((x) => x !== p.valor);
      else if (!v.includes(p.valor)) v.push(p.valor);
    }
    return v;
  }

  /** Una marca como la ve esta pestaña: lo último suyo sin escribir, o la del SharedWorker. */
  marca(m: Marca): string | null {
    let v = this.camposServidor[m];
    for (const p of this.cola) if (p.t === "marca" && p.campo === m) v = p.valor;
    return v;
  }

  /**
   * Las propiedades como las ve esta pestaña: las del SharedWorker con lo suyo sin escribir (una clave
   * nueva, al final).
   */
  propiedades(): Propiedad[] {
    const v = this.camposServidor.propiedades.map((p) => ({ ...p }));
    for (const p of this.cola) {
      if (p.t !== "propiedad") continue;
      const i = v.findIndex((x) => x.clave === p.clave);
      if (p.valor === null) {
        if (i >= 0) v.splice(i, 1);
      } else if (i >= 0) v[i] = { ...v[i], valor: p.valor } as Propiedad;
      else v.push({ clave: p.clave, valor: p.valor, deMae: false });
    }
    return v;
  }

  /**
   * Quien edita pone una propiedad (null: la quita), con la clave y el valor como se guardan: se ve
   * enseguida y sale en orden.
   */
  ponerPropiedad(clave: string, valor: string | null): void {
    this.encolar({
      t: "propiedad",
      clave: claveGuardada(
        clave,
        this.camposServidor.orgLiteral,
        this.propiedades().map((p) => p.clave),
      ),
      valor: valor === null ? null : valorGuardado(valor),
    });
  }

  /** Quien edita pone o quita un valor de un conjunto: se ve enseguida y sale en orden. */
  cambiarConjunto(campo: Conjunto, op: "poner" | "quitar", valor: string): void {
    this.encolar({ t: "conjunto", campo, op, valor });
  }

  /** Quien edita pone una marca (null: la quita): se ve enseguida y sale en orden. */
  ponerMarca(campo: Marca, valor: string | null): void {
    this.encolar({ t: "marca", campo, valor });
  }

  private encolar(p: Pendiente): void {
    this.cola.push(p);
    this.mandarCola();
    this.alCambiarCabecera();
  }

  private mandarCola(): void {
    if (this.esperaModo) return;
    if (this.colaEnVuelo || this.bloqueado) return;
    const p = this.cola[0];
    if (!p) return;
    this.colaEnVuelo = true;
    this.enviar({ ...p, nodo: this.id });
  }

  /** Lo que la cabecera enseña de los conjuntos y las marcas (para saber si cambió). */
  private vistaCabecera(): string {
    return JSON.stringify([
      this.conjunto("etiquetas"),
      this.conjunto("alias"),
      this.marca("todo"),
      this.marca("prioridad"),
      this.camposServidor.orgLiteral,
      this.propiedades(),
    ]);
  }

  /** Los campos tal como los tiene el SharedWorker (lo último que dijo). */
  get campos(): CamposNodo {
    return this.camposServidor;
  }

  /**
   * Quien edita cambió el título de `antes` (lo que la vista enseñaba) a `despues`. Se lleva por
   * encima de lo que haya llegado mientras (una vista que aún no lo enseña, porque se estaba
   * componiendo un carácter) y sale al SharedWorker: uno en vuelo a la vez.
   */
  editarTitulo(antes: string, despues: string): void {
    if (antes === despues) return;
    this.tituloLocal = aplicarACadena(
      this.tituloLocal,
      cambioSobre(antes, despues, this.tituloLocal),
    );
    this.mandarTitulo();
  }

  /** Lo suyo sin escribir sale si no hay otro en vuelo y el nodo acepta (si no, espera, como el cuerpo). */
  private mandarTitulo(): void {
    if (this.esperaModo) return;
    if (this.tituloEnVuelo !== undefined || this.bloqueado) return;
    const base = this.camposServidor.titulo;
    if (this.tituloLocal === base) return;
    this.tituloEnVuelo = { base, valor: this.tituloLocal };
    this.enviar({ t: "titulo", nodo: this.id, base, valor: this.tituloLocal });
  }

  /**
   * Los campos del SharedWorker. La respuesta a lo suyo (`eco`): lo escrito desde entonces se lleva
   * por encima de lo que quedó (con lo de otros), y sale lo siguiente. Si no se escribió porque el
   * nodo no acepta ("modo"), lo suyo se guarda, igual que el cuerpo, y sale cuando acepte; si no se
   * escribirá nunca ("invalido"), se deja. Las dos cosas se dicen. Sin respuesta pendiente, lo suyo
   * que espera se lleva por encima de lo que llega (sin nada suyo, el título es el que llega); con
   * ella, se espera a la respuesta, que ya lo trae.
   */
  private recibirCampos(m: Extract<DeTrabajador, { t: "campos" }>): void {
    const antes = this.tituloLocal;
    const cabeceraAntes = this.vistaCabecera();
    const servidorAntes = this.camposServidor.titulo;
    this.camposServidor = m.campos;
    const servidor = m.campos.titulo;
    const sobre = (base: string) =>
      aplicarACadena(servidor, cambioSobre(base, this.tituloLocal, servidor));
    if (m.eco === "titulo") {
      const enVuelo = this.tituloEnVuelo;
      this.tituloEnVuelo = undefined;
      if (enVuelo === undefined) {
        this.tituloLocal = servidor;
      } else if (m.error === undefined) {
        this.tituloLocal = sobre(enVuelo.valor);
      } else if (m.error.motivo === "modo") {
        this.tituloLocal = sobre(enVuelo.base);
        this.esperaModo = true;
        this.alAviso(`el título se guarda y sale cuando se pueda escribir: ${m.error.mensaje}`);
      } else {
        this.tituloLocal = servidor;
        this.alAviso(`el título no se cambió: ${m.error.mensaje}`);
      }
      this.mandarTitulo();
    } else if (this.tituloEnVuelo === undefined) {
      this.tituloLocal = sobre(servidorAntes);
    }
    if (m.eco === "conjunto" || m.eco === "marca" || m.eco === "propiedad")
      this.respuestaCola(m.error);
    if (this.tituloLocal !== antes) this.alCambiarTitulo();
    if (this.vistaCabecera() !== cabeceraAntes) this.alCambiarCabecera();
  }

  /**
   * La respuesta a lo primero de la cola: escrito, o se deja (no se escribirá nunca), o espera a que
   * el nodo acepte (el modo). Sale lo siguiente.
   */
  private respuestaCola(error: { motivo: "modo" | "invalido"; mensaje: string } | undefined) {
    this.colaEnVuelo = false;
    const p = this.cola[0];
    if (error?.motivo === "modo") {
      this.esperaModo = true;
      this.alAviso(`se guarda y sale cuando se pueda escribir: ${error.mensaje}`);
    } else {
      this.cola.shift();
      if (error && p) {
        const que =
          p.t === "conjunto"
            ? `${p.op} «${p.valor}»`
            : p.t === "marca"
              ? `poner ${p.campo} «${p.valor ?? "nada"}»`
              : `${p.valor === null ? "quitar" : "poner"} la propiedad ${p.clave}`;
        this.alAviso(`no se pudo ${que}: ${error.mensaje}`);
      }
    }
    this.mandarCola();
  }

  private get bloqueado(): boolean {
    return this.modo.soloLectura || this.modo.parado !== undefined;
  }

  ligar(lienzo: Lienzo): void {
    this.lienzo = lienzo;
    for (const m of this.antesDeLigar.splice(0)) this.recibir(m);
  }

  get estado(): EditorState | undefined {
    return this.lienzo?.state;
  }

  /**
   * Tras cada cambio local (la vista lo llama): manda lo que falte. Uno en vuelo a la vez: el
   * siguiente sale cuando llega la confirmación del anterior (lo suyo, en "cambios"), o si se rechaza.
   */
  trasCambio(): void {
    const s = this.lienzo?.state;
    if (!s || this.enVuelo || this.bloqueado) return;
    const enviables = sendableUpdates(s);
    if (enviables.length === 0) return;
    this.enVuelo = true;
    this.enviar({
      t: "empujar",
      nodo: this.id,
      version: getSyncedVersion(s),
      cambios: enviables.map((u) => ({
        changes: u.changes.toJSON() as unknown,
        clientID: u.clientID,
      })),
    });
  }

  /**
   * Dónde está el cursor (la vista lo llama si cambia con el foco, o al ganarlo): al SharedWorker, en
   * posiciones del texto confirmado, con su versión. Con algo de la pestaña aún sin aceptar, espera a
   * que se acepte (lo hace el SharedWorker, enseguida): llevar el cursor hacia atrás por encima de lo
   * suyo y luego hacia delante lo dejaría *antes* de lo que acaba de escribir (en el punto de una
   * inserción, antes y después son la misma posición). El mismo de antes no sale otra vez, salvo con
   * `forzar` (al ganar el foco: entretanto pudo mandar otra pestaña).
   */
  trasCursor(forzar = false): void {
    const s = this.lienzo?.state;
    if (!s) return;
    if (sendableUpdates(s).length > 0) {
      this.cursorPendiente = { forzar: forzar || (this.cursorPendiente?.forzar ?? false) };
      return;
    }
    this.cursorPendiente = undefined;
    const { anchor, head } = s.selection.main;
    const version = getSyncedVersion(s);
    const clave = `${String(version)}:${String(anchor)}:${String(head)}`;
    if (clave === this.ultimoCursor && !forzar) return;
    this.ultimoCursor = clave;
    this.enviar({ t: "cursor", nodo: this.id, version, anchor, head });
  }

  /** La pestaña pierde el foco o deja de verse: un cursor que esperaba ya no sale. */
  sinFoco(): void {
    this.cursorPendiente = undefined;
  }

  /** Pide al SharedWorker el texto entero otra vez (algo no cuadra). */
  pedirRecarga(): void {
    this.enviar({ t: "traer", nodo: this.id, version: -1 });
  }

  recibir(m: DeTrabajador): void {
    // Los campos no dependen del texto: no esperan al lienzo.
    if (m.t === "campos") {
      this.recibirCampos(m);
      return;
    }
    if (m.t === "titulo-lista") {
      this.alTituloLista(m.error);
      return;
    }
    const lienzo = this.lienzo;
    if (!lienzo) {
      this.antesDeLigar.push(m);
      return;
    }
    switch (m.t) {
      case "cambios": {
        const sinc = getSyncedVersion(lienzo.state);
        if (m.desde > sinc) {
          // Falta algo entre lo que tiene y lo que llega: que se lo manden desde lo que tiene.
          this.enviar({ t: "traer", nodo: this.id, version: sinc });
          return;
        }
        const nuevos = m.cambios.slice(sinc - m.desde);
        if (nuevos.length > 0) {
          const mio = getClientID(lienzo.state);
          lienzo.dispatch(receiveUpdates(lienzo.state, nuevos.map(deSerial)));
          this.enviar({ t: "visto", nodo: this.id, version: getSyncedVersion(lienzo.state) });
          // Lo suyo aceptado: puede salir lo siguiente.
          if (nuevos.some((c) => c.clientID === mio)) this.enVuelo = false;
        }
        this.trasCambio();
        // Un cursor que esperaba a que se aceptara lo suyo (sinFoco lo quita si pierde el foco).
        if (this.cursorPendiente) this.trasCursor(this.cursorPendiente.forzar);
        return;
      }
      case "recargar": {
        const tope = this.rechazoTope;
        this.rechazoTope = undefined;
        // Tras el tope, los primeros de lo suyo sin confirmar se aceptaron (y están en el texto
        // nuevo); el resto se pierde.
        const perdidos = sendableUpdates(lienzo.state).slice(tope?.aceptados ?? 0);
        this.enVuelo = false;
        this.cursorPendiente = undefined;
        // El cursor se queda donde estaba (dentro del texto nuevo) y a la vista: un empujón rechazado
        // (el tope) no debe mandar a quien escribe al principio del documento. (El deshacer empieza
        // de cero: es otro estado.) No hace falta decírselo a los demás: el cursor que tienen es el
        // del texto confirmado (con algo sin aceptar no sale), y el SharedWorker lo mueve con él.
        // Se lleva hacia atrás por encima de lo que se pierde (no de lo que se aceptó: queda detrás
        // de eso; y detrás de lo borrado que vuelve, donde estaba antes de borrarlo con la tecla de
        // retroceso), y queda en el texto nuevo. Si la pestaña se había quedado atrás (se recarga porque
        // le faltaba algo), su texto no es el nuevo: se ajusta a su largo y a no quedar entre las
        // dos mitades de un par sustituto.
        const atras = compuestos(perdidos);
        const { anchor, head } = lienzo.state.selection.main;
        lienzo.setState(this.estadoInicial(m.texto, m.version));
        const doc = lienzo.state.doc;
        const poner = (pos: number) => {
          const p = Math.min(atras ? atras.invertedDesc.mapPos(pos, 1) : pos, doc.length);
          const par = p > 0 && p < doc.length ? doc.sliceString(p - 1, p + 1) : "";
          const alta = par.charCodeAt(0);
          const baja = par.charCodeAt(1);
          return alta >= 0xd800 && alta <= 0xdbff && baja >= 0xdc00 && baja <= 0xdfff ? p - 1 : p;
        };
        lienzo.dispatch({
          selection: { anchor: poner(anchor), head: poner(head) },
          scrollIntoView: true,
        });
        this.alCambiarModo(this.modo);
        if (perdidos.length > 0) {
          this.alAviso(
            `el texto se volvió a cargar: ${String(perdidos.length)} cambio(s) sin aceptar se perdieron` +
              (tope ? ` (${tope.mensaje})` : ""),
          );
        }
        return;
      }
      case "modo":
        this.modo = m.modo;
        this.esperaModo = false;
        lienzo.dispatch({
          effects: this.soloLectura.reconfigure(EditorState.readOnly.of(this.bloqueado)),
        });
        this.alCambiarModo(this.modo);
        if (!this.bloqueado) {
          this.trasCambio();
          this.mandarTitulo();
          this.mandarCola();
        }
        return;
      case "presencia": {
        // En posiciones del texto de esa versión: si la pestaña no está en ella, se deja pasar (no
        // pasa en el camino normal: el puerto lleva los mensajes en orden, y los cambios de esa
        // versión llegan antes). Si está, se llevan por encima de lo suyo sin aceptar.
        if (getSyncedVersion(lienzo.state) !== m.version) return;
        const adelante = compuestos(sendableUpdates(lienzo.state));
        const llevar = (p: number) => (adelante ? adelante.mapPos(p) : p);
        lienzo.dispatch({
          effects: ponerPresencia.of({
            quien: m.quien,
            nombre: m.nombre,
            anchor: llevar(m.anchor),
            head: llevar(m.head),
          }),
        });
        return;
      }
      case "presencia-fuera":
        lienzo.dispatch({ effects: quitarPresencia.of(m.quien) });
        return;
      case "rechazado":
        // "modo": lo suyo se queda y sale cuando el nodo vuelva a aceptar (ver "modo"). "invalido" y
        // "tope": detrás llega "recargar", que lo dice (con el motivo, si es el tope).
        this.enVuelo = false;
        if (m.motivo === "tope") this.rechazoTope = { mensaje: m.mensaje, aceptados: m.aceptados };
        return;
      default:
        return;
    }
  }

  get clientID(): string | undefined {
    return this.lienzo ? getClientID(this.lienzo.state) : undefined;
  }
}

/** Unos cambios seguidos, en uno (ninguno: undefined). */
function compuestos(cambios: readonly { changes: ChangeSet }[]): ChangeSet | undefined {
  let c: ChangeSet | undefined;
  for (const u of cambios) c = c ? c.compose(u.changes) : u.changes;
  return c;
}

function deSerial(c: CambioSerial): { changes: ChangeSet; clientID: string } {
  return { changes: ChangeSet.fromJSON(c.changes), clientID: c.clientID };
}

/** Una lectura que el demonio (o el SharedWorker) no dio: su texto y, si MAE lo da, su kind. */
export class ErrorDeLectura extends Error {
  override name = "ErrorDeLectura";
  readonly kind: string | undefined;
  constructor(mensaje: string, kind?: string) {
    super(mensaje);
    this.kind = kind;
  }
}

export class ClientePestana {
  /** Las lecturas («leer») que esperan su «leido», por su id. */
  private readonly lecturas = new Map<
    number,
    { ok: (r: unknown) => void; mal: (e: Error) => void }
  >();
  private siguienteLectura = 1;
  /**
   * Una lectura del demonio por la sesión del SharedWorker (mensajes.ts, LECTURAS_POR_SESION): el
   * historial de una página. Siempre de la KB de la sesión.
   */
  leer(metodo: string, params: Record<string, unknown>): Promise<unknown> {
    const id = this.siguienteLectura++;
    return new Promise((ok, mal) => {
      this.lecturas.set(id, { ok, mal });
      this.puerto.postMessage({ t: "leer", id, metodo, params });
    });
  }

  /** Una operación de página en el SharedWorker (mensajes.ts, «pagina»); su respuesta, por «leido». */
  private pagina(
    m:
      | { accion: "crear"; titulo: string }
      | { accion: "renombrar"; nodo: string; titulo: string }
      | { accion: "borrar"; nodo: string },
  ): Promise<{ nodo: string }> {
    const id = this.siguienteLectura++;
    return new Promise((ok, mal) => {
      this.lecturas.set(id, {
        ok: (r) => {
          ok(r as { nodo: string });
        },
        mal,
      });
      this.puerto.postMessage({ t: "pagina", id, ...m });
    });
  }

  /**
   * Restaura la versión `seq` de una página, vista con `baseSeq` la última: firmado por el SharedWorker
   * con la clave abierta. Devuelve el registro de la versión nueva (kind "rollback").
   */
  restoreVersion(node: string, seq: number, baseSeq: number): Promise<unknown> {
    const id = this.siguienteLectura++;
    return new Promise((ok, mal) => {
      this.lecturas.set(id, { ok, mal });
      this.puerto.postMessage({ t: "restore", id, node, seq, baseSeq });
    });
  }

  /** Crea una página con su título; devuelve su id. */
  async crearPagina(titulo: string): Promise<string> {
    return (await this.pagina({ accion: "crear", titulo })).nodo;
  }

  /** Pone en la lista el título nuevo de una página (el del contenido ya cambió). */
  async renombrarEnLista(nodo: string, titulo: string): Promise<void> {
    await this.pagina({ accion: "renombrar", nodo, titulo });
  }

  /** Quita una página de la KB. */
  async borrarPagina(nodo: string): Promise<void> {
    await this.pagina({ accion: "borrar", nodo });
  }

  private readonly puerto: PuertoPestana;
  private readonly nodos = new Map<string, NodoEnPestana>();
  private readonly esperando = new Map<
    string,
    {
      ok: (r: { texto: string; version: number; modo: ModoNodo; campos: CamposNodo }) => void;
      mal: (e: Error) => void;
    }
  >();
  readonly idPestana: string;
  estado: EstadoDePestana = { estado: "conectando" };
  alCambiarEstado: (e: EstadoDePestana) => void = () => undefined;
  /** Los nodos de la KB, si se pidió el índice (pedirIndice): ahora y cada vez que cambien. */
  alIndice: (nodos: NodoDelIndice[]) => void = () => undefined;
  /** La lista de nodos no llega: por qué (undefined: vuelve a llegar). Solo tras pedirIndice. */
  alFallarIndice: (motivo: string | undefined) => void = () => undefined;

  constructor(
    puerto: PuertoPestana,
    config: { editor: string; kb: string; url: string },
    idPestana = `p-${Math.random().toString(36).slice(2, 10)}`,
  ) {
    this.puerto = puerto;
    this.idPestana = idPestana;
    puerto.addEventListener("message", (e) => {
      const m = e.data as DeTrabajador;
      try {
        this.recibir(m);
      } catch (error) {
        // Algo que no se pudo aplicar (un cambio que no cuadra con el texto): mejor el texto entero
        // otra vez que una pestaña que ya no coincide con nadie.
        console.error("la pestaña no pudo aplicar un mensaje:", error);
        if ("nodo" in m) {
          const nodo = this.nodos.get(m.nodo);
          nodo?.alAviso(`algo no cuadró y se vuelve a cargar el texto: ${String(error)}`);
          nodo?.pedirRecarga();
        }
      }
    });
    puerto.start();
    puerto.postMessage({ t: "hola", ...config });
  }

  private recibir(m: DeTrabajador): void {
    if (m.t === "estado") {
      this.estado = {
        estado: m.estado,
        ...(m.detalle === undefined ? {} : { detalle: m.detalle }),
        ...(m.motivo === undefined ? {} : { motivo: m.motivo }),
        ...(m.pendiente === undefined ? {} : { pendiente: m.pendiente }),
      };
      this.alCambiarEstado(this.estado);
      return;
    }
    if (m.t === "indice") {
      this.alIndice(m.nodos);
      return;
    }
    if (m.t === "indice-fallo") {
      this.alFallarIndice(m.motivo);
      return;
    }
    if (m.t === "leido") {
      const w = this.lecturas.get(m.id);
      this.lecturas.delete(m.id);
      if ("error" in m) w?.mal(new ErrorDeLectura(m.error, m.kind));
      else w?.ok(m.resultado);
      return;
    }
    if (m.t === "abierto" || m.t === "no-abierto") {
      const w = this.esperando.get(m.nodo);
      this.esperando.delete(m.nodo);
      if (m.t === "abierto")
        w?.ok({ texto: m.texto, version: m.version, modo: m.modo, campos: m.campos });
      else
        w?.mal(
          m.motivo === "retirado"
            ? new PaginaFueraDeKb(m.mensaje)
            : new PaginaNoAbierta(m.mensaje, m.motivoSesion),
        );
      return;
    }
    this.nodos.get(m.nodo)?.recibir(m);
  }

  /**
   * Abre un nodo: lo pide al SharedWorker y devuelve su controlador con el estado inicial, para que
   * la vista lo pinte (o la prueba lo guarde) y lo ligue con `ligar`.
   */
  async abrir(
    id: string,
    extra: readonly Extension[] = [],
  ): Promise<{ nodo: NodoEnPestana; estado: EditorState }> {
    if (this.esperando.has(id) || this.nodos.has(id)) {
      throw new Error(`el nodo ${id} ya está abierto (o abriéndose) en esta pestaña`);
    }
    const r = await new Promise<{
      texto: string;
      version: number;
      modo: ModoNodo;
      campos: CamposNodo;
    }>((ok, mal) => {
      this.esperando.set(id, { ok, mal });
      this.puerto.postMessage({ t: "abrir", nodo: id });
    });
    const nodo = new NodoEnPestana(
      id,
      (m) => {
        this.puerto.postMessage(m);
      },
      this.idPestana,
      extra,
    );
    nodo.modo = r.modo;
    nodo.iniciarCampos(r.campos);
    this.nodos.set(id, nodo);
    return { nodo, estado: nodo.estadoInicial(r.texto, r.version) };
  }

  cerrar(id: string): void {
    this.nodos.delete(id);
    this.puerto.postMessage({ t: "cerrar", nodo: id });
  }

  /** Asks again to join a KB that answered not_member (no-access.ts). */
  retryAccess(): void {
    this.puerto.postMessage({ t: "retry-access" });
  }

  /** Pide la lista de nodos de la KB: llega a alIndice ahora (si se sabe) y cada vez que cambie. */
  pedirIndice(): void {
    this.puerto.postMessage({ t: "indice" });
  }

  /** La página no se ve: su cursor deja de anunciarse (vuelve al ganar el foco). */
  oculta(): void {
    for (const n of this.nodos.values()) n.sinFoco();
    this.puerto.postMessage({ t: "oculta" });
  }

  adios(): void {
    this.puerto.postMessage({ t: "adios" });
  }
}
