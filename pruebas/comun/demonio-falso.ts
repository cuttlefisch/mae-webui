// SPDX-License-Identifier: GPL-3.0-or-later
// Un mae-daemon de mentira, en memoria, para probar el proveedor del editor sin red. Lo que hace, como
// el de verdad (comprobado contra él en pruebas/entorno/ y con sondas, 2026-11-08):
// - el principal de la sesión, como session/hello (la huella de quien conecta, salvo que se diga otro
//   o ninguno); kb/join (a quien no es miembro: {status: "pending"}), kb/node_fetch y
//   kb/node_update (los dos sin exigir kb/join antes);
// - un documento de colección (kbc:<kb>) con "nodes" (id → título) y "member_roles" (huella →
//   {role, label, epoch}, la época como texto); cada cambio en él se reparte como sync_update a las
//   sesiones unidas, y un cambio de rol da una época nueva;
// - kb/node_fetch de un nodo que no está en "nodes": "node '…' is not in KB '…'" (el mismo error que
//   cuando MAE no puede cargar la colección: con fallarFetch se hace pasar por eso); kb/node_update,
//   en cambio, no mira "nodes": acepta escribir en un nodo quitado (ADR-105 D6 de MAE);
// - quien vuelve a ser miembro tras salir recibe una época nueva;
// - la valla de época (cada operación nueva con el identificador derivado de la huella y la época de
//   quien la manda) y "role 'viewer' may not Edit";
// - sync_update a las demás sesiones unidas, nunca de vuelta a quien manda;
// - la presencia (sonda del 2026-11-08): cada sesión empieza sin tipos de evento; kb/join le
//   da sync_update; notifications/subscribe *añade* a la lista (desde MAE #867, 0.14.137; antes la
//   sustituía, y sin sync_update en ella dejaba de llegar lo de otros). Los cambios de un
//   documento solo llegan a las sesiones suscritas a él: la colección, a las unidas; un nodo, a las
//   que se unieron cuando ya estaba en la colección (kb/join los suscribe todos) o que lo trajeron,
//   lo escribieron o mandaron presencia en él (un nodo añadido después de unirse, no hasta eso).
// - kb/join por páginas (ADR-022 de MAE, enmienda 1), con nodosPorPagina: con «paged», los nodos
//   de la colección en el orden de sus bytes tras «after», tantos por página, cada página con la
//   colección, el principal y la época, y «next_after» (el último servido) si quedan; unirse suscribe
//   a los nodos de cada página al servirla. Sin «paged», o sin nodosPorPagina, todos en una respuesta.
//   sync/awareness (una
//   notificación) llega como
//   notifications/awareness_update a las demás sesiones con awareness_update y suscritas a ese
//   documento (por traerlo, escribirlo o mandar presencia en él), con su número de sesión y la
//   etiqueta de su identidad en vez del nombre que diga, nunca de vuelta a quien la manda.
// - la presencia en la forma de y-protocols (C, B5; MAE 0.14.151): sync/awareness con «update» (un
//   update de awareness, descodificado aquí con lib0, no con el código del editor) llega como
//   sync/awareness {doc, kb_id, node_id, update, principals} a las demás sesiones con awareness_yjs
//   (notifications/subscribe, o haber mandado una) y suscritas al documento, con la huella de quien la
//   manda por cada clientID; el primero que usa un clientID en un documento se lo queda
//   (awareness_not_owned para otra huella). Como petición, contesta {relayed: true}.
// - lo de C, si se pide al conectar: los límites de session/hello (un mensaje que no cabe en la trama
//   no sale: TramaDemasiadoGrande, como en transporte-c.ts), cerrar con un código (4401, 4403, 1009,
//   1011), session/doc_closed, y un tope de trama que el cliente no conoce (el demonio cierra con
//   1009).
// Con ganchos para retrasar, cortar y rechazar.
import { createHash } from "node:crypto";
import * as decoding from "lib0/decoding";
import * as Y from "yjs";
import { aBase64, deBase64 } from "../../src/comun/base64.ts";
import { docNodo, estadoBase64, idClienteKb } from "../../src/demonio/kb.ts";
import { comprobarTrama } from "../../src/editor/conexion.ts";
import type { Conexion, LimitesSesion } from "../../src/editor/proveedor.ts";

/** Lo de C de una conexión de mentira. */
/**
 * La negativa de MAE a escribir en una KB de solo lectura, sin el texto: la de su ejemplo
 * (kb-writers/read_only.json, write_refused; editor.test.ts lo comprueba).
 */
export const NEGATIVA_SOLO_LECTURA = { code: -32603, data: { kind: "kb_read_only" } } as const;

export interface OpcionesConexionFalsa {
  /** El principal de session/hello (si no se dice, la huella de quien conecta). */
  principal?: string;
  /** La conexión no dice principal (una que no sería de C: el proveedor no sigue sin él). */
  sinPrincipal?: boolean;
  /** Los límites de session/hello: con ellos, lo que no cabe en una trama no sale (lanza). */
  limites?: LimitesSesion;
  /** Un tope de trama que el cliente no conoce: una más grande cierra la conexión con 1009. */
  tope1009?: number;
  /** session/hello con content_ops.signed: "required" (el demonio exige firmar). */
  firmaRequerida?: boolean;
}

type Mensaje = Record<string, unknown>;

interface Sesion {
  huella: string;
  numero: number;
  unida: boolean;
  /** No le llega nada repartido (ensordecer) hasta su siguiente kb/join. */
  sorda: boolean;
  /** Los tipos de evento que recibe (kb/join añade sync_update; notifications/subscribe añade). */
  tipos: Set<string>;
  /** Los documentos a los que está suscrita (por traerlos, escribirlos o mandar presencia en ellos). */
  docs: Set<string>;
  recibir: (m: Mensaje) => void;
  cerrar: (motivo: string, codigo?: number) => void;
  abierta: boolean;
}

