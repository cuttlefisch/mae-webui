// SPDX-License-Identifier: GPL-3.0-or-later
// El SharedWorker por dentro (ADR-0004): un proveedor MAE para todo el navegador y un puerto por
// pestaña. Las pestañas no tienen Y.Doc: abren un nodo (reciben su texto y su versión), empujan sus
// cambios con la versión sobre la que los hicieron, y reciben, en orden, todos los cambios aceptados
// de ese nodo (los suyos también: collab los reconoce por su clientID). Lo que ya ha visto toda
// pestaña con el nodo abierto se olvida (Autoridad.recortar).
//
// La presencia: el cursor de la pestaña con el foco sale a MAE (una sesión por navegador, un
// cursor), a lo más 20 veces por segundo y otra vez cada pocos segundos aunque no se mueva (MAE da a
// alguien por ido a los 30 s sin noticias); el de los demás llega a cada pestaña con el nodo abierto
// y se quita si deja de llegar.
//
// Sin DOM: lo prueban las pruebas de Node con MessageChannel y el demonio de mentira.
import { ChangeSet } from "@codemirror/state";
import type { Autoridad } from "./autoridad.ts";
import { CampoInvalido } from "./campos.ts";
import type { CambioSerial, DePestana, DeTrabajador, ModoNodo, Motivo } from "./mensajes.ts";
import { KIND_CLAVE_CERRADA } from "./mensajes.ts";
import { TopeDelNodo } from "./autoridad.ts";
import { isNoAccess } from "./no-access.ts";
import { NodoBloqueado, type NodoCompartido, NodoSoloLectura } from "./nodo.ts";
import { aFilaColumna, dePosicionMae, type FilaColumna, type PresenciaMae } from "./presencia.ts";
import {
  ErrorMae,
  type NodoDeLaKb,
  type ProveedorMae,
  SesionTerminada,
  SinConexion,
  SinClaveAbierta,
  SinRespuesta,
} from "./proveedor.ts";

/** Los tiempos de la presencia, en milisegundos (las pruebas los acortan). */
export interface TiemposPresencia {
  /** Lo menos entre dos avisos del cursor a MAE (ver TIEMPOS_PRESENCIA). */
  minimo: number;
  /** Cada cuánto se repite el cursor aunque no se mueva (MAE da a alguien por ido a los 30 s). */
  repetir: number;
  /** Cuánto se enseña el cursor de otro sin noticias suyas. */
  caducidad: number;
}

/**
 * El suelo de MAE para la presencia de y-protocols (AWARENESS_MIN_INTERVAL, MAE 0.14.151): de una
 * sesión y un documento, lo que llega antes de 50 ms del anterior se acepta y se tira.
 */
export const SUELO_PRESENCIA_MAE = 50;

/**
 * Los tiempos de omisión. El mínimo, con margen sobre el suelo de MAE: dos avisos que salen a 50 ms
 * pueden llegar más juntos (uno se retrasa detrás de una trama grande), y MAE tiraría el segundo, que
 * es el bueno; los demás verían un cursor viejo hasta la siguiente repetición.
 */
export const TIEMPOS_PRESENCIA: TiemposPresencia = {
  minimo: 75,
  repetir: 10_000,
  caducidad: 30_000,
};
const TIEMPOS = TIEMPOS_PRESENCIA;

/**
 * Lo que dijo otro, puesto en el texto de un nodo cuando llegó, y movido con lo aceptado desde
 * entonces (ver suscribir): no depende de versiones que se olvidan.
 */
interface Llegada {
  id: string;
  p: PresenciaMae;
  en: { nodo: NodoCompartido; anchor: number; head: number } | undefined;
}

interface Presente {
  p: PresenciaMae;
  /** Dónde está, en el texto de ahora de `nodo` (se mueve con lo aceptado: ver suscribir). */
  en: { nodo: NodoCompartido; anchor: number; head: number } | undefined;
  fin: ReturnType<typeof setTimeout>;
}

/**
 * La fila y columna de MAE de otro, en posiciones de un texto. Con selección, el ancla es el extremo
 * que no es el cursor (MAE da la selección ordenada y el cursor aparte).
 */
function posicionar(texto: string, p: PresenciaMae): { anchor: number; head: number } {
  const head = dePosicionMae(texto, p.cursor);
  let anchor = head;
  if (p.seleccion) {
    const desde = dePosicionMae(texto, p.seleccion[0]);
    const hasta = dePosicionMae(texto, p.seleccion[1]);
    anchor = head === desde ? hasta : desde;
  }
  return { anchor, head };
}

/** Una posición de la versión `version` llevada a la de ahora; si ya no se puede, nada. */
function aAhora(a: Autoridad, version: number, pos: number): number | undefined {
  if (version < a.versionMinima || version > a.version) return undefined;
  let p = pos;
  for (const c of a.desde(version)) {
    if (p > c.changes.length) return undefined;
    p = c.changes.mapPos(p);
  }
  return p >= 0 && p <= a.longitud ? p : undefined;
}

/** Lo que el despacho usa de un MessagePort. */
export interface Puerto {
  postMessage(m: DeTrabajador): void;
  addEventListener(tipo: "message", f: (e: { data: unknown }) => void): void;
  start(): void;
  close(): void;
}

export interface Configuracion {
  editor: string;
  kb: string;
  url: string;
}

interface Pestana {
  puerto: Puerto;
  /** Si se la rechazó al saludar (otro editor, KB o ruta de C): no se le atiende nada más. */
  rechazada?: string;
  /** Nodos que pidió abrir y aún no tiene (si los cierra antes, no se le dan). */
  abriendo: Set<string>;
  /** Nodo abierto → el objeto del nodo y la versión hasta la que la pestaña lo tiene. */
  nodos: Map<string, { nodo: NodoCompartido; version: number }>;
  /** Si pidió el índice (la lista de nodos de la KB): se le manda cada vez que cambia. */
  indice?: boolean;
}

function modoDe(n: NodoCompartido): ModoNodo {
  const parado = n.bloqueado;
  return {
    soloLectura: n.soloLectura,
    ...(parado
      ? {
          parado: {
            motivo: parado.motivo,
            mensaje: parado.message,
            ...(parado.motivoSesion === undefined ? {} : { motivoSesion: parado.motivoSesion }),
          },
        }
      : {}),
  };
}

/** Cuánto se espera sin cambios en el título antes de ponerlo en la lista (ms). */
export const ESPERA_TITULO_LISTA_MS = 1500;

export class Despachador {
  private readonly crear: (c: Configuracion) => ProveedorMae;
  private config: Configuracion | undefined;
  private proveedor: ProveedorMae | undefined;
  /** Las páginas cuyo título de la lista tiene que seguir al del contenido (con su temporizador). */
  private readonly titulosPorListar = new Map<string, ReturnType<typeof setTimeout>>();
  private estado: { estado: string; detalle?: string; motivo?: Motivo } = { estado: "conectando" };
  private readonly pestanas = new Set<Pestana>();
  /** Los nodos de la KB, lo último que dijo la colección (para el índice). */
  private listaNodos: readonly NodoDeLaKb[] | undefined;
  /** Por qué no llega la lista de nodos ahora (proveedor.alFallarLista), si no llega. */
  private falloLista: string | undefined;
  /** Cada objeto de nodo, suscrito una vez (un nodo quitado y vuelto a abrir es otro objeto). */
  private readonly suscritos = new WeakSet<NodoCompartido>();
  /** La pestaña cuyo cambio de un campo se está escribiendo (su respuesta lleva los campos). */
  private pidiendoCampo: Pestana | undefined;
  private readonly maxCambios: number;
  private readonly tiempos: TiemposPresencia;
  /**
   * El cursor de este navegador: uno (una sesión con MAE), el de la última pestaña con el foco, en
   * posiciones del texto de ahora de su nodo (se mueve con cada cambio aceptado: ver suscribir).
   */
  private miCursor:
    | { pestana: Pestana; id: string; nodo: NodoCompartido; anchor: number; head: number }
    | undefined;
  private ultimoAviso = -Infinity;
  private ultimoEnviado = "";
  private avisoPendiente: ReturnType<typeof setTimeout> | undefined;
  /** El cursor no salió porque MAE aún no tenía todo lo del nodo: sale cuando lo tenga. */
  private esperandoAlDia = false;
  private repetidor: ReturnType<typeof setInterval> | undefined;
  /**
   * Por nodo, los demás que se ven en él: su sesión → lo último que dijeron, en posiciones del texto
   * de ahora de `nodo` (se mueven con cada cambio aceptado, como el cursor propio), y cuándo se van.
   */
  private readonly presentes = new Map<string, Map<number, Presente>>();
  /**
   * Lo que llega de cada otro (nodo y sesión), a lo más una vez por `minimo`: lo último gana. Ya en
   * posiciones, que se mueven con lo aceptado mientras espera.
   */
  private readonly entrantes = new Map<
    string,
    {
      ultima: number;
      pendiente: Llegada | undefined;
      t: ReturnType<typeof setTimeout> | undefined;
    }
  >();

  /**
   * `maxCambios`: lo más que se guarda de un nodo para poner al día a sus pestañas. Una pestaña que se
   * cerró sin decirlo (se colgó o la mató el navegador) dejaría de avanzar y el registro crecería sin
   * fin: pasado el tope se recorta igual, y una pestaña así de atrás recarga.
   */
  constructor(
    crearProveedor: (c: Configuracion) => ProveedorMae,
    maxCambios = 10_000,
    tiempos: Partial<TiemposPresencia> = {},
  ) {
    this.crear = crearProveedor;
    this.maxCambios = maxCambios;
    this.tiempos = { ...TIEMPOS, ...tiempos };
  }

  /** Una edición de una pestaña (cuenta para la inactividad de la clave: llavero.ts). */
  alEditar: () => void = () => undefined;
  /** Lo último que se dijo a las pestañas de si hay cambios sin mandar. */
  private ultimoPendiente: boolean | undefined;

  /** El estado, con si hay cambios sin mandar, a cada pestaña (las rechazadas, no). */
  private difundirEstado(): void {
    const pendiente = this.hayPendiente;
    this.ultimoPendiente = pendiente;
    for (const q of this.pestanas) {
      if (q.rechazada === undefined) this.enviar(q, { t: "estado", ...this.estado, pendiente });
    }
  }

  /** Tras una edición: si cambió si hay algo sin mandar (sin conexión no cambia el estado), se dice. */
  private quizaPendiente(): void {
    if (this.hayPendiente !== this.ultimoPendiente) this.difundirEstado();
  }

  /** La KB de este SharedWorker (la de la primera pestaña), si ya se sabe. */
  get kb(): string | undefined {
    return this.config?.kb;
  }

  /** El principal de la sesión con el demonio (session/hello), si ya se conectó. */
  get principal(): string | undefined {
    return this.proveedor?.principal;
  }

  /** Lo que esperaba la clave sale ya (ProveedorMae.mandarPendientes). */
  mandarPendientes(): void {
    this.proveedor?.mandarPendientes();
    // Los títulos de la lista que esperaban la clave, también.
    for (const nodo of this.titulosPorListar.keys()) this.listarTituloLuego(nodo, 0);
  }