export class DemonioFalso {
  /** Respuestas de lecturas que pone la prueba, por método (lo que no está: «method not found»). */
  readonly lecturas = new Map<
    string,
    (
      params: Record<string, unknown>,
    ) => { result: unknown } | { error: { message: string; kind: string } }
  >();
  /** Las escrituras, en el orden en que llegaron: «método:nodo». */
  readonly escrituras: string[] = [];
  /** Las altas y bajas de la lista que llegaron, en orden, con sus params. */
  readonly listas: { metodo: string; params: Record<string, unknown> }[] = [];
  /** Los nodos con revisiones de la revisión de documentos (no se borran). */
  readonly conRevisiones = new Set<string>();
  /**
   * La papelera (ADR-125 de MAE): lo borrado, con quién lo borró, cuándo y hasta cuándo puede
   * deshacerlo. Como MAE: el alta del mismo id lo restaura a quien lo borró, dentro de su ventana; a
   * cualquier otro, in_bin. Un kb/node_update de un nodo en ella, in_bin. Con el título que tenía:
   * kb/query.titles lo da en `deleted` (desde MAE 0.14.291).
   */
  readonly papelera = new Map<
    string,
    { quien: string; borrado: number; hasta: number; titulo: string }
  >();
  /** La ventana para deshacer ([bin] undo_minutes), en segundos. */
  ventanaDeshacerS = 600;
  /** El reloj del demonio, en segundos (undo_until y deleted_at son de su reloj). */
  ahoraS: () => number = () => Math.floor(Date.now() / 1000);
  /** The restore requests that arrived (kb/history.rollback), with their params. */
  readonly rollbacks: Record<string, unknown>[] = [];
  /**
   * Con una huella: aplica la restauración y corta las sesiones de esa huella sin contestar (lo hecho
   * en el demonio, sin que llegue la respuesta).
   */
  cortarTrasRollback: string | undefined;
  /** The latest version a restore must be based on (stale_version otherwise). */
  latestVersion = 3;
  /** Si está, MAE niega las altas y bajas de la lista con esto (una firma que no vale, un rol). */
  negarLista: { message: string; kind: string } | undefined;
  /** Si es true, la próxima alta en la lista no contesta (el cliente la da por perdida); y vuelve a false. */
  callarUnaAlta = false;
  /** Las lecturas que llegaron, con sus params. */
  readonly leidas: { metodo: string; params: Record<string, unknown> }[] = [];
  readonly kb: string;
  readonly nodos = new Map<string, Y.Doc>();
  coleccion = new Y.Doc();
  private secuencia = 0;
  readonly sesiones = new Set<Sesion>();
  /** Si está, kb/node_fetch espera a esta promesa antes de contestar (con el estado de antes). */
  retenerFetch: Promise<void> | undefined;
  /** Si está, se llama una vez con la respuesta a kb/join ya hecha, antes de que salga. */
  antesDeContestarJoin: (() => void) | undefined;
  /** Si está, kb/join espera a esta promesa antes de contestar. */
  retenerJoin: Promise<void> | undefined;
  /** Si está, la respuesta a kb/node_update (ya aplicado) espera a esta promesa. */
  retenerRespuestaUpdate: Promise<void> | undefined;
  /** El tope del demonio para un documento, en bytes de UTF-8 del cuerpo (quota_exceeded). */
  topeDocumento: number | undefined;
  /** Si es true, la KB es de solo lectura: kb/node_update se niega como MAE (kb_read_only). */
  soloLecturaKb = false;
  /** Si está, kb/node_update falla con este mensaje. */
  rechazarUpdates: string | undefined;
  /** El data.kind de ese rechazo; sin él, sin data (como un demonio de antes). */
  rechazarUpdatesKind: string | undefined;
  /**
   * La encarnación de la KB (MAE, desde 0.14.339): kb/join la da en decimal y la valla la mete en el
   * identificador de cliente. undefined: como un demonio de antes (no la da, y la valla usa 0).
   */
  encarnacion: bigint | undefined;
  /** Si está, rechazarUpdates vale solo para tantos kb/node_update más. */
  rechazarUpdatesVeces: number | undefined;
  /** Si es true, kb/node_update se aplica pero la respuesta no llega (la conexión se corta). */
  perderRespuestaUpdate = false;
  /**
   * Nodo → cuántas peticiones más sobre él (kb/node_fetch o kb/node_update) fallan aunque exista: como
   * cuando MAE no puede cargar la colección (require_node_in_kb se cierra con el mismo error).
   */
  readonly fallarFetch = new Map<string, number>();
  readonly updates: { huella: string; nodo: string; bytes: number }[] = [];
  /** Los parámetros de cada kb/node_update aceptado, tal cual (la cabecera de su firma, si la lleva). */
  readonly paramsUpdate: Record<string, unknown>[] = [];
  /** Cada petición, apuntada cuando el proveedor la manda (en =enviar=, antes de que el demonio la
   * atienda): de qué huella, por qué conexión (1, 2, …), qué método y cuándo salió (=en=,
   * =performance.now()= al mandarla, no al llegar). */
  readonly peticiones: { huella: string; conexion: number; metodo: string; en: number }[] = [];
  /** Cuántas conexiones se han abierto. */
  conexiones = 0;
  /** Cuántos kb/join más fallan con un error de MAE (como "failed to read collection"). */
  fallarJoin = 0;
  /** The kind those failures carry (e.g. collection_unavailable); none by default. */
  fallarJoinKind: string | undefined;
  /**
   * The KB's join policy is restrictive: kb/join answers a non-member with kind not_member, as MAE also
   * answers a KB that does not exist (stranger_view), instead of «pending».
   */
  restrictive = false;
  /** Si está, kb/join falla con too_many_open_docs (B4). */
  demasiadosDocs = false;
  /** Si está, kb/node_fetch falla con too_many_open_docs (B4). */
  demasiadosDocsFetch = false;
  /** Si es true, kb/node_update también llega a quien lo manda (el eco). */
  eco = false;
  /**
   * Si está, kb/join dice este principal en vez de la huella de la sesión; null o "" también se
   * mandan tal cual.
   */
  principalDelJoin: unknown;
  /** Si es true, kb/join no lleva principal (como MAE antes de 0.14.144). */
  joinSinPrincipal = false;
  /** Cuántos nodos por página da kb/join con «paged» (sin él, todos en una). */
  nodosPorPagina: number | undefined;
  /** Si está, cada página de kb/join que no es la primera (con «after») espera a esta promesa. */
  retenerPaginaJoin: Promise<void> | undefined;
  /** Cuántas páginas de kb/join más, de las que no son la primera, fallan con un error de MAE. */
  fallarPaginaJoin = 0;
  /** Si está, cambia la respuesta de cada página de kb/join (con «after») antes de mandarla. */
  cambiarPaginaJoin: ((r: Record<string, unknown>) => Record<string, unknown>) | undefined;
  /** Los parámetros de cada kb/join, con la huella y la conexión (1, 2, …) de quien lo pide. */
  readonly uniones: { huella: string; conexion: number; params: Record<string, unknown> }[] = [];
  /**
   * The principals that only read the published view (MAE, ADR-113 amendment 5): kb/join admits them
   * without the collection (published_view_only: true) and kb/node_fetch refuses them.
   */
  readonly publishedViewOnly = new Set<string>();
  /**
   * KB withdrawn by its operator (MAE `mae-daemon kb withdraw`, kb-withdraw/member_refused.json):
   * kb/join and kb/node_fetch refuse a member with kind kb_withdrawn; a non-member gets what it got
   * before (stranger_unchanged.json).
   */
  retirada = false;
  /** Documento → clientID de presencia → huella de quien lo usó primero (B5). */
  private readonly dueñosPresencia = new Map<string, Map<number, string>>();
  private readonly quitados = new Set<string>();