  /**
   * El título con que se lista una página sigue al de su contenido (ADR-036, enmienda 2, de MAE: la
   * lista no lo sigue sola). Tras ESPERA_TITULO_LISTA_MS sin que quien edita lo cambie, se manda el
   * de ahora (un alta del mismo id); si no se puede (sin la clave abierta, sin conexión), se queda
   * pendiente y sale con lo demás (mandarPendientes).
   */
  private listarTituloLuego(nodo: string, espera = ESPERA_TITULO_LISTA_MS): void {
    this.olvidarTituloPorListar(nodo);
    this.titulosPorListar.set(
      nodo,
      setTimeout(() => {
        const prov = this.proveedor;
        if (!prov) return;
        const titulo = this.nodoAbierto(nodo)?.campos.titulo;
        // Ya no está abierta en ninguna pestaña: no se sabe su título; se lista la próxima vez que se
        // cambie (no se queda pendiente para siempre).
        if (titulo === undefined) {
          this.titulosPorListar.delete(nodo);
          return;
        }
        prov.renombrarEnLista(nodo, titulo).then(
          () => {
            this.titulosPorListar.delete(nodo);
            this.avisarTituloLista(nodo, null);
          },
          (e: unknown) => {
            // Sin la clave abierta o sin conexión, espera (sale con mandarPendientes). Una negativa de
            // MAE no se reintenta: se dice en la página.
            if (!(e instanceof ErrorMae)) return;
            this.titulosPorListar.delete(nodo);
            this.avisarTituloLista(nodo, e.message);
          },
        );
      }, espera),
    );
  }

  /** El título que esperaba para la lista de `nodo`, olvidado (borrada la página, o uno nuevo). */
  private olvidarTituloPorListar(nodo: string): void {
    const t = this.titulosPorListar.get(nodo);
    if (t !== undefined) clearTimeout(t);
    this.titulosPorListar.delete(nodo);
  }

  /** A las pestañas con `nodo` abierto: si el título de la lista no se pudo cambiar (null: ya sí). */
  private avisarTituloLista(nodo: string, error: string | null): void {
    for (const q of this.pestanas)
      if (q.nodos.has(nodo)) this.enviar(q, { t: "titulo-lista", nodo, error });
  }

  /** Si hay cambios sin mandar en la KB de este SharedWorker (ProveedorMae.hayPendiente). */
  get hayPendiente(): boolean {
    return this.proveedor?.hayPendiente ?? false;
  }

  /** Crea el proveedor de `config` y lo escucha; lo que diga uno que ya no es el de ahora, no cuenta. */
  private montarProveedor(config: Configuracion): void {
    const prov = this.crear(config);
    this.proveedor = prov;
    prov.alCambiarNodos((nodos) => {
      if (this.proveedor !== prov) return;
      this.listaNodos = nodos;
      for (const q of this.pestanas) if (q.indice) this.enviarIndice(q);
    });
    prov.alFallarLista((motivo) => {
      if (this.proveedor !== prov) return;
      this.falloLista = motivo;
      for (const q of this.pestanas)
        if (q.indice)
          this.enviar(q, { t: "indice-fallo", ...(motivo === undefined ? {} : { motivo }) });
    });
    prov.alPresencia((nodo, p) => {
      if (this.proveedor !== prov) return;
      this.presenciaDeOtro(nodo, p);
    });
    // El nodo del cursor vuelve a poder anunciar (una conexión nueva, o traído tras fallar):
    // lo de antes se mandó por otra sesión o no salió, así que otra vez, sin esperar a la
    // repetición.
    prov.alNodoListo((nodo) => {
      if (this.proveedor !== prov) return;
      if (this.miCursor?.id !== nodo) return;
      this.ultimoEnviado = "";
      this.programarAviso();
    });
    prov.alCambiarEstado((estado, detalle, motivo) => {
      if (this.proveedor !== prov) return;
      // Sin conexión no se sabe quién sigue: fuera los cursores de los demás (vuelven con la
      // conexión, en su siguiente aviso).
      if (estado === "sin-conexion" || estado === "bloqueado" || estado === "cerrado") {
        this.quitarPresentes();
      }
      // La sesión terminó: la lista de nodos ya no es de fiar (no se le da a quien la pida).
      if (estado === "bloqueado" || estado === "cerrado") this.listaNodos = undefined;

      // Volver es llegar a en línea desde sin conexión (o conectando), no desde sincronizando
      // (que va y viene al editar: no se adelanta la pausa del título).
      const antes = this.estado.estado;
      const volvio = estado === "en-linea" && (antes === "sin-conexion" || antes === "conectando");
      this.estado = {
        estado,
        ...(detalle === undefined ? {} : { detalle }),
        ...(motivo === undefined ? {} : { motivo }),
      };
      this.difundirEstado();
      // Con la conexión de vuelta, los títulos de la lista que no pudieron salir (una petición
      // que falló sin conexión) salen ya: si no, en una KB sin clave esperaban a otro cambio
      // del título (y el índice no seguía al título).
      if (volvio) for (const n of [...this.titulosPorListar.keys()]) this.listarTituloLuego(n, 0);
    });
  }

  /**
   * Tras vincular la clave a la cuenta, o al llegar el alta en la KB (la página de la clave): si la
   * sesión terminó por eso (ProveedorMae.reanudable: sin clave vinculada, o aún sin ser miembro), otro
   * proveedor vuelve a conectar, y las pestañas lo saben por su estado. Con algo sin mandar, nunca:
   * se perdería. Da si reconectó.
   */
  reconectar(): boolean {
    return this.intentarReconectar() === "si";
  }

  /**
   * Como reconectar, diciendo por qué no: «no» (no hay sesión que reanudar, o aún no terminó) o
   * «algo-abierto». Con algo sin mandar, o con una página abierta en alguna pestaña, nunca: lo que una
   * pestaña guarda sin que este SharedWorker lo sepa (un cambio rechazado al pararse la sesión) se
   * perdería al montar la vista otra vez. Tras 4410 (la clave revocada) la sesión puede pararse a
   * mitad de escribir.
   */
  intentarReconectar(): ResultadoReconexion {
    const viejo = this.proveedor;
    if (this.config === undefined || viejo === undefined || !viejo.reanudable) return "no";
    if (
      viejo.hayPendiente ||
      [...this.pestanas].some((q) => q.nodos.size > 0 || q.abriendo.size > 0)
    )
      return "algo-abierto";
    // Lo del proveedor de antes ya no vale: sus nodos (parados), su lista y por qué no llegaba.
    this.listaNodos = undefined;
    this.falloLista = undefined;
    for (const q of this.pestanas) {
      q.nodos.clear();
      q.abriendo.clear();
      // El fallo de la lista de antes ya no vale: la pestaña del índice deja de decirlo.
      if (q.indice) this.enviar(q, { t: "indice-fallo" });
    }
    this.quitarPresentes();
    this.estado = { estado: "conectando" };
    this.montarProveedor(this.config);
    viejo.cerrar();
    this.difundirEstado();
    return "si";
  }

  conectar(puerto: Puerto): void {
    const p: Pestana = { puerto, nodos: new Map(), abriendo: new Set() };
    this.pestanas.add(p);
    puerto.addEventListener("message", (e) => {
      try {
        this.atender(p, e.data as DePestana);
      } catch (error) {
        console.error("el SharedWorker no pudo atender un mensaje:", error);
      }
    });
    puerto.start();
  }

  private enviar(p: Pestana, m: DeTrabajador): void {
    try {
      p.puerto.postMessage(m);
    } catch (e) {
      console.error("no se pudo mandar a una pestaña:", e);
    }
  }

  /**
   * Lo que no salió de una petición de la pestaña («leer», «pagina», «restore»), por «leido»: su texto
   * y su kind, el de MAE o «no_connection» si no hubo conexión (la pestaña lo dice en su idioma; el
   * texto de aquí no es para la persona). Las tres, igual.
   */
  private fallo(p: Pestana, id: number, e: unknown, sinRespuestaAparte = false): void {
    // Un acto que salió y no tuvo respuesta (restaurar): «no_answer», no «no_connection»: el demonio
    // puede haberlo hecho.
    const kind =
      e instanceof ErrorMae
        ? e.tipo
        : e instanceof SinClaveAbierta
          ? KIND_CLAVE_CERRADA
          : sinRespuestaAparte && e instanceof SinRespuesta
            ? "no_answer"
            : e instanceof SinConexion
              ? "no_connection"
              : undefined;
    this.enviar(p, {
      t: "leido",
      id,
      error: e instanceof Error ? e.message : String(e),
      ...(kind === undefined ? {} : { kind }),
    });
  }

  /** Sin proveedor (aún sin la configuración de la pestaña): sin conexión. */
  private sinConexion(p: Pestana, id: number): void {
    this.fallo(p, id, new SinConexion("sin conexión con MAE"));
  }

  /** El índice a una pestaña, si ya se sabe (si no, llega cuando lo diga la colección). */
  private enviarIndice(p: Pestana): void {
    if (this.falloLista !== undefined)
      this.enviar(p, { t: "indice-fallo", motivo: this.falloLista });
    if (!this.listaNodos) return;
    this.enviar(p, { t: "indice", nodos: this.listaNodos.map((n) => ({ ...n })) });
  }