  constructor(kb: string, nodos: Record<string, string>, creadora: string) {
    this.kb = kb;
    const raiz = this.coleccion.getMap("collection");
    const manifiesto = new Y.Map<unknown>();
    this.coleccion.transact(() => {
      raiz.set("nodes", manifiesto);
      raiz.set("member_roles", new Y.Map<unknown>());
    });
    for (const [id, cuerpo] of Object.entries(nodos)) {
      this.nodos.set(id, docNodo({ id, titulo: id, cuerpo, creado: "0" }, 1));
      manifiesto.set(id, id);
    }
    this.roles().set(creadora, { role: "owner", label: "creadora", epoch: "0" });
    // Lo que cambie desde aquí se reparte a las sesiones unidas, como en MAE.
    this.repartirColeccion();
  }

  private repartirColeccion(): void {
    this.coleccion.on("update", (u: Uint8Array) => {
      this.repartir(`kbc:${this.kb}`, u, undefined);
    });
  }

  /** Pone la colección como estaba en una copia (Y.encodeStateAsUpdate). */
  volverAColeccion(copia: Uint8Array): void {
    this.coleccion = new Y.Doc();
    Y.applyUpdate(this.coleccion, copia);
    this.repartirColeccion();
  }

  private roles(): Y.Map<unknown> {
    return this.coleccion.getMap("collection").get("member_roles") as Y.Map<unknown>;
  }

  miembro(huella: string): { role: string; epoch: string } | undefined {
    return this.roles().get(huella) as { role: string; epoch: string } | undefined;
  }

  /** Da (o cambia) el rol de un miembro. Como en MAE, un rol distinto trae una época nueva. */
  ponerMiembro(huella: string, role: string, epoch?: string): void {
    const antes = this.miembro(huella);
    const nueva =
      epoch ??
      (antes === undefined
        ? this.quitados.has(huella)
          ? String(9_000_000_000_000_000_000n + BigInt(this.quitados.size))
          : "0"
        : antes.role === role
          ? antes.epoch
          : String(BigInt(antes.epoch) + 1000003n));
    this.roles().set(huella, { role, label: huella, epoch: nueva });
  }

  quitarMiembro(huella: string): void {
    this.roles().delete(huella);
    this.quitados.add(huella);
  }

  /** Un nodo nuevo, con su documento (título y cuerpo), en la colección. */
  crearNodo(
    id: string,
    titulo: string,
    cuerpo = "",
    conjuntos: { alias?: string[]; etiquetas?: string[] } = {},
  ): void {
    this.nodos.set(id, docNodo({ id, titulo, cuerpo, creado: "0", ...conjuntos }, 1));
    (this.coleccion.getMap("collection").get("nodes") as Y.Map<unknown>).set(id, titulo);
  }

  /** Vuelve a poner un nodo (que ya existía) en la colección. */
  añadirNodo(id: string): void {
    (this.coleccion.getMap("collection").get("nodes") as Y.Map<unknown>).set(id, id);
  }

  /** Manda un mensaje cualquiera a las sesiones de una huella. */
  inyectar(huella: string, m: Mensaje): void {
    for (const s of this.sesiones) if (s.huella === huella) s.recibir(m);
  }

  /** Cambia el título en el documento del nodo (el que vale), no en la colección. */
  /** Cambia los alias o las etiquetas de un nodo (como si otro los editara). */
  cambiarConjunto(id: string, campo: "aliases" | "tags", valores: string[]): void {
    const a = this.nodos.get(id)?.getMap("node").get(campo);
    if (!(a instanceof Y.Array)) throw new Error(`sin nodo ${id}`);
    a.doc?.transact(() => {
      a.delete(0, a.length);
      a.push(valores);
    });
  }

  renombrar(id: string, titulo: string): void {
    const doc = this.nodos.get(id);
    const t = doc?.getMap("node").get("title");
    if (!(t instanceof Y.Text) || !doc) throw new Error(`sin nodo ${id}`);
    doc.transact(() => {
      t.delete(0, t.length);
      t.insert(0, titulo);
    });
  }

  /**
   * Otro escribe en el título del nodo (una edición cualquiera sobre su Y.Text, con otro
   * identificador), y se reparte a las sesiones unidas, como un sync_update de MAE.
   */
  escribirTitulo(id: string, f: (t: Y.Text) => void): void {
    const doc = this.nodos.get(id);
    const t = doc?.getMap("node").get("title");
    if (!(t instanceof Y.Text) || !doc) throw new Error(`sin nodo ${id}`);
    const antes = Y.encodeStateVector(doc);
    doc.transact(() => {
      f(t);
    });
    this.repartir(`kbn:${this.kb}:${id}`, Y.encodeStateAsUpdate(doc, antes), undefined);
  }

  titulo(nodo: string): string {
    const t = this.nodos.get(nodo)?.getMap("node").get("title");
    if (!(t instanceof Y.Text)) throw new Error(`sin nodo ${nodo}`);
    return t.toJSON();
  }

  /** Cambia el título que guarda la colección (solo una pista, en MAE), no el del nodo. */
  tituloEnLaColeccion(id: string, titulo: string): void {
    (this.coleccion.getMap("collection").get("nodes") as Y.Map<unknown>).set(id, titulo);
  }

  /** Nodos que kb/query.list da como no disponibles (como cuando MAE no puede leer su estado). */
  readonly noDisponibles = new Set<string>();

  /** Si está, kb/query.list espera a esta promesa antes de contestar (con la lista de cuando llegó, o
   * con el error, si tocaba fallar al llegar). */
  retenerLista: Promise<void> | undefined;
  /** Cuántos kb/query.list más fallan con un error de MAE. */
  fallarLista = 0;

  /**
   * Quita un nodo de la colección y pone otro nuevo (con su documento) en el mismo cambio: un solo
   * sync_update, como MAE puede mandar (aquí cada operación suelta es un cambio aparte). El número de
   * nodos no cambia.
   */
  cambiarNodo(quitar: string, id: string, titulo: string): void {
    this.nodos.set(id, docNodo({ id, titulo, cuerpo: "", creado: "0" }, 1));
    const nodos = this.coleccion.getMap("collection").get("nodes") as Y.Map<unknown>;
    this.coleccion.transact(() => {
      nodos.delete(quitar);
      nodos.set(id, titulo);
    });
  }

  quitarNodo(id: string): void {
    (this.coleccion.getMap("collection").get("nodes") as Y.Map<unknown>).delete(id);
  }

  texto(nodo: string): string {
    const doc = this.nodos.get(nodo);
    const cuerpo = doc?.getMap("node").get("body");
    if (!(cuerpo instanceof Y.Text)) throw new Error(`sin nodo ${nodo}`);
    return cuerpo.toJSON();
  }

  /**
   * Las sesiones de una huella dejan de recibir lo que se reparte (cambios de otros, de la colección y
   * de los nodos), hasta que cada una vuelva a unirse (kb/join): un aviso que no llega.
   */
  ensordecer(huella: string): void {
    for (const s of this.sesiones) if (s.huella === huella) s.sorda = true;
  }

  /** Corta todas las sesiones de una huella (como si cayera la red). */
  cortar(huella: string): void {
    for (const s of this.sesiones) if (s.huella === huella) s.cerrar("cortada");
  }

  /** Cierra las sesiones de una huella con un código de cierre de WebSocket (C: 4401, 4403, 1009). */
  cerrarCon(huella: string, codigo: number, motivo: string): void {
    for (const s of this.sesiones) if (s.huella === huella) s.cerrar(motivo, codigo);
  }

  /**
   * Deja de mandar un documento a las sesiones de una huella y se lo dice (session/doc_closed, B3/B4):
   * `nodo` (o la colección, sin él). Lo que cambie después no les llega hasta que se unan otra vez.
   */
  cerrarDocumento(huella: string, nodo: string | undefined, reason: string): void {
    const doc = nodo === undefined ? `kbc:${this.kb}` : `kbn:${this.kb}:${nodo}`;
    for (const s of this.sesiones) {
      if (s.huella !== huella) continue;
      if (nodo === undefined) s.unida = false;
      else s.docs.delete(doc);
      s.recibir({
        jsonrpc: "2.0",
        method: "session/doc_closed",
        params: { doc, kb_id: this.kb, ...(nodo === undefined ? {} : { node_id: nodo }), reason },
      });
    }
  }

  /** Los nodos de una página de kb/join, y el `next_after` si quedan (ver nodosPorPagina). */
  private paginaJoin(
    ids: string[],
    p: Record<string, unknown>,
  ): { ids: string[]; siguiente: string | undefined } {
    if (p["paged"] !== true || this.nodosPorPagina === undefined) {
      return { ids, siguiente: undefined };
    }
    const bytes = (x: string) => Buffer.from(x, "utf8");
    const after = typeof p["after"] === "string" ? p["after"] : undefined;
    const quedan = ids
      .filter((id) => after === undefined || Buffer.compare(bytes(id), bytes(after)) > 0)
      .sort((a, b) => Buffer.compare(bytes(a), bytes(b)));
    const servidos = quedan.slice(0, Math.max(1, this.nodosPorPagina));
    return {
      ids: servidos,
      siguiente: quedan.length > servidos.length ? servidos.at(-1) : undefined,
    };
  }

  private enLaColeccion(id: string): boolean {
    return (this.coleccion.getMap("collection").get("nodes") as Y.Map<unknown>).has(id);
  }

  private repartir(nombre: string, update: Uint8Array, menos: Sesion | undefined): void {
    for (const otra of this.sesiones) {
      // La colección, a quien se unió; un nodo, a quien está suscrito a él (ver kb/join).
      const suscrita = nombre.startsWith("kbc:") ? otra.unida : otra.docs.has(nombre);
      if (otra !== menos && suscrita && !otra.sorda && otra.tipos.has("sync_update")) {
        otra.recibir({
          jsonrpc: "2.0",
          method: "notifications/sync_update",
          params: {
            event: {
              type: "sync_update",
              data: { buffer_name: nombre, update_base64: aBase64(update) },
            },
          },
        });
      }
    }
  }