  private atender(p: Pestana, m: DePestana): void {
    if (p.rechazada !== undefined && m.t !== "adios") {
      if (m.t === "abrir") this.enviar(p, { t: "no-abierto", nodo: m.nodo, mensaje: p.rechazada });
      // Todo lo que espera respuesta la tiene: también restaurar.
      if (m.t === "leer" || m.t === "pagina" || m.t === "restore")
        this.enviar(p, { t: "leido", id: m.id, error: p.rechazada });
      return;
    }
    switch (m.t) {
      case "hola": {
        const config = { editor: m.editor, kb: m.kb, url: m.url };
        if (!this.config) {
          this.config = config;
          this.montarProveedor(config);
        } else if (
          this.config.editor !== config.editor ||
          this.config.kb !== config.kb ||
          this.config.url !== config.url
        ) {
          // Un SharedWorker es de un editor y una KB (su nombre lo dice): otra cosa es un error, y a
          // esa pestaña no se le atiende nada más.
          p.rechazada = "este SharedWorker es de otro editor, otra KB u otra ruta de C";
          this.enviar(p, { t: "estado", estado: "bloqueado", detalle: p.rechazada });
          return;
        }
        this.enviar(p, { t: "estado", ...this.estado, pendiente: this.hayPendiente });
        return;
      }
      case "retry-access":
        // Only from that state: while the new provider connects, a second request does nothing.
        if (isNoAccess(this.estado.motivo)) this.reconectar();
        return;
      case "abrir":
        p.abriendo.add(m.nodo);
        void this.abrir(p, m.nodo);
        return;
      case "empujar":
        this.empujar(p, m.nodo, m.version, m.cambios);
        return;
      case "titulo":
        this.campo(p, m.nodo, "titulo", (nodo) => {
          nodo.ponerTitulo(m.base, m.valor);
        });
        this.listarTituloLuego(m.nodo);
        return;
      case "conjunto":
        this.campo(p, m.nodo, "conjunto", (nodo) => {
          nodo.cambiarConjunto(m.campo, m.op, m.valor);
        });
        return;
      case "marca":
        this.campo(p, m.nodo, "marca", (nodo) => {
          nodo.ponerMarca(m.campo, m.valor);
        });
        return;
      case "propiedad":
        this.campo(p, m.nodo, "propiedad", (nodo) => {
          nodo.ponerPropiedad(m.clave, m.valor);
        });
        return;
      case "traer":
        this.traer(p, m.nodo, m.version);
        return;
      case "visto": {
        const abierto = p.nodos.get(m.nodo);
        if (abierto) {
          abierto.version = m.version;
          this.recortar(abierto.nodo);
        }
        return;
      }
      case "cursor":
        this.cursor(p, m.nodo, m.version, m.anchor, m.head);
        return;
      case "indice":
        p.indice = true;
        this.enviarIndice(p);
        return;
      case "pagina": {
        const id = m.id;
        const prov = this.proveedor;
        if (!prov) {
          this.sinConexion(p, id);
          return;
        }
        // Cada acción, por su nombre, con lo suyo de su tipo: lo que no lo es no sale (nunca se toma
        // por otra; un borrado, menos).
        const texto = (v: unknown): v is string => typeof v === "string" && v !== "";
        const hecho: Promise<{ nodo: string }> | undefined =
          m.accion === "crear" && texto(m.titulo)
            ? prov.crearPagina(m.titulo).then((nodo) => ({ nodo }))
            : m.accion === "renombrar" && texto(m.nodo) && texto(m.titulo)
              ? prov.renombrarEnLista(m.nodo, m.titulo).then(() => ({ nodo: m.nodo }))
              : m.accion === "borrar" && texto(m.nodo)
                ? prov.borrarPagina(m.nodo).then(() => {
                    // Borrada: su título ya no se lista (volvería a darla de alta).
                    this.olvidarTituloPorListar(m.nodo);
                    return { nodo: m.nodo };
                  })
                : undefined;
        if (hecho === undefined) {
          this.enviar(p, { t: "leido", id, error: "petición de página no válida" });
          return;
        }
        hecho.then(
          (resultado) => {
            this.enviar(p, { t: "leido", id, resultado });
          },
          (e: unknown) => {
            this.fallo(p, id, e);
          },
        );
        return;
      }
      case "restore": {
        const id = m.id;
        const prov = this.proveedor;
        if (!prov) {
          this.sinConexion(p, id);
          return;
        }
        // Lo de la pestaña, de su tipo: un id y dos versiones enteras, la que se restaura antes que la
        // última vista. Si no, no sale nada.
        // MAE numera las versiones desde 1 (la 0 no se restaura: seq-not-before-base).
        const version = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 1;
        if (
          typeof m.node !== "string" ||
          m.node === "" ||
          !version(m.seq) ||
          !version(m.baseSeq) ||
          m.seq >= m.baseSeq
        ) {
          this.enviar(p, { t: "leido", id, error: "petición de restaurar no válida" });
          return;
        }
        prov.restoreVersion(m.node, m.seq, m.baseSeq).then(
          (resultado) => {
            this.enviar(p, { t: "leido", id, resultado });
          },
          (e: unknown) => {
            this.fallo(p, id, e, true);
          },
        );
        return;
      }
      case "leer": {
        const id = m.id;
        const prov = this.proveedor;
        if (!prov) {
          this.sinConexion(p, id);
          return;
        }
        prov.leer(m.metodo, m.params).then(
          (resultado) => {
            this.enviar(p, { t: "leido", id, resultado });
          },
          (e: unknown) => {
            this.fallo(p, id, e);
          },
        );
        return;
      }
      case "oculta":
        // La página no se ve (otra pestaña, minimizada, en la caché de ida y vuelta): su cursor deja
        // de anunciarse. Vuelve al ganar el foco.
        if (this.miCursor?.pestana === p) this.olvidarCursor(p, this.miCursor.id);
        return;
      case "cerrar": {
        const abierto = p.nodos.get(m.nodo);
        p.abriendo.delete(m.nodo);
        p.nodos.delete(m.nodo);
        this.olvidarCursor(p, m.nodo);
        if (abierto) {
          this.recortar(abierto.nodo);
          this.soltarSiNadie(m.nodo);
        }
        return;
      }
      case "adios":
        this.pestanas.delete(p);
        for (const id of p.nodos.keys()) this.olvidarCursor(p, id);
        for (const { nodo } of p.nodos.values()) this.recortar(nodo);
        for (const id of p.nodos.keys()) this.soltarSiNadie(id);
        p.puerto.close();
        return;
    }
  }

  private async abrir(p: Pestana, id: string): Promise<void> {
    if (!this.proveedor) {
      this.enviar(p, { t: "no-abierto", nodo: id, mensaje: "falta el saludo (hola)" });
      return;
    }
    try {
      const nodo = await this.proveedor.abrirNodo(id);
      // Lo cerró (o se fue) mientras se abría: no se le da (si no, fijaría para siempre lo que se
      // puede olvidar de ese nodo).
      if (!p.abriendo.delete(id) || !this.pestanas.has(p)) {
        this.soltarSiNadie(id);
        return;
      }
      this.suscribir(id, nodo);
      const version = nodo.autoridad.version;
      p.nodos.set(id, { nodo, version });
      this.enviar(p, {
        t: "abierto",
        nodo: id,
        texto: nodo.autoridad.texto,
        version,
        modo: modoDe(nodo),
        campos: nodo.campos,
      });
      // Los que ya estaban en el nodo.
      for (const presente of this.presentes.get(id)?.values() ?? []) {
        this.enviar(p, this.mensajePresencia(id, nodo, presente));
      }
    } catch (e) {
      p.abriendo.delete(id);
      this.enviar(p, {
        t: "no-abierto",
        nodo: id,
        mensaje: e instanceof Error ? e.message : String(e),
        ...(e instanceof NodoBloqueado && e.motivo === "retirado"
          ? { motivo: "retirado" as const }
          : {}),
        ...(e instanceof SesionTerminada && e.motivo !== undefined
          ? { motivoSesion: e.motivo }
          : {}),
      });
    }
  }

  /** Si ninguna pestaña tiene el nodo ni lo está abriendo, el proveedor puede soltarlo. */
  private soltarSiNadie(id: string): void {
    for (const q of this.pestanas) if (q.nodos.has(id) || q.abriendo.has(id)) return;
    this.proveedor?.soltarNodo(id);
  }

  private suscribir(id: string, nodo: NodoCompartido): void {
    if (this.suscritos.has(nodo)) return;
    this.suscritos.add(nodo);
    nodo.alCambiar((nuevos) => {
      const desde = nodo.autoridad.version - nuevos.length;
      const cambios: CambioSerial[] = nuevos.map((c) => ({
        changes: c.changes.toJSON() as unknown,
        clientID: c.clientID,
      }));
      for (const q of this.conNodo(id, nodo))
        this.enviar(q, { t: "cambios", nodo: id, desde, cambios });
      this.limitar(nodo);
    });
    // Los campos, a todas menos a la que pidió el cambio (le llega con la respuesta: ver titulo).
    nodo.alCambiarCampos(() => {
      const campos = nodo.campos;
      for (const q of this.conNodo(id, nodo))
        if (q !== this.pidiendoCampo) this.enviar(q, { t: "campos", nodo: id, campos });
    });
    nodo.alCambiarModo(() => {
      const modo = modoDe(nodo);
      for (const q of this.conNodo(id, nodo)) this.enviar(q, { t: "modo", nodo: id, modo });
    });
    // El cursor de este navegador se mueve con lo que se acepta, para que no dependa de versiones
    // que se olvidan; y si esperaba a que MAE lo tuviera todo, sale.
    nodo.alCambiar((nuevos) => {
      const posiciones: { anchor: number; head: number }[] = [];
      if (this.miCursor?.nodo === nodo) posiciones.push(this.miCursor);
      for (const presente of this.presentes.get(id)?.values() ?? []) {
        if (presente.en?.nodo === nodo) posiciones.push(presente.en);
      }
      for (const e of this.entrantes.values()) {
        if (e.pendiente?.id === id && e.pendiente.en?.nodo === nodo)
          posiciones.push(e.pendiente.en);
      }
      for (const c of posiciones) {
        for (const n of nuevos) {
          c.anchor = n.changes.mapPos(c.anchor);
          c.head = n.changes.mapPos(c.head);
        }
      }
    });
    nodo.alQuedarAlDia(() => {
      if (this.miCursor?.nodo === nodo && this.esperandoAlDia) {
        this.esperandoAlDia = false;
        this.programarAviso();
      }
    });
  }

  private conNodo(id: string, nodo: NodoCompartido): Pestana[] {
    return [...this.pestanas].filter((q) => q.nodos.get(id)?.nodo === nodo);
  }

  /**
   * Un cambio de un campo de una pestaña (ADR-0016: el título, o un conjunto). Siempre tiene respuesta
   * ("campos" con `eco`), con los campos de ahora: escrito, o no y por qué (de solo lectura, parado, o
   * algo que un fichero org no puede llevar). Con ella, la pestaña puede mandar el siguiente.
   */
  private campo(
    p: Pestana,
    id: string,
    eco: "titulo" | "conjunto" | "marca" | "propiedad",
    escribir: (nodo: NodoCompartido) => void,
  ): void {
    // Solo si la pestaña lo cerró (y entonces ya no espera la respuesta).
    const abierto = p.nodos.get(id);
    if (!abierto) return;
    const { nodo } = abierto;
    let error: { motivo: "modo" | "invalido"; mensaje: string } | undefined;
    this.pidiendoCampo = p;
    try {
      escribir(nodo);
      this.alEditar();
      this.quizaPendiente();
    } catch (e) {
      const mensaje = e instanceof Error ? e.message : String(e);
      if (e instanceof NodoBloqueado || e instanceof NodoSoloLectura) {
        error = { motivo: "modo", mensaje };
      } else {
        // Cualquier otra cosa tampoco se escribirá: la respuesta sale igual (sin ella, la pestaña
        // no mandaría nada más de ese campo).
        if (!(e instanceof CampoInvalido)) console.error("un cambio de un campo falló:", e);
        error = { motivo: "invalido", mensaje };
      }
    } finally {
      this.pidiendoCampo = undefined;
    }
    this.enviar(p, {
      t: "campos",
      nodo: id,
      campos: nodo.campos,
      eco,
      ...(error === undefined ? {} : { error }),
    });
  }