  /** Una conexión nueva, de una sesión con la clave de `huella`. */
  conectar(huella: string, c: OpcionesConexionFalsa = {}): Promise<Conexion> {
    const numero = ++this.conexiones;
    const oyentes: ((m: Mensaje) => void)[] = [];
    const alCerrar: ((motivo: string, codigo?: number) => void)[] = [];
    const s: Sesion = {
      huella,
      numero,
      unida: false,
      sorda: false,
      tipos: new Set(),
      docs: new Set(),
      abierta: true,
      // Las respuestas llegan en otra vuelta del bucle de eventos, como por la red (con microtareas,
      // un bucle de peticiones no soltaría nunca el hilo y ni los plazos de las pruebas saltarían).
      recibir: (m) => {
        setTimeout(() => {
          if (s.abierta) for (const o of oyentes) o(m);
        }, 0);
      },
      cerrar: (motivo, codigo) => {
        if (!s.abierta) return;
        s.abierta = false;
        this.sesiones.delete(s);
        setTimeout(() => {
          for (const o of alCerrar.splice(0)) o(motivo, codigo);
        }, 0);
      },
    };
    this.sesiones.add(s);
    return Promise.resolve({
      ...(c.sinPrincipal ? {} : { principal: c.principal ?? huella }),
      ...(c.limites === undefined ? {} : { limites: c.limites }),
      ...(c.firmaRequerida === undefined ? {} : { firmaRequerida: c.firmaRequerida }),
      enviar: (m) => {
        if (!s.abierta) return;
        const texto = JSON.stringify(m);
        comprobarTrama(texto, c.limites?.maxBytesTrama);
        if (c.tope1009 !== undefined && new TextEncoder().encode(texto).length > c.tope1009) {
          s.cerrar("message too big", 1009);
          return;
        }
        this.peticiones.push({
          huella,
          conexion: numero,
          metodo: String(m["method"]),
          en: performance.now(),
        });
        void this.atender(s, m);
      },
      alRecibir: (o) => oyentes.push(o),
      alCerrar: (o) => {
        if (s.abierta) alCerrar.push(o);
        else o("cerrada");
      },
      cerrar: () => {
        s.cerrar("cerrada por el cliente");
      },
    });
  }

  /** La presencia de y-protocols (B5): ver arriba. */
  private presenciaYjs(s: Sesion, id: unknown, p: Record<string, unknown>): void {
    const responder = (m: Mensaje) => {
      if (id !== undefined) s.recibir({ jsonrpc: "2.0", id, ...m });
    };
    const kb = p["kb_id"];
    const nodo = p["node_id"];
    if (kb !== this.kb || typeof nodo !== "string" || !this.miembro(s.huella)) {
      responder({ error: { code: -32602, message: "not authorized" } });
      return;
    }
    const doc = `kbn:${this.kb}:${nodo}`;
    let ids: number[];
    try {
      const d = decoding.createDecoder(deBase64(String(p["update"])));
      const n = decoding.readVarUint(d);
      ids = [];
      for (let i = 0; i < n; i++) {
        ids.push(decoding.readVarUint(d));
        decoding.readVarUint(d);
        JSON.parse(decoding.readVarString(d));
      }
    } catch {
      responder({
        error: { code: -32602, message: "'update' is not a y-protocols awareness update" },
      });
      return;
    }
    const dueños = this.dueñosPresencia.get(doc) ?? new Map<number, string>();
    this.dueñosPresencia.set(doc, dueños);
    const ajeno = ids.find((c) => (dueños.get(c) ?? s.huella) !== s.huella);
    if (ajeno !== undefined) {
      responder({
        error: {
          code: -32600,
          message: `awareness client ${String(ajeno)} on '${doc}' belongs to another principal`,
          data: { kind: "awareness_not_owned" },
        },
      });
      return;
    }
    for (const c of ids) dueños.set(c, s.huella);
    s.docs.add(doc);
    s.tipos.add("awareness_yjs");
    const principals = Object.fromEntries(ids.map((c) => [String(c), s.huella]));
    for (const otra of this.sesiones) {
      if (otra === s || !otra.tipos.has("awareness_yjs") || !otra.docs.has(doc)) continue;
      otra.recibir({
        jsonrpc: "2.0",
        method: "sync/awareness",
        params: { doc, kb_id: this.kb, node_id: nodo, update: p["update"], principals },
      });
    }
    responder({ result: { relayed: true } });
  }

  private async atender(s: Sesion, m: Mensaje): Promise<void> {
    const id = m["id"];
    const p = (m["params"] ?? {}) as Record<string, unknown>;
    const ok = (result: unknown) => {
      s.recibir({ jsonrpc: "2.0", id, result });
    };
    const mal = (message: string, code = -32603, data?: Record<string, unknown>) => {
      s.recibir({
        jsonrpc: "2.0",
        id,
        error: { code, message, ...(data === undefined ? {} : { data }) },
      });
    };
    switch (m["method"]) {
      case "kb/join": {
        this.uniones.push({ huella: s.huella, conexion: s.numero, params: p });
        if (this.retenerJoin) await this.retenerJoin;
        if (typeof p["after"] === "string") {
          if (this.retenerPaginaJoin) await this.retenerPaginaJoin;
          if (this.fallarPaginaJoin > 0) {
            this.fallarPaginaJoin--;
            mal(`tenant budget exhausted: ${this.kb}`);
            return;
          }
        }
        if (this.fallarJoin > 0) {
          this.fallarJoin--;
          mal(
            `kb not found or failed to read collection: ${this.kb}`,
            -32603,
            this.fallarJoinKind === undefined ? undefined : { kind: this.fallarJoinKind },
          );
          return;
        }
        if (this.demasiadosDocs) {
          mal("this session already holds its 1 open documents", -32603, {
            kind: "too_many_open_docs",
            limit: 1,
          });
          return;
        }
        if (p["kb_id"] !== this.kb) {
          mal(`KB '${String(p["kb_id"])}' not found`);
          return;
        }
        if (!this.miembro(s.huella)) {
          if (this.restrictive) {
            mal(`not a member of KB '${this.kb}'`, -32603, { kind: "not_member" });
            return;
          }
          ok({ kb_id: this.kb, status: "pending" });
          return;
        }
        if (this.retirada) {
          mal(`KB '${this.kb}' has been withdrawn from this server by its operator`, -32603, {
            kind: "kb_withdrawn",
          });
          return;
        }
        if (this.publishedViewOnly.has(s.huella)) {
          ok({
            kb_id: this.kb,
            principal: s.huella,
            role: "viewer",
            epoch: (this.miembro(s.huella) as { epoch: string }).epoch,
            review_enabled: true,
            published_view_only: true,
          });
          return;
        }
        s.unida = true;
        s.sorda = false;
        s.tipos.add("sync_update");
        // Como MAE: unirse suscribe a cada nodo que la colección tiene ahora (no a los de después);
        // por páginas, a los de cada página al servirla.
        const enColeccion = [
          ...(this.coleccion.getMap("collection").get("nodes") as Y.Map<unknown>).keys(),
        ];
        const pagina = this.paginaJoin(enColeccion, p);
        for (const id of pagina.ids) s.docs.add(`kbn:${this.kb}:${id}`);
        const r: Record<string, unknown> = {
          kb_id: this.kb,
          collection_state: estadoBase64(this.coleccion),
          nodes: pagina.ids.map((n) => ({ id: n })),
          ...(this.joinSinPrincipal
            ? {}
            : {
                principal: this.principalDelJoin === undefined ? s.huella : this.principalDelJoin,
              }),
          epoch: (this.miembro(s.huella) as { epoch: string }).epoch,
          ...(this.encarnacion === undefined ? {} : { incarnation: String(this.encarnacion) }),
          ...(pagina.siguiente === undefined ? {} : { next_after: pagina.siguiente }),
        };
        const antes = this.antesDeContestarJoin;
        this.antesDeContestarJoin = undefined;
        antes?.();
        ok(
          typeof p["after"] === "string" && this.cambiarPaginaJoin ? this.cambiarPaginaJoin(r) : r,
        );
        return;
      }
      case "notifications/subscribe": {
        const tipos = p["types"];
        for (const t of Array.isArray(tipos) ? tipos.map(String) : []) s.tipos.add(t);
        ok(null);
        return;
      }
      case "sync/awareness": {
        if (typeof p["update"] === "string") {
          this.presenciaYjs(s, id, p);
          return;
        }
        // Una notificación: sin respuesta. Solo en documentos de esta KB y si es miembro.
        const doc = String(p["doc"]);
        const estado = (p["state"] ?? {}) as Record<string, unknown>;
        const miembro = this.miembro(s.huella) as { label?: string } | undefined;
        if (!doc.startsWith(`kbn:${this.kb}:`) || !miembro) return;
        s.docs.add(doc);
        // Como el de verdad (as_u64): lo que no es un natural, 0; una selección que no son cuatro
        // naturales, null; sin modo, "normal".
        const numero = (v: unknown) =>
          typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0;
        const sel = estado["selection"];
        const seleccion =
          Array.isArray(sel) && sel.length === 4 && sel.every((x) => numero(x) === x) ? sel : null;
        for (const otra of this.sesiones) {
          if (otra === s || !otra.tipos.has("awareness_update") || !otra.docs.has(doc)) continue;
          otra.recibir({
            jsonrpc: "2.0",
            method: "notifications/awareness_update",
            params: {
              event: {
                type: "awareness_update",
                data: {
                  client_id: s.numero,
                  cursor_col: numero(estado["cursor_col"]),
                  cursor_row: numero(estado["cursor_row"]),
                  doc_id: doc,
                  mode: typeof estado["mode"] === "string" ? estado["mode"] : "normal",
                  selection: seleccion,
                  user_name: miembro.label ?? s.huella,
                },
              },
              seq: ++this.secuencia,
            },
          });
        }
        return;
      }
      case "kb/query.list": {
        // Como MAE (0.14.141, #871): un parámetro mal formado es -32602 con el parámetro, nunca se
        // lee como ausente (un after numérico daba otra vez la primera página: un bucle sin error).
        // null cuenta como ausente; limit, entero de 1 o más (lo que pase del máximo se recorta).
        const malParametro = (param: string) => {
          mal(`invalid '${param}'`, -32602, { kind: "invalid_params", param });
        };
        if (typeof p["kb_id"] !== "string") {
          malParametro("kb_id");
          return;
        }
        if (p["after"] != null && typeof p["after"] !== "string") {
          malParametro("after");
          return;
        }
        if (
          p["limit"] != null &&
          (typeof p["limit"] !== "number" || !Number.isInteger(p["limit"]) || p["limit"] < 1)
        ) {
          malParametro("limit");
          return;
        }
        if (!this.miembro(s.huella)) {
          mal("not a member");
          return;
        }
        if (this.fallarLista > 0) {
          this.fallarLista--;
          if (this.retenerLista) await this.retenerLista;
          mal("failed to read collection");
          return;
        }
        // Como MAE: exactamente los de la colección (las claves de "nodes", en los dos sentidos), en
        // el orden de los bytes del identificador, por páginas; uno cuyo documento no se puede leer
        // (aquí, el que no tiene), {id, unavailable: true} (MAE).
        const ids = [
          ...(this.coleccion.getMap("collection").get("nodes") as Y.Map<unknown>).keys(),
        ].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
        const after = typeof p["after"] === "string" ? p["after"] : undefined;
        const limite = typeof p["limit"] === "number" ? Math.min(p["limit"], 500) : 500;
        const resto =
          after === undefined
            ? ids
            : ids.filter((id) => Buffer.compare(Buffer.from(id), Buffer.from(after)) > 0);
        const pagina = resto.slice(0, limite);
        // Como MAE: la respuesta es la de cuando llega la petición (aunque se retenga después).
        const respuesta = {
          kb_id: this.kb,
          nodes: pagina.map((id) => {
            const doc = this.nodos.get(id);
            if (this.noDisponibles.has(id) || !doc) return { id, unavailable: true };
            const raiz = doc.getMap("node");
            const titulo = raiz.get("title");
            // Como MAE: los alias y las etiquetas, listas de textos.
            const lista = (campo: string) => {
              const v = raiz.get(campo);
              return v instanceof Y.Array ? (v.toArray() as unknown[]) : [];
            };
            return {
              id,
              version: createHash("sha256").update(Y.encodeStateAsUpdate(doc)).digest("hex"),
              title: titulo instanceof Y.Text ? titulo.toJSON() : "",
              aliases: lista("aliases"),
              tags: lista("tags"),
            };
          }),
          next_after: resto.length > limite ? (pagina.at(-1) ?? null) : null,
        };
        if (this.retenerLista) await this.retenerLista;
        ok(respuesta);
        return;
      }
      case "kb/query.titles": {
        // Como MAE (0.14.291, ADR-125 D6): los títulos de los nodos (pairs) y los de la papelera con el
        // que tenían (deleted), los que empiezan por `prefix` si viene. Sin topes aquí.
        if (typeof p["kb_id"] !== "string") {
          mal("invalid 'kb_id'", -32602, { kind: "invalid_params", param: "kb_id" });
          return;
        }
        if (p["prefix"] != null && typeof p["prefix"] !== "string") {
          mal("invalid 'prefix'", -32602, { kind: "invalid_params", param: "prefix" });
          return;
        }
        if (!this.miembro(s.huella)) {
          mal("not a member");
          return;
        }
        const prefijo = typeof p["prefix"] === "string" ? p["prefix"] : "";
        const orden = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
        const enLaColeccion = [
          ...(this.coleccion.getMap("collection").get("nodes") as Y.Map<unknown>).keys(),
        ]
          .filter((id) => id.startsWith(prefijo))
          .sort(orden);
        const vivos = enLaColeccion.filter((id) => !this.noDisponibles.has(id));
        ok({
          kb_id: this.kb,
          encryption: "none",
          pairs: vivos.map((id) => {
            const t = this.nodos.get(id)?.getMap("node").get("title");
            return [id, t instanceof Y.Text ? t.toJSON() : ""];
          }),
          // Quien lee la vista publicada no recibe la papelera (como MAE: sin la clave).
          ...(this.publishedViewOnly.has(s.huella)
            ? {}
            : {
                deleted: [...this.papelera]
                  .filter(([id]) => id.startsWith(prefijo))
                  .sort(([a], [b]) => orden(a, b))
                  .map(([id, b]) => [id, b.titulo]),
              }),
          unavailable: enLaColeccion.filter((id) => this.noDisponibles.has(id)),
          truncated: false,
        });
        return;
      }
      case "kb/node_fetch": {
        const nodo = String(p["node_id"]);
        s.docs.add(`kbn:${this.kb}:${nodo}`);
        const doc = this.nodos.get(nodo);
        if (!this.miembro(s.huella)) {
          mal("not a member");
          return;
        }
        if (this.retirada) {
          mal(`KB '${this.kb}' has been withdrawn from this server by its operator`, -32603, {
            kind: "kb_withdrawn",
          });
          return;
        }
        if (this.publishedViewOnly.has(s.huella)) {
          mal("a reader of this KB has the published view only", -32603, {
            kind: "published_view_only",
            required: "editor",
          });
          return;
        }
        if (this.demasiadosDocsFetch) {
          mal("this session already holds its 1 open documents", -32603, {
            kind: "too_many_open_docs",
            limit: 1,
          });
          return;
        }
        const fallos = this.fallarFetch.get(nodo) ?? 0;
        if (!doc || !this.enLaColeccion(nodo) || fallos > 0) {
          if (fallos > 0) this.fallarFetch.set(nodo, fallos - 1);
          mal(`node '${nodo}' is not in KB '${this.kb}'`);
          return;
        }
        const estado = estadoBase64(doc);
        if (this.retenerFetch) await this.retenerFetch;
        ok({ state: estado });
        return;
      }
      case "kb/history.rollback": {
        this.rollbacks.push(p);
        if (typeof p["sig"] !== "string") {
          mal("a restore request is signed", -32603, { kind: "signature_required" });
          return;
        }
        if (p["base_seq"] !== this.latestVersion) {
          mal("the page changed since", -32603, { kind: "stale_version" });
          return;
        }
        this.latestVersion++;
        if (this.cortarTrasRollback !== undefined) {
          this.cortar(this.cortarTrasRollback);
          return;
        }
        ok({
          kb_id: this.kb,
          node_id: p["node_id"],
          seq: this.latestVersion,
          kind: "rollback",
          restored_from: p["seq"],
          requested_by: p["author"],
          request_verified: true,
        });
        return;
      }
      case "kb/collection_node_add":
      case "kb/collection_node_remove": {
        const nodo = String(p["node_id"]);
        const metodo = m["method"] as string;
        this.listas.push({ metodo, params: p });
        this.escrituras.push(`${metodo}:${nodo}`);
        if (this.callarUnaAlta && metodo === "kb/collection_node_add") {
          this.callarUnaAlta = false;
          return;
        }
        if (this.negarLista) {
          mal(this.negarLista.message, -32603, { kind: this.negarLista.kind });
          return;
        }
        const miembro = this.miembro(s.huella);
        if (miembro?.role !== "editor") {
          mal(`role '${miembro?.role ?? "none"}' may not Edit KB '${this.kb}'`, -32603, {
            kind: "role_forbidden",
            required: "editor",
          });
          return;
        }
        const nodos = this.coleccion.getMap("collection").get("nodes") as Y.Map<unknown>;
        if (m["method"] === "kb/collection_node_add") {
          const enPapelera = this.papelera.get(nodo);
          // Aquí solo escribe editor: la regla de la propietaria (restaura siempre) no se modela.
          if (
            enPapelera !== undefined &&
            (enPapelera.quien !== s.huella || this.ahoraS() > enPapelera.hasta)
          ) {
            mal("node is in the bin; the owner restores it", -32603, {
              kind: "in_bin",
              deleted_at: enPapelera.borrado,
              undo_until: enPapelera.hasta,
            });
            return;
          }
          this.papelera.delete(nodo);
          // Un alta de un id que ya está es un cambio de título (un upsert).
          nodos.set(nodo, typeof p["title"] === "string" ? p["title"] : "");
          ok({ added: true, kb_id: this.kb, node_id: nodo, restored: enPapelera !== undefined });
          return;
        }
        if (this.conRevisiones.has(nodo)) {
          mal("a node with a revision is never deleted; derogate it", -32603, {
            kind: "invalid_transition",
            act: "delete",
            reason: "has_revisions",
          });
          return;
        }
        const ahora = this.ahoraS();
        const hasta = ahora + this.ventanaDeshacerS;
        if (nodos.has(nodo)) {
          // El título que tenía: el de su documento (el que da la lista), o el de la colección.
          const delDoc = this.nodos.get(nodo)?.getMap("node").get("title");
          const pista = nodos.get(nodo);
          const titulo =
            delDoc instanceof Y.Text ? delDoc.toJSON() : typeof pista === "string" ? pista : "";
          this.papelera.set(nodo, { quien: s.huella, borrado: ahora, hasta, titulo });
        }
        nodos.delete(nodo);
        ok({
          added: false,
          binned: true,
          incoming_links: 0,
          kb_id: this.kb,
          node_id: nodo,
          undo_until: hasta,
        });
        return;
      }
      case "kb/node_update": {
        const nodo = String(p["node_id"]);
        s.docs.add(`kbn:${this.kb}:${nodo}`);
        // Una página nueva (ADR-036, enmienda 2): su contenido llega antes que su alta en la lista; como
        // MAE, se acepta (sin listar) a quien puede editar.
        if (!this.nodos.has(nodo) && this.miembro(s.huella)?.role === "editor")
          this.nodos.set(nodo, new Y.Doc());
        const doc = this.nodos.get(nodo);
        const miembro = this.miembro(s.huella);
        if (!doc || !miembro) {
          mal("not a member");
          return;
        }
        // Como MAE: no mira si el nodo sigue en "nodes" (escribir en uno quitado se acepta), salvo que
        // esté en la papelera (ADR-125 D3, desde MAE 0.14.288): in_bin, y no aplica nada.
        const enPapelera = this.papelera.get(nodo);
        if (enPapelera !== undefined) {
          mal("node is in the bin", -32603, { kind: "in_bin", deleted_at: enPapelera.borrado });
          return;
        }
        const fallosU = this.fallarFetch.get(nodo) ?? 0;
        if (fallosU > 0) {
          this.fallarFetch.set(nodo, fallosU - 1);
          mal(`node '${nodo}' is not in KB '${this.kb}'`);
          return;
        }
        if (miembro.role === "viewer") {
          mal(`role 'viewer' may not Edit KB '${this.kb}'`);
          return;
        }
        // Como MAE (collab_handler/access.rs): tras el papel, antes de la época y de la firma; la forma,
        // la de su ejemplo (kb-writers/read_only.json, write_refused).
        if (this.soloLecturaKb) {
          mal(
            `KB '${this.kb}' is read-only: its content changes only through its seed`,
            NEGATIVA_SOLO_LECTURA.code,
            { ...NEGATIVA_SOLO_LECTURA.data },
          );
          return;
        }
        // El tope del demonio (ADR-109 D6): como MAE, -32006 con su tipo; no aplica nada.
        if (this.topeDocumento !== undefined) {
          const cuerpo = (doc.getMap("node").get("body") as Y.Text | undefined)?.toJSON() ?? "";
          const prueba = new Y.Doc();
          Y.applyUpdate(prueba, Y.encodeStateAsUpdate(doc));
          Y.applyUpdate(prueba, deBase64(String(p["update"])));
          const despues = new TextEncoder().encode(
            (prueba.getMap("node").get("body") as Y.Text | undefined)?.toJSON() ?? "",
          ).length;
          if (despues > this.topeDocumento && despues > new TextEncoder().encode(cuerpo).length) {
            mal(`document would exceed ${String(this.topeDocumento)} bytes`, -32006, {
              kind: "quota_exceeded",
              size: despues,
              limit: this.topeDocumento,
            });
            return;
          }
        }
        if (this.rechazarUpdates) {
          const motivo = this.rechazarUpdates;
          if (this.rechazarUpdatesVeces !== undefined && --this.rechazarUpdatesVeces <= 0) {
            this.rechazarUpdates = undefined;
            this.rechazarUpdatesVeces = undefined;
          }
          const kind = this.rechazarUpdatesKind;
          mal(motivo, -32603, kind === undefined ? undefined : { kind });
          return;
        }
        const update = deBase64(String(p["update"]));
        // La valla de época: las operaciones nuevas, con el identificador derivado.
        const esperado = idClienteKb(s.huella, BigInt(miembro.epoch), this.encarnacion ?? 0n);
        const vector = Y.decodeStateVector(Y.encodeStateVector(doc));
        for (const st of Y.decodeUpdate(update).structs) {
          const nuevo = st.id.clock + st.length > (vector.get(st.id.client) ?? 0);
          if (nuevo && st.id.client !== esperado) {
            mal(`rebase required: client ${String(st.id.client)}`);
            return;
          }
        }
        Y.applyUpdate(doc, update);
        this.updates.push({ huella: s.huella, nodo, bytes: update.length });
        this.escrituras.push(`kb/node_update:${nodo}`);
        this.paramsUpdate.push({ ...p });
        this.repartir(`kbn:${this.kb}:${nodo}`, update, this.eco ? undefined : s);
        if (this.perderRespuestaUpdate) {
          this.perderRespuestaUpdate = false;
          s.cerrar("cortada antes de contestar");
          return;
        }
        if (this.retenerRespuestaUpdate) await this.retenerRespuestaUpdate;
        ok({ applied: true });
        return;
      }
      default: {
        // Las lecturas que pone la prueba (el historial…): lo que recibieron, y su respuesta.
        const metodo = String(m["method"]);
        const lectura = this.lecturas.get(metodo);
        if (lectura !== undefined) {
          const params = (m["params"] ?? {}) as Record<string, unknown>;
          this.leidas.push({ metodo, params });
          const r = lectura(params);
          if ("error" in r) mal(r.error.message, -32603, { kind: r.error.kind });
          else ok(r.result);
          return;
        }
        mal(`method not found: ${metodo}`);
      }
    }
  }
}