  private empujar(p: Pestana, id: string, version: number, cambios: CambioSerial[]): void {
    const abierto = p.nodos.get(id);
    if (!abierto) {
      this.enviar(p, {
        t: "rechazado",
        nodo: id,
        motivo: "invalido",
        mensaje: "el nodo no está abierto en esta pestaña",
      });
      return;
    }
    const { nodo } = abierto;
    try {
      nodo.empujar(
        version,
        cambios.map((c) => ({ changes: ChangeSet.fromJSON(c.changes), clientID: c.clientID })),
      );
      this.alEditar();
      this.quizaPendiente();
    } catch (e) {
      const mensaje = e instanceof Error ? e.message : String(e);
      // De solo lectura o parado: la pestaña guarda lo suyo y espera a que cambie el modo.
      if (e instanceof NodoSoloLectura || e instanceof NodoBloqueado) {
        this.enviar(p, { t: "rechazado", nodo: id, motivo: "modo", mensaje });
        return;
      }
      // Agrandaría el nodo por encima de su tope: no se aceptará; texto de nuevo, diciendo por qué.
      // Lo que cabía ya está aceptado: primero se rechaza y se recarga esta pestaña (con eso dentro),
      // y después se anuncia a todos (y a MAE). Así esta pestaña nunca ve confirmado lo suyo antes
      // del rechazo, y no vuelve a mandar lo rechazado.
      if (e instanceof TopeDelNodo) {
        const aceptados = e.aceptados.length;
        this.enviar(p, { t: "rechazado", nodo: id, motivo: "tope", mensaje, aceptados });
        this.recargar(p, id, nodo);
        nodo.anunciar(e.aceptados);
        return;
      }
      // Cualquier otra cosa (sobre un texto que ya se olvidó, un cambio que parte un carácter, uno
      // que no se puede leer) no se aceptará nunca: texto nuevo, y la pestaña dice que lo suyo sin
      // aceptar se perdió. Si no, lo reenviaría con cada tecla y se quedaría atascada.
      this.enviar(p, { t: "rechazado", nodo: id, motivo: "invalido", mensaje });
      this.recargar(p, id, nodo);
    }
  }

  private traer(p: Pestana, id: string, version: number): void {
    const abierto = p.nodos.get(id);
    if (!abierto) return;
    const { nodo } = abierto;
    if (version < nodo.autoridad.versionMinima || version > nodo.autoridad.version) {
      this.recargar(p, id, nodo);
      return;
    }
    const cambios = nodo.autoridad.desde(version).map((c) => ({
      changes: c.changes.toJSON() as unknown,
      clientID: c.clientID,
    }));
    this.enviar(p, { t: "cambios", nodo: id, desde: version, cambios });
  }

  private recargar(p: Pestana, id: string, nodo: NodoCompartido): void {
    this.enviar(p, {
      t: "recargar",
      nodo: id,
      texto: nodo.autoridad.texto,
      version: nodo.autoridad.version,
    });
    // Recargar empieza el estado de cero: los cursores de los demás, otra vez.
    for (const presente of this.presentes.get(id)?.values() ?? []) {
      this.enviar(p, this.mensajePresencia(id, nodo, presente));
    }
  }

  /**
   * El cursor de la pestaña con el foco: se lleva al texto de ahora, sustituye al que hubiera (uno por
   * navegador) y sale a MAE (con el ritmo de `tiempos`).
   */
  private cursor(p: Pestana, id: string, version: number, anchor: number, head: number): void {
    const abierto = p.nodos.get(id);
    if (!abierto) return;
    const a = abierto.nodo.autoridad;
    const ancla = aAhora(a, version, anchor);
    const cabeza = aAhora(a, version, head);
    if (ancla === undefined || cabeza === undefined) return;
    this.miCursor = { pestana: p, id, nodo: abierto.nodo, anchor: ancla, head: cabeza };
    this.programarAviso();
    this.repetidor ??= setInterval(() => {
      this.avisar(true);
    }, this.tiempos.repetir);
  }

  /** Si el cursor era de esa pestaña y ese nodo, se olvida: deja de anunciarse (los demás lo quitan). */
  private olvidarCursor(p: Pestana, id: string): void {
    if (this.miCursor?.pestana !== p || this.miCursor.id !== id) return;
    this.miCursor = undefined;
    this.esperandoAlDia = false;
    this.ultimoEnviado = "";
    clearTimeout(this.avisoPendiente);
    this.avisoPendiente = undefined;
    clearInterval(this.repetidor);
    this.repetidor = undefined;
  }

  private programarAviso(): void {
    if (this.avisoPendiente) return;
    const espera = Math.max(0, this.ultimoAviso + this.tiempos.minimo - Date.now());
    this.avisoPendiente = setTimeout(() => {
      this.avisoPendiente = undefined;
      this.avisar(false);
    }, espera);
  }

  /**
   * Manda a MAE el cursor (el mismo de antes no, salvo al repetirlo). Solo con todo lo del nodo ya en
   * MAE: si no, la posición sería de un texto que MAE aún no tiene, y los demás la pondrían donde no
   * es; espera a que lo tenga (alQuedarAlDia).
   */
  private avisar(repetir: boolean): void {
    const c = this.miCursor;
    if (!c || !this.proveedor || !this.config) return;
    if (c.nodo.hayPendiente) {
      this.esperandoAlDia = true;
      return;
    }
    const texto = c.nodo.autoridad.texto;
    const cursor = aFilaColumna(texto, c.head);
    const seleccion: [FilaColumna, FilaColumna] | undefined =
      c.anchor === c.head
        ? undefined
        : [
            aFilaColumna(texto, Math.min(c.anchor, c.head)),
            aFilaColumna(texto, Math.max(c.anchor, c.head)),
          ];
    const clave = JSON.stringify([c.id, cursor, seleccion]);
    if (!repetir && clave === this.ultimoEnviado) return;
    // Sin conexión lista no sale; cuando el nodo vuelve a estar listo (alNodoListo), sale otra vez.
    this.proveedor.enviarPresencia(c.id, this.config.editor, cursor, seleccion);
    this.ultimoEnviado = clave;
    this.ultimoAviso = Date.now();
  }

  /**
   * El cursor de otro: a lo más uno por `minimo` de cada uno (lo último gana: uno que mande sin parar
   * no puede tener ocupado al SharedWorker), a las pestañas con el nodo, y se le da por ido si deja
   * de llegar.
   */
  private presenciaDeOtro(id: string, p: PresenciaMae): void {
    // Se pone en el texto de ahora en cuanto llega: su fila y columna son de este texto, no del que
    // haya cuando salga.
    const nodo = this.nodoAbierto(id);
    const llegada: Llegada = {
      id,
      p,
      en: nodo ? { nodo, ...posicionar(nodo.autoridad.texto, p) } : undefined,
    };
    const clave = `${id}\u0000${String(p.cliente)}`;
    const e = this.entrantes.get(clave) ?? {
      ultima: -Infinity,
      pendiente: undefined,
      t: undefined,
    };
    this.entrantes.set(clave, e);
    const espera = e.ultima + this.tiempos.minimo - Date.now();
    if (espera <= 0 && !e.t) {
      this.ponerPresencia(llegada);
      e.ultima = Date.now();
      return;
    }
    e.pendiente = llegada;
    e.t ??= setTimeout(
      () => {
        e.t = undefined;
        const pendiente = e.pendiente;
        e.pendiente = undefined;
        if (!pendiente) return;
        this.ponerPresencia(pendiente);
        e.ultima = Date.now();
      },
      Math.max(0, espera),
    );
  }

  private nodoAbierto(id: string): NodoCompartido | undefined {
    for (const q of this.pestanas) {
      const abierto = q.nodos.get(id);
      if (abierto) return abierto.nodo;
    }
    return undefined;
  }

  private ponerPresencia({ id, p, en }: Llegada): void {
    let enNodo = this.presentes.get(id);
    if (!enNodo) {
      enNodo = new Map();
      this.presentes.set(id, enNodo);
    }
    clearTimeout(enNodo.get(p.cliente)?.fin);
    const fin = setTimeout(() => {
      this.quitarPresente(id, p.cliente);
    }, this.tiempos.caducidad);
    const presente: Presente = { p, en, fin };
    enNodo.set(p.cliente, presente);
    for (const q of this.pestanas) {
      const abierto = q.nodos.get(id);
      if (abierto) this.enviar(q, this.mensajePresencia(id, abierto.nodo, presente));
    }
  }

  private quitarPresente(id: string, cliente: number): void {
    const enNodo = this.presentes.get(id);
    const estaba = enNodo?.get(cliente);
    if (!enNodo || !estaba) return;
    clearTimeout(estaba.fin);
    enNodo.delete(cliente);
    if (enNodo.size === 0) this.presentes.delete(id);
    const clave = `${id}\u0000${String(cliente)}`;
    clearTimeout(this.entrantes.get(clave)?.t);
    this.entrantes.delete(clave);
    for (const q of this.pestanas) {
      if (q.nodos.has(id)) this.enviar(q, { t: "presencia-fuera", nodo: id, quien: cliente });
    }
  }

  private quitarPresentes(): void {
    for (const [id, enNodo] of [...this.presentes]) {
      for (const cliente of [...enNodo.keys()]) this.quitarPresente(id, cliente);
    }
    for (const e of this.entrantes.values()) clearTimeout(e.t);
    this.entrantes.clear();
  }

  /**
   * Para una pestaña con `nodo`, en posiciones de su texto de ahora. Si lo que se guardó es de otro
   * objeto de nodo (se quitó y se volvió a abrir) o de ninguno (llegó sin pestañas con el nodo), se
   * pone en este, y se guarda así.
   */
  private mensajePresencia(id: string, nodo: NodoCompartido, presente: Presente): DeTrabajador {
    if (presente.en?.nodo !== nodo) {
      presente.en = { nodo, ...posicionar(nodo.autoridad.texto, presente.p) };
    }
    return {
      t: "presencia",
      nodo: id,
      quien: presente.p.cliente,
      nombre: presente.p.nombre,
      version: nodo.autoridad.version,
      anchor: presente.en.anchor,
      head: presente.en.head,
    };
  }

  /** El tope: pasado `maxCambios`, se olvida lo más viejo aunque alguna pestaña no lo haya visto. */
  private limitar(nodo: NodoCompartido): void {
    const a = nodo.autoridad;
    if (a.version - a.versionMinima > this.maxCambios) a.recortar(a.version - this.maxCambios);
  }

  /** Olvida de un nodo lo que ya tiene toda pestaña que lo tiene abierto. */
  private recortar(nodo: NodoCompartido): void {
    const versiones = [...this.pestanas]
      .flatMap((q) => [...q.nodos.values()])
      .filter((a) => a.nodo === nodo)
      .map((a) => a.version);
    if (versiones.length === 0) return;
    const minima = Math.min(...versiones);
    if (minima > nodo.autoridad.versionMinima && minima <= nodo.autoridad.version) {
      nodo.autoridad.recortar(minima);
    }
  }
}

/** Lo que dio Despachador.intentarReconectar: reconectó, no tocaba, o no, porque se perdería algo. */
export type ResultadoReconexion = "si" | "no" | "algo-abierto";
