// SPDX-License-Identifier: GPL-3.0-or-later
// Las pestañas y el SharedWorker por dentro (src/editor/pestana.ts, src/editor/despacho.ts), con
// MessageChannel de verdad, el proveedor de verdad y el demonio de mentira: varias pestañas de un
// navegador sobre el mismo nodo, sin Y.Doc en ninguna.
import { ESPERA_TITULO_LISTA_MS } from "../../src/editor/despacho.ts";
import { CerradaAntesDelSaludo } from "../../src/editor/conexion.ts";
import { KIND_CLAVE_CERRADA } from "../../src/editor/mensajes.ts";
import { getSyncedVersion, sendableUpdates } from "@codemirror/collab";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  isNoAccess,
  JOIN_PENDING_TEXT,
  NO_ACCESS,
  NO_ACCESS_TEXT,
  noAccessSentence,
  onTabSeen,
} from "../../src/editor/no-access.ts";
import { detalleEnIdioma } from "../../src/editor/estado-conexion.ts";
import { Despachador, type TiemposPresencia } from "../../src/editor/despacho.ts";
import {
  cursoresDe,
  ponerPresencia,
  presencias,
  quitarPresencia,
} from "../../src/editor/presencia-cm.ts";
import {
  LECTURAS_POR_SESION,
  type DePestana,
  type ModoNodo,
  type NodoDelIndice,
} from "../../src/editor/mensajes.ts";
import {
  ClientePestana,
  type Lienzo,
  NodoEnPestana,
  type PuertoPestana,
  ErrorDeLectura,
  PaginaFueraDeKb,
  PaginaNoAbierta,
} from "../../src/editor/pestana.ts";
import { type OpcionesProveedor, ProveedorMae } from "../../src/editor/proveedor.ts";
import { DemonioFalso } from "../comun/demonio-falso.ts";

const HA = "SHA256:huella-de-a";
const HB = "SHA256:huella-de-b";
const HUELLAS: Record<string, string> = { "editor-a": HA, "editor-b": HB };

class LienzoMemoria implements Lienzo {
  state: EditorState;
  constructor(s: EditorState) {
    this.state = s;
  }
  dispatch(...specs: TransactionSpec[]): void {
    this.state = this.state.update(...specs).state;
  }
  setState(s: EditorState): void {
    this.state = s;
  }
}

async function hasta(cond: () => boolean, ms = 3000, que?: string): Promise<void> {
  const fin = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > fin) throw new Error(`no llegó a tiempo${que ? `: ${que}` : ""}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const proveedores: ProveedorMae[] = [];
const canales: MessageChannel[] = [];
afterEach(() => {
  for (const p of proveedores.splice(0)) p.cerrar();
  for (const c of canales.splice(0)) {
    c.port1.close();
    c.port2.close();
  }
});

/**
 * El puerto de una pestaña: lo que manda queda a la vista, y se puede retener en los dos sentidos (una
 * pestaña ocupada, que ni manda ni atiende lo que le llega).
 */
class PuertoEspia implements PuertoPestana {
  readonly enviados: DePestana[] = [];
  /** Lo que le llega (y atiende). */
  readonly recibidos: unknown[] = [];
  retener = false;
  /** Solo lo que le llega: lo que manda sale (una pestaña que manda pero aún no ve la respuesta). */
  retenerEntrada = false;
  private readonly retenidos: DePestana[] = [];
  private readonly entrantes: { data: unknown }[] = [];
  private oyente: ((e: { data: unknown }) => void) | undefined;
  private readonly puerto: MessagePort;
  constructor(puerto: MessagePort) {
    this.puerto = puerto;
  }
  postMessage(m: DePestana): void {
    this.enviados.push(m);
    if (this.retener) this.retenidos.push(m);
    else this.puerto.postMessage(m);
  }
  soltar(): void {
    this.retener = false;
    this.retenerEntrada = false;
    for (const m of this.retenidos.splice(0)) this.puerto.postMessage(m);
    for (const e of this.entrantes.splice(0)) {
      this.recibidos.push(e.data);
      this.oyente?.(e);
    }
  }
  addEventListener(tipo: "message", f: (e: { data: unknown }) => void): void {
    this.oyente = f;
    this.puerto.addEventListener(tipo, (e) => {
      if (this.retener || this.retenerEntrada) this.entrantes.push({ data: e.data });
      else {
        this.recibidos.push(e.data);
        f(e);
      }
    });
  }
  start(): void {
    this.puerto.start();
  }
}

function navegador(
  d: DemonioFalso,
  editor = "editor-b",
  maxCambios?: number,
  tiempos?: Partial<TiemposPresencia>,
  opciones: Partial<OpcionesProveedor> = {},
) {
  const despacho = new Despachador(
    (c) => {
      const p = new ProveedorMae({
        kb: c.kb,
        conectar: () => d.conectar(HUELLAS[c.editor] ?? "SHA256:nadie"),
        espera: () => 5,
        ...opciones,
      });
      proveedores.push(p);
      return p;
    },
    maxCambios,
    tiempos,
  );
  const pestaña = (config = { editor, kb: d.kb, url: "ws://falso" }) => {
    const canal = new MessageChannel();
    canales.push(canal);
    despacho.conectar(canal.port1);
    return new ClientePestana(canal.port2, config);
  };
  /** Una pestaña con su puerto espiado, y el canal (para hablarle como si fuera el SharedWorker). */
  const espiada = () => {
    const canal = new MessageChannel();
    canales.push(canal);
    despacho.conectar(canal.port1);
    const espia = new PuertoEspia(canal.port2);
    return {
      cliente: new ClientePestana(espia, { editor, kb: d.kb, url: "ws://falso" }),
      espia,
      canal,
    };
  };
  return { despacho, pestaña, espiada };
}

/** Abre un nodo en una pestaña con un lienzo en memoria. */
async function abrir(cliente: ClientePestana, id: string) {
  const { nodo, estado } = await cliente.abrir(id);
  const lienzo = new LienzoMemoria(estado);
  nodo.ligar(lienzo);
  return { nodo, lienzo };
}

function escribir(t: { nodo: NodoEnPestana; lienzo: LienzoMemoria }, pos: number, texto: string) {
  t.lienzo.dispatch({ changes: { from: Math.min(pos, t.lienzo.state.doc.length), insert: texto } });
  t.nodo.trasCambio();
}

const texto = (t: { lienzo: LienzoMemoria }) =>
  t.lienzo.state.doc.sliceString(0, t.lienzo.state.doc.length, "\n");

function demonio() {
  const d = new DemonioFalso("kb1", { n1: "uno\r\n", n2: "dos" }, HA);
  d.ponerMiembro(HB, "editor");
  return d;
}

describe("abrir una página que no está en la KB", () => {
  it("la negativa llega a la pestaña como PaginaFueraDeKb (la vista lo dice en palabras suyas)", async () => {
    const d = demonio();
    const { pestaña } = navegador(d, "editor-b");
    const c = pestaña();
    await abrir(c, "n1");
    await expect(c.abrir("no-esta")).rejects.toBeInstanceOf(PaginaFueraDeKb);
  });
});

describe("restaurar una versión (kb/history.rollback, firmado; ADR-116 P4 de MAE)", () => {
  type ToSign = { kb: string; node: string; seq: number; baseSeq: number; epoch: bigint };
  const fakeSigned = (o: ToSign) => ({
    kb_id: o.kb,
    node_id: o.node,
    seq: o.seq,
    base_seq: o.baseSeq,
    epoch: o.epoch.toString(),
    author: "SHA256:autora",
    author_pubkey: "AA==",
    issued_at: 1790000000,
    sig: "c2ln",
  });
  const withSigner = (
    d: DemonioFalso,
    signer: (o: ToSign) => ReturnType<typeof fakeSigned> | null,
  ) =>
    navegador(d, "editor-b", undefined, undefined, {
      firma: { debe: () => false, firmar: () => null, signRollback: signer },
    });

  it("lo firmado sale tal cual, con la KB y la época de la sesión; contesta el registro de la versión nueva", async () => {
    const d = demonio();
    const asked: ToSign[] = [];
    const { pestaña } = withSigner(d, (o) => {
      asked.push(o);
      return fakeSigned(o);
    });
    const c = pestaña();
    await abrir(c, "n1");
    await hasta(() => proveedores.at(-1)?.estado === "en-linea", 3000, "en línea");
    const r = await c.restoreVersion("n1", 2, 3);
    expect(r).toMatchObject({ kind: "rollback", restored_from: 2, seq: 4 });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ kb: "kb1", node: "n1", seq: 2, baseSeq: 3 });
    expect(typeof asked[0]?.epoch).toBe("bigint");
    expect(d.rollbacks).toEqual([fakeSigned(asked[0] as ToSign)]);
  });

  it("sin la clave abierta: no sale nada, y se dice que la abra", async () => {
    const d = demonio();
    const { pestaña } = withSigner(d, () => null);
    const c = pestaña();
    await abrir(c, "n1");
    await hasta(() => proveedores.at(-1)?.estado === "en-linea", 3000, "en línea");
    const e = await c.restoreVersion("n1", 2, 3).then(
      () => undefined,
      (x: unknown) => x,
    );
    // Con su kind (no por el texto).
    expect(e).toBeInstanceOf(ErrorDeLectura);
    expect((e as ErrorDeLectura).kind).toBe("key_not_open");
    expect(KIND_CLAVE_CERRADA).toBe("key_not_open");
    expect(d.rollbacks).toEqual([]);
  });

  it("una petición que no es (la versión 0, la restaurada no antes que la última, sin página): no sale", async () => {
    const d = demonio();
    const { pestaña } = withSigner(d, fakeSigned);
    const c = pestaña();
    await abrir(c, "n1");
    await hasta(() => proveedores.at(-1)?.estado === "en-linea", 3000, "en línea");
    const puerto = canales.at(-1)?.port2;
    puerto?.postMessage({ t: "restore", id: 801, node: "n1", seq: 0, baseSeq: 3 });
    puerto?.postMessage({ t: "restore", id: 802, node: "n1", seq: 3, baseSeq: 3 });
    puerto?.postMessage({ t: "restore", id: 803, node: "", seq: 1, baseSeq: 3 });
    puerto?.postMessage({ t: "restore", id: 804, node: "n1", seq: 1.5, baseSeq: 3 });
    await new Promise((r) => setTimeout(r, 300));
    expect(d.rollbacks).toEqual([]);
  });

  it("sin conexión, restaurar y crear una página llegan con kind «no_connection», como las lecturas", async () => {
    const d = demonio();
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, {
      espera: () => 60_000,
      firma: { debe: () => false, firmar: () => null, signRollback: fakeSigned },
    });
    const c = pestaña();
    await abrir(c, "n1");
    await hasta(() => proveedores.at(-1)?.estado === "en-linea", 3000, "en línea");
    d.retenerJoin = new Promise(() => undefined);
    d.cortar(HB);
    await hasta(() => proveedores.at(-1)?.estado === "sin-conexion", 3000, "sin conexión");
    const fallo = (x: Promise<unknown>) =>
      x.then(
        () => undefined,
        (e: unknown) => e,
      );
    for (const e of [
      await fallo(c.restoreVersion("n1", 2, 3)),
      await fallo(c.crearPagina("Nueva")),
    ]) {
      expect(e).toBeInstanceOf(ErrorDeLectura);
      expect((e as ErrorDeLectura).kind).toBe("no_connection");
    }
    expect(d.rollbacks).toEqual([]);
  });

  it("restaurar que el demonio hizo sin que llegara la respuesta: «no_answer», no «no se restauró»", async () => {
    // El demonio aplica la restauración y la conexión cae antes de contestar: no se sabe si se hizo,
    // y decir «no se restauró» sería falso.
    const d = demonio();
    d.cortarTrasRollback = HB;
    const { pestaña } = withSigner(d, fakeSigned);
    const c = pestaña();
    await abrir(c, "n1");
    await hasta(() => proveedores.at(-1)?.estado === "en-linea", 3000, "en línea");
    const e = await c.restoreVersion("n1", 2, 3).then(
      () => undefined,
      (x: unknown) => x,
    );
    expect(d.rollbacks).toHaveLength(1);
    expect(d.latestVersion).toBe(4);
    expect(e).toBeInstanceOf(ErrorDeLectura);
    expect((e as ErrorDeLectura).kind).toBe("no_answer");
  });

  it("si la página cambió mientras tanto, la negativa llega con su kind (stale_version)", async () => {
    const d = demonio();
    d.latestVersion = 5;
    const { pestaña } = withSigner(d, fakeSigned);
    const c = pestaña();
    await abrir(c, "n1");
    await hasta(() => proveedores.at(-1)?.estado === "en-linea", 3000, "en línea");
    const e = await c.restoreVersion("n1", 2, 3).then(
      () => undefined,
      (x: unknown) => x,
    );
    expect(e).toMatchObject({ kind: "stale_version" });
  });
});

describe("las páginas: crear, renombrar en la lista y borrar (ADR-036, enmienda 2, de MAE)", () => {
  it("crear en una KB org-literal-v1: la página nace completa; en una de MAE, sin ID ni org_header", async () => {
    for (const orgLiteral of [true, false]) {
      const d = demonio();
      if (orgLiteral) d.coleccion.getMap("collection").set("body_format", "org-literal-v1");
      const { pestaña } = navegador(d);
      const c = pestaña();
      await abrir(c, "n1");
      await hasta(() => proveedores.at(-1)?.estado === "en-linea", 3000, "en línea");
      const id = await c.crearPagina("Nueva");
      const nodo = d.nodos.get(id)?.getMap("node");
      expect(nodo, "la página, en el demonio").toBeDefined();
      expect((nodo?.get("props") as Y.Map<unknown>).toJSON()).toEqual(orgLiteral ? { ID: id } : {});
      expect(nodo?.has("org_header")).toBe(orgLiteral);
      expect(nodo?.get("schema_v")).toBe(orgLiteral ? "2" : undefined);
    }
  });

  it("crear: primero su contenido (sin listar) y después su alta con el título; llega al índice de la pestaña", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const c = pestaña();
    const indices: string[][] = [];
    c.alIndice = (nodos) => indices.push(nodos.map((n) => n.titulo));
    c.pedirIndice();
    await abrir(c, "n1");
    await hasta(() => proveedores.at(-1)?.estado === "en-linea", 3000, "en línea");
    const id = await c.crearPagina("Lista nueva");
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    // El contenido, en el demonio: el título y el cuerpo vacío.
    expect(d.titulo(id)).toBe("Lista nueva");
    expect(d.texto(id)).toBe("");
    expect(d.listas.map((l) => [l.metodo, l.params["node_id"], l.params["title"]])).toEqual([
      ["kb/collection_node_add", id, "Lista nueva"],
    ]);
    // Nunca al revés: una página listada sin contenido saldría vacía.
    expect(d.escrituras.filter((x) => x.endsWith(`:${id}`))).toEqual([
      `kb/node_update:${id}`,
      `kb/collection_node_add:${id}`,
    ]);
    await hasta(() => indices.at(-1)?.includes("Lista nueva") === true, 3000, "en el índice");
    // Renombrar en la lista (el título del contenido lo cambia la pestaña, como cualquier campo): un
    // alta del mismo id con el título nuevo.
    await c.renombrarEnLista(id, "Lista");
    expect(d.listas.at(-1)).toMatchObject({
      metodo: "kb/collection_node_add",
      params: { node_id: id, title: "Lista" },
    });
    // Borrar: sale de la lista, y del índice.
    await c.borrarPagina(id);
    expect(d.listas.at(-1)).toMatchObject({
      metodo: "kb/collection_node_remove",
      params: { node_id: id },
    });
    expect(d.listas.at(-1)?.params).not.toHaveProperty("title");
    await hasta(
      () => indices.at(-1)?.some((t) => t.startsWith("Lista")) === false,
      3000,
      "borrada",
    );
  });

  it("el título de la lista sigue al del contenido: tras una pausa, un solo alta con el título último", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const t = await abrir(pestaña(), "n1");
    await hasta(() => proveedores.at(-1)?.estado === "en-linea", 3000, "en línea");
    t.nodo.editarTitulo("n1", "Uno");
    t.nodo.editarTitulo("Uno", "Uno bis");
    await hasta(() => d.titulo("n1") === "Uno bis");
    // Antes de la pausa, nada en la lista; después, una vez, con el último.
    expect(d.listas).toEqual([]);
    await hasta(() => d.listas.length > 0, ESPERA_TITULO_LISTA_MS + 2000, "a la lista");
    await new Promise((r) => setTimeout(r, 300));
    expect(d.listas.map((l) => [l.metodo, l.params["node_id"], l.params["title"]])).toEqual([
      ["kb/collection_node_add", "n1", "Uno bis"],
    ]);
  });

  it("renombrar: el índice sigue al título enseguida (sin esperar al refresco periódico de los títulos)", async () => {
    const d = demonio();
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, {
      refrescoTitulosMs: 600_000,
    });
    const c = pestaña();
    const indices: string[][] = [];
    c.alIndice = (nodos) => indices.push(nodos.map((n) => n.titulo));
    c.pedirIndice();
    const t = await abrir(c, "n1");
    await hasta(() => proveedores.at(-1)?.estado === "en-linea", 3000, "en línea");
    await hasta(() => indices.length > 0, 3000, "el índice");
    // Como el editor: el título del contenido, y tras la pausa, el de la lista. Los nodos de la
    // colección no cambian: antes el índice esperaba al refresco periódico (aquí, 10 minutos).
    t.nodo.editarTitulo("n1", "Uno");
    await hasta(() => d.titulo("n1") === "Uno");
    await hasta(() => d.listas.length > 0, ESPERA_TITULO_LISTA_MS + 2000, "a la lista");
    await hasta(
      () => indices.at(-1)?.includes("Uno") === true,
      3000,
      "el título nuevo en el índice",
    );
  });

  it("el alta de un título que no contesta a tiempo (se corta y se vuelve) sale otra vez al volver la conexión", async () => {
    const d = demonio();
    d.callarUnaAlta = true;
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, { plazoMs: 100 });
    const t = await abrir(pestaña(), "n1");
    await hasta(() => proveedores.at(-1)?.estado === "en-linea", 3000, "en línea");
    t.nodo.editarTitulo("n1", "Uno");
    await hasta(() => d.titulo("n1") === "Uno");
    // La primera alta no contesta: el cliente la da por perdida y se reconecta. Al volver, sale otra
    // vez (sin esperar a otro cambio del título; antes se quedaba esperando a la clave o a la sesión).
    await hasta(() => d.listas.length >= 2, ESPERA_TITULO_LISTA_MS + 3000, "otra vez a la lista");
    expect(d.listas.map((l) => [l.metodo, l.params["node_id"], l.params["title"]])).toEqual([
      ["kb/collection_node_add", "n1", "Uno"],
      ["kb/collection_node_add", "n1", "Uno"],
    ]);
    expect(d.conexiones).toBeGreaterThan(1);
  });

  it("una petición de página que no es crear, renombrar ni borrar (o sin lo suyo) no sale: nunca se toma por un borrado", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const c = pestaña();
    await abrir(c, "n1");
    await hasta(() => proveedores.at(-1)?.estado === "en-linea", 3000, "en línea");
    const puerto = canales.at(-1)?.port2;
    puerto?.postMessage({ t: "pagina", id: 901, accion: "otra", nodo: "n2" });
    puerto?.postMessage({ t: "pagina", id: 902, accion: "borrar", nodo: 7 });
    puerto?.postMessage({ t: "pagina", id: 903, accion: "renombrar", nodo: "n2" });
    puerto?.postMessage({ t: "pagina", id: 904, accion: "crear", titulo: "" });
    await new Promise((r) => setTimeout(r, 300));
    expect(d.listas).toEqual([]);
    expect(d.escrituras.filter((x) => x.startsWith("kb/collection"))).toEqual([]);
  });

  it("borrar una página con un título por listar: después no se da de alta otra vez", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const c = pestaña();
    const t = await abrir(c, "n1");
    await hasta(() => proveedores.at(-1)?.estado === "en-linea", 3000, "en línea");
    t.nodo.editarTitulo("n1", "Uno");
    await hasta(() => d.titulo("n1") === "Uno");
    await c.borrarPagina("n1");
    await new Promise((r) => setTimeout(r, ESPERA_TITULO_LISTA_MS + 500));
    expect(d.listas.map((l) => [l.metodo, l.params["node_id"]])).toEqual([
      ["kb/collection_node_remove", "n1"],
    ]);
  });

  it("si MAE niega el título nuevo en la lista, la página lo sabe (y no se reintenta solo)", async () => {
    const d = demonio();
    d.negarLista = { message: "signature does not verify", kind: "signature_invalid" };
    const { pestaña } = navegador(d);
    const t = await abrir(pestaña(), "n1");
    await hasta(() => proveedores.at(-1)?.estado === "en-linea", 3000, "en línea");
    const avisos: (string | null)[] = [];
    t.nodo.alTituloLista = (e) => avisos.push(e);
    t.nodo.editarTitulo("n1", "Uno");
    await hasta(() => avisos.length > 0, ESPERA_TITULO_LISTA_MS + 2000, "el aviso");
    expect(avisos).toEqual(["signature does not verify"]);
    await new Promise((r) => setTimeout(r, ESPERA_TITULO_LISTA_MS + 300));
    expect(d.listas).toHaveLength(1);
    // Cuando sí lo acepta (el título siguiente), el aviso se quita.
    d.negarLista = undefined;
    t.nodo.editarTitulo("Uno", "Uno bis");
    await hasta(() => avisos.length > 1, ESPERA_TITULO_LISTA_MS + 2000, "el aviso quitado");
    expect(avisos.at(-1)).toBeNull();
  });

  it("borrar una página con revisiones: MAE lo niega (invalid_transition) y la pestaña lo sabe por su kind", async () => {
    const d = demonio();
    d.conRevisiones.add("n2");
    const { pestaña } = navegador(d);
    const c = pestaña();
    await abrir(c, "n1");
    await hasta(() => proveedores.at(-1)?.estado === "en-linea", 3000, "en línea");
    const e = await c.borrarPagina("n2").then(
      () => undefined,
      (x: unknown) => x,
    );
    expect(e).toBeInstanceOf(ErrorDeLectura);
    expect((e as ErrorDeLectura).kind).toBe("invalid_transition");
  });
});

describe("pestañas y SharedWorker", () => {
  it("una lectura por la sesión (el historial): llega al demonio con la KB de la sesión, aunque la pestaña diga otra; contesta a esa pestaña", async () => {
    const d = demonio();
    d.lecturas.set("kb/history.list", (p) => ({
      result: { versions: [{ seq: 1 }], next: null, eco: p },
    }));
    const { pestaña } = navegador(d);
    const c = pestaña();
    await abrir(c, "n1");
    await hasta(() => proveedores.at(-1)?.estado === "en-linea", 3000, "en línea");
    const r = await c.leer("kb/history.list", { kb_id: "otra-kb", node_id: "n1", limit: 5 });
    expect(r).toMatchObject({ versions: [{ seq: 1 }], next: null });
    expect(d.leidas).toEqual([
      { metodo: "kb/history.list", params: { kb_id: "kb1", node_id: "n1", limit: 5 } },
    ]);
  });

  it("el grafo de la KB (kb/query.graph, la columna derecha): pasa por la sesión, con la KB de la sesión y nada más", async () => {
    const d = demonio();
    d.lecturas.set("kb/query.graph", (p) => ({
      result: { kb_id: p["kb_id"], encryption: "none", nodes: ["n1"], edges: [] },
    }));
    const { pestaña } = navegador(d);
    const c = pestaña();
    await abrir(c, "n1");
    await hasta(() => proveedores.at(-1)?.estado === "en-linea", 3000, "en línea");
    const r = await c.leer("kb/query.graph", { kb_id: "otra-kb" });
    expect(r).toMatchObject({ kb_id: "kb1", nodes: ["n1"], edges: [] });
    expect(d.leidas).toEqual([{ metodo: "kb/query.graph", params: { kb_id: "kb1" } }]);
  });

  it("la búsqueda en el texto de la KB (kb/query.search, el buscador): pasa por la sesión, con la KB de la sesión aunque la pestaña diga otra", async () => {
    const d = demonio();
    d.lecturas.set("kb/query.search", (p) => ({
      result: {
        kb_id: p["kb_id"],
        results: [{ id: "n1", title: "Uno", excerpt: "uno" }],
        scanned: 1,
        total: 1,
        truncated: false,
      },
    }));
    const { pestaña } = navegador(d);
    const c = pestaña();
    await abrir(c, "n1");
    await hasta(() => proveedores.at(-1)?.estado === "en-linea", 3000, "en línea");
    const r = await c.leer("kb/query.search", { kb_id: "otra-kb", query: "uno" });
    expect(r).toMatchObject({ kb_id: "kb1", results: [{ id: "n1" }] });
    expect(d.leidas).toEqual([
      { metodo: "kb/query.search", params: { kb_id: "kb1", query: "uno" } },
    ]);
  });

  it("las lecturas por la sesión son estas y solo estas (ninguna escribe)", () => {
    expect([...LECTURAS_POR_SESION].sort()).toEqual([
      "kb/history.diff",
      "kb/history.get",
      "kb/history.list",
      "kb/query.get",
      "kb/query.graph",
      "kb/query.links",
      "kb/query.search",
      "kb/query.titles",
    ]);
  });

  it("lo que no es una lectura permitida no llega al demonio; una negativa del demonio llega con su kind", async () => {
    const d = demonio();
    d.lecturas.set("kb/history.get", () => ({
      error: { message: "not a member", kind: "not_member" },
    }));
    const { pestaña } = navegador(d);
    const c = pestaña();
    await abrir(c, "n1");
    await hasta(() => proveedores.at(-1)?.estado === "en-linea", 3000, "en línea");
    await expect(c.leer("kb/node_update", { node_id: "n1", update: "" })).rejects.toThrow(
      "no es una lectura permitida",
    );
    expect(d.leidas).toEqual([]);
    const e = await c.leer("kb/history.get", { node_id: "n1", seq: 1 }).then(
      () => undefined,
      (x: unknown) => x,
    );
    expect(e).toBeInstanceOf(ErrorDeLectura);
    expect((e as ErrorDeLectura).kind).toBe("not_member");
  });

  // Los dos momentos sin conexión, cada uno fijado: con la espera de reconexión a 5 ms, cuál veía la
  // lectura dependía de la carga de la máquina.
  it.each([
    { momento: "antes de reconectar", espera: 60_000, uniones: 1 },
    { momento: "reconectado y aún en el saludo (kb/join)", espera: 5, uniones: 2 },
  ])(
    "una lectura sin conexión ($momento) llega con kind «no_connection», que la interfaz dice en su idioma",
    async ({ espera, uniones }) => {
      const d = demonio();
      const { pestaña } = navegador(d, "editor-b", undefined, undefined, { espera: () => espera });
      const c = pestaña();
      await abrir(c, "n1");
      await hasta(() => proveedores.at(-1)?.estado === "en-linea", 3000, "en línea");
      d.retenerJoin = new Promise(() => undefined);
      d.cortar(HB);
      await hasta(
        () => proveedores.at(-1)?.estado === "sin-conexion" && d.uniones.length === uniones,
        3000,
        "sin conexión",
      );
      const e = await c.leer("kb/query.search", { query: "uno" }).then(
        () => undefined,
        (x: unknown) => x,
      );
      expect((e as ErrorDeLectura).kind).toBe("no_connection");
      expect(d.leidas).toEqual([]);
      expect(d.peticiones.map((p) => p.metodo)).not.toContain("kb/query.search");
    },
  );

  it("cada pestaña sabe si hay algo sin mandar («pendiente» en el estado): sin conexión, en cuanto se escribe; al llegar, que no (la página lo dice y avisa antes de irse)", async () => {
    const d = demonio();
    const { espiada } = navegador(d);
    const { cliente, espia } = espiada();
    const t = await abrir(cliente, "n2");
    const pendientes = () =>
      espia.recibidos
        .filter(
          (m): m is { t: string; pendiente?: boolean } => (m as { t?: unknown }).t === "estado",
        )
        .map((m) => m.pendiente);
    await hasta(() => proveedores.at(-1)?.estado === "en-linea", 3000, "en línea");
    let soltar: () => void = () => undefined;
    d.retenerJoin = new Promise((r) => (soltar = r));
    d.cortar(HB);
    await hasta(() => proveedores.at(-1)?.estado === "sin-conexion", 3000, "sin conexión");
    escribir(t, 3, " más");
    await hasta(() => pendientes().at(-1) === true, 3000, "pendiente");
    d.retenerJoin = undefined;
    soltar();
    await hasta(() => d.texto("n2") === "dos más" && pendientes().at(-1) === false, 3000, "llegó");
  });

  it("hayPendiente: lo escrito y aún sin mandar, hasta que llega (con él, la pestaña entra en una ventana aparte: sesion.ts)", async () => {
    const d = demonio();
    const { despacho, pestaña } = navegador(d);
    const t = await abrir(pestaña(), "n2");
    await hasta(() => proveedores.at(-1)?.estado === "en-linea", 3000, "en línea");
    expect(despacho.hayPendiente).toBe(false);
    // Sin conexión (la reconexión espera en kb/join): lo escrito se queda sin mandar.
    let soltar: () => void = () => undefined;
    d.retenerJoin = new Promise((r) => (soltar = r));
    d.cortar(HB);
    escribir(t, 3, " más");
    await hasta(() => despacho.hayPendiente, 3000, "pendiente");
    await new Promise((r) => setTimeout(r, 30));
    expect(despacho.hayPendiente).toBe(true);
    d.retenerJoin = undefined;
    soltar();
    await hasta(() => !despacho.hayPendiente && d.texto("n2") === "dos más", 3000, "mandado");
  });

  it("dos pestañas del mismo navegador escriben a la vez en un nodo y convergen con el demonio", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const [t1, t2] = await Promise.all([abrir(pestaña(), "n1"), abrir(pestaña(), "n1")]);
    expect(texto(t1)).toBe("uno\r\n");
    let semilla = 3;
    const azar = (n: number) => {
      semilla = (semilla * 1103515245 + 12345) % 2 ** 31;
      return semilla % n;
    };
    const trozos = ["x", "\r", "𝄞", "ñ", "\r\n"];
    let escrito = 0;
    for (let i = 0; i < 40; i++) {
      const t = azar(2) === 0 ? t1 : t2;
      let pos = azar(t.lienzo.state.doc.length + 1);
      const c = texto(t).charCodeAt(pos - 1);
      if (c >= 0xd800 && c <= 0xdbff) pos++;
      const trozo = trozos[azar(trozos.length)] ?? "x";
      escribir(t, pos, trozo);
      escrito += trozo.length;
      if (azar(4) === 0) await new Promise((r) => setTimeout(r, 1));
    }
    await hasta(() => texto(t1) === d.texto("n1") && texto(t2) === d.texto("n1"));
    expect(d.texto("n1").length).toBe("uno\r\n".length + escrito);
    // Las dos pestañas escriben con el identificador del editor, no con uno propio: el demonio de
    // mentira aplica la valla de época y no rechazó nada.
    expect(d.updates.every((u) => u.huella === HB)).toBe(true);
  });

  it("lo que escribe una pestaña le llega a la otra", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const t1 = await abrir(pestaña(), "n2");
    const t2 = await abrir(pestaña(), "n2");
    escribir(t1, 0, "hola ");
    await hasta(() => texto(t2) === "hola dos");
  });

  it("una pestaña tan atrás que lo suyo se olvidó recarga el texto", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const t1 = await abrir(pestaña(), "n2");
    const t2 = await abrir(pestaña(), "n2");
    for (const c of ["a", "b", "c"]) escribir(t2, 0, c);
    await hasta(() => texto(t1) === "cbados");
    // Se olvida todo (como si t1 hubiera dicho que ya lo tenía) y t1 empuja sobre una versión vieja.
    const nodo = await proveedores[0]?.abrirNodo("n2");
    nodo?.autoridad.recortar(nodo.autoridad.version);
    t1.lienzo.setState(t1.nodo.estadoInicial("dos", 0));
    escribir(t1, 0, "z");
    // La pestaña recarga del SharedWorker, que puede ir por delante del demonio: se espera a los dos.
    // Si la "z" hubiera salido, lo vería la escritura de después ("ycbados").
    await hasta(() => texto(t1) === "cbados" && d.texto("n2") === "cbados");
    // Y tras recargar, lo que escribe sale.
    escribir(t1, 0, "y");
    await hasta(() => d.texto("n2") === "ycbados");
  });

  it("si el editor pasa a lector, la pestaña queda de solo lectura; al volver, escribe", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const t = await abrir(pestaña(), "n1");
    const modos: boolean[] = [];
    t.nodo.alCambiarModo = (m) => modos.push(m.soloLectura);
    d.ponerMiembro(HB, "viewer");
    await hasta(() => t.lienzo.state.readOnly);
    d.ponerMiembro(HB, "editor");
    await hasta(() => !t.lienzo.state.readOnly);
    escribir(t, 0, "otra vez ");
    // El demonio lo aplica antes de contestar: en línea, cuando llega la respuesta.
    await hasta(
      () => d.texto("n1") === "otra vez uno\r\n" && proveedores[0]?.estado === "en-linea",
    );
    expect(modos).toEqual([true, false]);
  });

  it("un nodo quitado se para en la pestaña, con su texto; la pestaña queda de solo lectura", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const t = await abrir(pestaña(), "n2");
    escribir(t, 0, "mío ");
    await hasta(() => d.texto("n2") === "mío dos");
    d.quitarNodo("n2");
    await hasta(() => t.nodo.modo.parado?.motivo === "retirado");
    expect(t.lienzo.state.readOnly).toBe(true);
    expect(texto(t)).toBe("mío dos");
  });

  it("lo que ya tienen todas las pestañas se olvida", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const t1 = await abrir(pestaña(), "n1");
    const t2 = await abrir(pestaña(), "n1");
    for (const c of ["a", "b", "c", "d"]) escribir(t1, 0, c);
    await hasta(() => texto(t2) === "dcbauno\r\n");
    const nodo = await proveedores[0]?.abrirNodo("n1");
    await hasta(() => (nodo?.autoridad.versionMinima ?? 0) > 0);
    expect(nodo?.autoridad.versionMinima).toBeLessThanOrEqual(nodo?.autoridad.version ?? 0);
  });

  it("una pestaña con otro editor u otra KB que el SharedWorker queda bloqueada", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const buena = pestaña();
    await abrir(buena, "n1");
    const mala = pestaña({ editor: "editor-a", kb: d.kb, url: "ws://falso" });
    await hasta(() => mala.estado.estado === "bloqueado");
    expect(mala.estado.detalle).toMatch(/otro editor/);
  });

  it("una pestaña lenta con algo sin mandar no lo pierde: se olvida solo lo que ya tienen todas", async () => {
    const d = demonio();
    const { pestaña, espiada } = navegador(d);
    const t1 = await abrir(pestaña(), "n2");
    const lenta = espiada();
    const t2 = await abrir(lenta.cliente, "n2");
    // t2 está ocupada: lo que manda (su cambio) y lo que le llega se quedan retenidos. Va atrás.
    lenta.espia.retener = true;
    escribir(t2, 0, "lento ");
    for (const c of ["a", "b", "c"]) escribir(t1, t1.lienzo.state.doc.length, c);
    await hasta(() => d.texto("n2") === "dosabc");
    await new Promise((r) => setTimeout(r, 20));
    lenta.espia.soltar();
    // Se despierta y sigue escribiendo enseguida. Si el SharedWorker hubiera olvidado lo que t2 no
    // había visto, la mandaría recargar, y lo escrito antes de que la recarga llegue se perdería.
    escribir(t2, 0, "X");
    await hasta(() => d.texto("n2") === "Xlento dosabc");
    await hasta(() => texto(t1) === "Xlento dosabc" && texto(t2) === "Xlento dosabc");
  });

  it("una pestaña tiene un solo empujón en vuelo: lo que escribe mientras, va en el siguiente", async () => {
    const d = demonio();
    const { espiada } = navegador(d);
    const p = espiada();
    const t = await abrir(p.cliente, "n1");
    escribir(t, 0, "a");
    escribir(t, 1, "b");
    escribir(t, 2, "c");
    expect(p.espia.enviados.filter((m) => m.t === "empujar")).toHaveLength(1);
    await hasta(() => d.texto("n1") === "abcuno\r\n");
  });

  it("si llegan cambios con un hueco, la pestaña pide lo que le falta en vez de aplicarlos", async () => {
    const d = demonio();
    const { espiada } = navegador(d);
    const p = espiada();
    const t = await abrir(p.cliente, "n1");
    // Como si el SharedWorker mandara cambios de más adelante (le falta lo de en medio).
    p.canal.port1.postMessage({
      t: "cambios",
      nodo: "n1",
      desde: 5,
      cambios: [{ changes: [[0, "BASURA"], 5], clientID: "otro" }],
    });
    await hasta(() => p.espia.enviados.some((m) => m.t === "traer"));
    escribir(t, 0, "bien ");
    await hasta(() => d.texto("n1") === "bien uno\r\n");
    await hasta(() => texto(t) === "bien uno\r\n");
  });

  it("lo rechazado porque el nodo pasó a solo lectura se manda cuando vuelve a aceptar", async () => {
    const d = demonio();
    const { espiada } = navegador(d);
    const p = espiada();
    const t = await abrir(p.cliente, "n1");
    // La pestaña aún no sabe que el editor pasó a lector: escribe, y el SharedWorker lo rechaza.
    p.espia.retener = true;
    d.ponerMiembro(HB, "viewer");
    await hasta(() => proveedores[0]?.estado === "en-linea" && d.miembro(HB)?.role === "viewer");
    await new Promise((r) => setTimeout(r, 30));
    escribir(t, 0, "antes ");
    p.espia.soltar();
    await hasta(() => t.lienzo.state.readOnly);
    // Vuelve a ser editor: lo que tenía sale solo.
    d.ponerMiembro(HB, "editor");
    await hasta(() => d.texto("n1") === "antes uno\r\n");
    expect(texto(t)).toBe("antes uno\r\n");
  });

  it("un cambio que no se aceptará nunca recarga la pestaña, lo dice, y la pestaña sigue", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const t = await abrir(pestaña(), "n2");
    const avisos: string[] = [];
    t.nodo.alAviso = (m) => avisos.push(m);
    const id = t.nodo.clientID;
    // Una mitad de un carácter suelta: la autoridad no la acepta (Yjs la cambiaría por U+FFFD).
    escribir(t, 0, "\ud834");
    await hasta(() => avisos.length === 1);
    expect(avisos[0]).toMatch(/se perdieron/);
    expect(texto(t)).toBe("dos");
    // Tras recargar, otro clientID de collab, y lo que escribe llega.
    expect(t.nodo.clientID).not.toBe(id);
    escribir(t, 0, "bien ");
    await hasta(() => d.texto("n2") === "bien dos");
  });

  it("una pestaña rechazada al saludar no puede abrir nodos", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    await abrir(pestaña(), "n1");
    const mala = pestaña({ editor: "editor-a", kb: "otra-kb", url: "ws://falso" });
    await hasta(() => mala.estado.estado === "bloqueado");
    await expect(mala.abrir("n2")).rejects.toThrow(/otro editor/);
    // Lo que espera respuesta la tiene, también restaurar: no se queda colgada.
    await expect(mala.restoreVersion("n2", 1, 2)).rejects.toThrow(/otro editor/);
  });

  it("cerrar un nodo mientras se abre no deja fijado lo que se puede olvidar", async () => {
    const d = demonio();
    const { pestaña, espiada } = navegador(d);
    await abrir(pestaña(), "n1");
    // Una pestaña pide n2 (que aún hay que traer del demonio) y lo cierra antes de tenerlo.
    const p = espiada();
    void p.cliente.abrir("n2").catch(() => undefined);
    p.cliente.cerrar("n2");
    await hasta(() => d.peticiones.some((x) => x.metodo === "kb/node_fetch" && x.huella === HB));
    const t = await abrir(pestaña(), "n2");
    for (const c of ["a", "b", "c"]) escribir(t, 0, c);
    await hasta(() => d.texto("n2") === "cbados");
    const nodo = await proveedores[0]?.abrirNodo("n2");
    await hasta(() => (nodo?.autoridad.versionMinima ?? 0) > 0);
  });

  it("una recarga con un empujón en vuelo deja volver a mandar", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const t = await abrir(pestaña(), "n2");
    const antes = texto(t);
    const version = t.nodo.estado ? getSyncedVersion(t.nodo.estado) : 0;
    escribir(t, 0, "a");
    // Llega una recarga antes de la confirmación (con el texto de antes): lo de "a" vuelve como
    // cambio de otro (otro clientID), y lo que se escriba después tiene que salir.
    t.nodo.recibir({ t: "recargar", nodo: "n2", texto: antes, version });
    await hasta(() => texto(t) === "ados");
    escribir(t, 0, "b");
    await hasta(() => d.texto("n2") === "bados");
  });

  it("una pestaña muerta (sin adios) no hace crecer el registro sin fin: pasado el tope se recorta", async () => {
    const d = demonio();
    const { pestaña, espiada } = navegador(d, "editor-b", 3);
    const t = await abrir(pestaña(), "n2");
    const muerta = espiada();
    await abrir(muerta.cliente, "n2");
    muerta.espia.retener = true;
    for (let i = 0; i < 10; i++) escribir(t, t.lienzo.state.doc.length, String(i));
    await hasta(() => d.texto("n2") === "dos0123456789");
    const nodo = await proveedores[0]?.abrirNodo("n2");
    const a = nodo?.autoridad;
    expect((a?.version ?? 0) - (a?.versionMinima ?? 0)).toBeLessThanOrEqual(3);
  });

  it("lo que llega entre abrir y ligar no se pierde", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const t1 = await abrir(pestaña(), "n2");
    const c2 = pestaña();
    const { nodo, estado } = await c2.abrir("n2");
    escribir(t1, 0, "entretanto ");
    await hasta(() => d.texto("n2") === "entretanto dos");
    await new Promise((r) => setTimeout(r, 20));
    const lienzo = new LienzoMemoria(estado);
    nodo.ligar(lienzo);
    expect(texto({ lienzo })).toBe("entretanto dos");
  });

  it("abrir el mismo nodo dos veces a la vez en una pestaña se rechaza", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const c = pestaña();
    const primero = c.abrir("n1");
    await expect(c.abrir("n1")).rejects.toThrow(/ya está abierto/);
    await expect(primero).resolves.toBeDefined();
  });

  it("un cambio que no cuadra con el texto de la pestaña la hace recargar, no la atasca", async () => {
    const d = demonio();
    const { espiada } = navegador(d);
    const p = espiada();
    const t = await abrir(p.cliente, "n1");
    const avisos: string[] = [];
    t.nodo.alAviso = (m) => avisos.push(m);
    // Un cambio para un texto de otra longitud, en la versión que toca: receiveUpdates lanza.
    p.canal.port1.postMessage({
      t: "cambios",
      nodo: "n1",
      desde: 0,
      cambios: [{ changes: [[0, "X"], 99], clientID: "otro" }],
    });
    await hasta(() => avisos.length > 0);
    expect(p.espia.enviados.some((m) => m.t === "traer" && m.version === -1)).toBe(true);
    escribir(t, 0, "sigue ");
    await hasta(() => d.texto("n1") === "sigue uno\r\n" && texto(t) === "sigue uno\r\n");
  });

  it("lo que llega de otras pestañas no hace salir otra vez lo que está en vuelo", async () => {
    const d = demonio();
    const { pestaña, espiada } = navegador(d);
    const otra = await abrir(pestaña(), "n2");
    const p = espiada();
    const t = await abrir(p.cliente, "n2");
    let soltar: () => void = () => undefined;
    d.retenerRespuestaUpdate = new Promise((r) => (soltar = r));
    escribir(t, 0, "t ");
    for (const c of ["a", "b", "c"]) escribir(otra, otra.lienzo.state.doc.length, c);
    await hasta(() => texto(t).endsWith("abc"));
    expect(p.espia.enviados.filter((m) => m.t === "empujar")).toHaveLength(1);
    d.retenerRespuestaUpdate = undefined;
    soltar();
    await hasta(() => d.texto("n2") === "t dosabc");
  });
});

describe("los nodos que ya no tiene ninguna pestaña dejan el proveedor", () => {
  const GRACIA = 30;
  const tres = () => {
    const d = new DemonioFalso("kb1", { n1: "uno", n2: "dos", n3: "tres" }, HA);
    d.ponerMiembro(HB, "editor");
    return d;
  };
  /** Los nodos que el proveedor tiene abiertos (privado: es lo que se prueba). */
  const tiene = () =>
    [...(proveedores[0] as unknown as { nodos: Map<string, unknown> }).nodos.keys()].sort();
  /**
   * Con el reloj falso (setTimeout, clearTimeout y Date): los mensajes entre pestañas y SharedWorker
   * (MessageChannel) siguen de verdad, y el reloj avanza de milisegundo en milisegundo. Así «no se
   * suelta» se mira muy pasada la gracia sin esperarla.
   */
  const correr = async (ms: number) => {
    for (let t = 0; t < ms; t++) {
      await new Promise((r) => setImmediate(r));
      await vi.advanceTimersByTimeAsync(1);
    }
  };
  const hastaConReloj = async (cond: () => boolean, que: string, ms = 3000) => {
    for (let t = 0; !cond(); t++) {
      if (t > ms) throw new Error(`no llegó a tiempo: ${que}`);
      await correr(1);
    }
  };
  /** Cien veces la gracia: una liberación tardía también se ve. */
  const pasaLaGracia = () => correr(GRACIA * 100);
  const traidas = (d: DemonioFalso, conexion: number) =>
    d.peticiones.filter((x) => x.conexion === conexion && x.metodo === "kb/node_fetch").length;

  it("cerradas sus pestañas (cerrar o adios), no queda ninguno, y al reconectar no se trae ninguno", async () => {
    const d = tres();
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, {
      graciaLiberarMs: GRACIA,
    });
    const a = pestaña();
    const b = pestaña();
    await abrir(a, "n1");
    await abrir(a, "n2");
    await abrir(b, "n3");
    expect(tiene()).toEqual(["n1", "n2", "n3"]);
    a.cerrar("n1");
    a.cerrar("n2");
    b.adios();
    await hasta(() => tiene().length === 0, 2000, "se sueltan");
    d.cortar(HB);
    await hasta(() => d.conexiones === 2 && proveedores[0]?.estado === "en-linea");
    expect(traidas(d, 2)).toBe(0);
  });

  it("el que otra pestaña tiene, y el que tiene texto sin mandar, se quedan; este se suelta al salir", async () => {
    try {
      await quedanYSeSuelta();
    } finally {
      vi.useRealTimers();
    }
  });

  async function quedanYSeSuelta() {
    const d = tres();
    let sinClave = true;
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, {
      graciaLiberarMs: GRACIA,
      firma: { debe: () => sinClave, firmar: () => null },
    });
    const a = pestaña();
    const b = pestaña();
    await abrir(a, "n1");
    await abrir(b, "n1");
    const dos = await abrir(a, "n2");
    await abrir(a, "n3");
    escribir(dos, 0, "sin mandar ");
    await hasta(() => proveedores[0]?.hayPendiente === true);
    // Abiertos con el reloj de verdad; desde aquí (las liberaciones, la reconexión), el falso.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    a.cerrar("n1");
    a.cerrar("n2");
    a.cerrar("n3");
    await hastaConReloj(() => !tiene().includes("n3"), "n3 se suelta");
    await pasaLaGracia();
    expect(tiene()).toEqual(["n1", "n2"]);
    d.cortar(HB);
    await hastaConReloj(() => d.conexiones === 2 && traidas(d, 2) === 2, "reconecta y los trae");
    await pasaLaGracia();
    expect(traidas(d, 2)).toBe(2);
    expect(tiene()).toEqual(["n1", "n2"]);
    sinClave = false;
    proveedores[0]?.mandarPendientes();
    await hastaConReloj(() => d.texto("n2") === "sin mandar dos", "se manda");
    await hastaConReloj(() => tiene().join() === "n1", "n2 se suelta ya mandado");
  }

  it("cerrado mientras se abría: también se suelta", async () => {
    const d = tres();
    const { despacho, pestaña } = navegador(d, "editor-b", undefined, undefined, {
      graciaLiberarMs: GRACIA,
    });
    const a = pestaña();
    await abrir(a, "n1");
    // Lo que entra en los nodos del proveedor: n2 tiene que llegar a entrar (si no, «se suelta» se
    // cumpliría sin haber soltado nada).
    const nodos = (proveedores[0] as unknown as { nodos: Map<string, unknown> }).nodos;
    const entraron: string[] = [];
    const poner = nodos.set.bind(nodos);
    nodos.set = (k: string, v: unknown) => {
      entraron.push(k);
      return poner(k, v);
    };
    const abriendo = () =>
      [...(despacho as unknown as { pestanas: Set<{ abriendo: Set<string> }> }).pestanas].some(
        (q) => q.abriendo.has("n2"),
      );
    // El nodo, retenido en el demonio hasta que la pestaña lo haya cerrado.
    let soltar: () => void = () => undefined;
    d.retenerFetch = new Promise((r) => (soltar = r));
    void a.abrir("n2").catch(() => undefined);
    await hasta(() => traidas(d, 1) === 2 && abriendo());
    a.cerrar("n2");
    await hasta(() => !abriendo(), 2000, "el cierre llega al SharedWorker");
    expect(entraron).not.toContain("n2");
    d.retenerFetch = undefined;
    soltar();
    await hasta(() => entraron.includes("n2"), 2000, "n2 llega a abrirse");
    await hasta(() => tiene().join() === "n1", 2000, "n2 se suelta");
  });
});

describe("presencia", () => {
  const avisos = (d: DemonioFalso, huella: string) =>
    d.peticiones.filter((x) => x.huella === huella && x.metodo === "sync/awareness").length;

  /** Dos personas (dos navegadores) en n1. */
  async function dos(tiempos: Partial<TiemposPresencia>) {
    const d = demonio();
    const a = navegador(d, "editor-a", undefined, tiempos);
    const b = navegador(d, "editor-b", undefined, tiempos);
    const ca = a.pestaña();
    const cb = b.pestaña();
    const ta = await abrir(ca, "n1");
    const tb = await abrir(cb, "n1");
    return { d, a, b, ca, cb, ta, tb };
  }

  it("el cursor de la pestaña con el foco llega a la otra persona con su nombre y su selección, y se va si deja de llegar", async () => {
    const { ta, tb } = await dos({ minimo: 10, repetir: 60_000, caducidad: 300 });
    tb.lienzo.dispatch({ selection: { anchor: 1, head: 3 } });
    tb.nodo.trasCursor();
    await hasta(() => cursoresDe(ta.lienzo.state).length === 1);
    expect(cursoresDe(ta.lienzo.state)[0]).toMatchObject({ nombre: HB, anchor: 1, head: 3 });
    // Nada de lo suyo en su propia pestaña.
    expect(cursoresDe(tb.lienzo.state)).toEqual([]);
    // Sin noticias, se va.
    await hasta(() => cursoresDe(ta.lienzo.state).length === 0, 2000);
  });

  it("a lo más un aviso por `minimo`, y el último cursor es el que queda", async () => {
    const { d, ta, tb } = await dos({ minimo: 200, repetir: 60_000, caducidad: 60_000 });
    const antes = avisos(d, HB);
    // Cinco movimientos seguidos, sin esperar entre ellos: el primero sale enseguida y los demás se
    // juntan en uno, a los 200 de mínimo. A lo más dos avisos, sea cual sea la velocidad de la máquina
    // (con esperas entre ellos, una máquina lenta los repartía en más de 200 ms y daba tres, que la
    // regla también permite: 1 + ⌈tiempo / mínimo⌉).
    for (let i = 0; i <= 4; i++) {
      tb.lienzo.dispatch({ selection: { anchor: i } });
      tb.nodo.trasCursor();
    }
    await hasta(() => cursoresDe(ta.lienzo.state)[0]?.head === 4);
    expect(avisos(d, HB) - antes).toBeLessThanOrEqual(2);
  });

  it("entre dos avisos, al menos `minimo`: una máquina lenta solo los separa más", async () => {
    const { d, ta, tb } = await dos({ minimo: 200, repetir: 60_000, caducidad: 60_000 });
    const de = () => d.peticiones.filter((x) => x.huella === HB && x.metodo === "sync/awareness");
    const antes = de().length;
    tb.lienzo.dispatch({ selection: { anchor: 1 } });
    tb.nodo.trasCursor();
    await hasta(() => de().length === antes + 1);
    // Enseguida otro: no sale hasta pasado el mínimo desde el anterior.
    tb.lienzo.dispatch({ selection: { anchor: 2 } });
    tb.nodo.trasCursor();
    await hasta(() => de().length === antes + 2);
    await hasta(() => cursoresDe(ta.lienzo.state)[0]?.head === 2);
    const [primero, segundo] = de().slice(antes);
    // `en` es cuándo llegó al demonio, no cuándo salió: con la mitad del mínimo, un retraso de la
    // entrega (hasta 100 ms) no la tumba, y un aviso que no espera (≈ 0 ms) sí.
    expect((segundo?.en ?? 0) - (primero?.en ?? 0)).toBeGreaterThanOrEqual(100);
  });

  it("se repite aunque no se mueva; al cerrar el nodo deja de repetirse y los demás lo quitan", async () => {
    const { d, cb, ta, tb } = await dos({ minimo: 10, repetir: 60, caducidad: 400 });
    tb.lienzo.dispatch({ selection: { anchor: 2 } });
    tb.nodo.trasCursor();
    await hasta(() => cursoresDe(ta.lienzo.state).length === 1);
    const antes = avisos(d, HB);
    await hasta(() => avisos(d, HB) >= antes + 3);
    // Sigue ahí aunque haya pasado más que la caducidad: las repeticiones lo mantienen. Siete
    // repeticiones más, a no menos de 60 ms cada una, son más de los 400 de la caducidad.
    await hasta(
      () => avisos(d, HB) >= antes + 3 + Math.ceil(400 / 60),
      3000,
      "siete repeticiones más del cursor quieto (más que la caducidad)",
    );
    expect(cursoresDe(ta.lienzo.state)).toHaveLength(1);
    // La pestaña cierra el nodo: no se repite más, y en A caduca.
    cb.cerrar("n1");
    const tras = avisos(d, HB);
    await hasta(() => cursoresDe(ta.lienzo.state).length === 0, 2000);
    expect(avisos(d, HB) - tras).toBeLessThanOrEqual(1);
  });

  it("lo de la pestaña aún sin aceptar no descoloca su cursor para los demás: espera a que se acepte", async () => {
    const tiempos = { minimo: 10, repetir: 60_000, caducidad: 60_000 };
    const d = demonio();
    const ta = await abrir(navegador(d, "editor-a", undefined, tiempos).pestaña(), "n1");
    const b = navegador(d, "editor-b", undefined, tiempos).espiada();
    const tb = await abrir(b.cliente, "n1");
    // B escribe al principio; su empujón sale, pero no ve la respuesta: en su pestaña, sin aceptar.
    b.espia.retenerEntrada = true;
    escribir(tb, 0, "XYZ");
    await hasta(() => texto(ta) === "XYZuno\r\n");
    expect(sendableUpdates(tb.lienzo.state)).toHaveLength(1);
    // Su cursor, tras "XYZun" en su texto: espera a que se acepte lo suyo, y entonces, para A, el
    // mismo sitio.
    tb.lienzo.dispatch({ selection: { anchor: 5 } });
    tb.nodo.trasCursor(true);
    expect(b.espia.enviados.filter((m) => m.t === "cursor")).toEqual([]);
    b.espia.soltar();
    await hasta(() => cursoresDe(ta.lienzo.state)[0]?.head === 5);
  });

  it("el cursor que llega se lleva por encima de lo de esta pestaña aún sin aceptar", async () => {
    const { ta, tb } = await dos({ minimo: 10, repetir: 60_000, caducidad: 60_000 });
    // A escribe al principio sin mandarlo todavía.
    ta.lienzo.dispatch({ changes: { from: 0, insert: "QQ" } });
    tb.lienzo.dispatch({ selection: { anchor: 2 } });
    tb.nodo.trasCursor();
    // En el texto de B, tras "un"; en el de A, que lleva "QQ" delante, tras "QQun".
    await hasta(() => cursoresDe(ta.lienzo.state).length === 1);
    expect(cursoresDe(ta.lienzo.state)[0]?.head).toBe(4);
  });

  it("quien escribe en su cursor lo deja detrás de lo escrito, también para los demás", async () => {
    const { ta, tb } = await dos({ minimo: 10, repetir: 60_000, caducidad: 60_000 });
    tb.lienzo.dispatch({ selection: { anchor: 3 } });
    tb.nodo.trasCursor();
    await hasta(() => cursoresDe(ta.lienzo.state)[0]?.head === 3);
    // Como la vista: el cambio con el cursor detrás, y después el aviso.
    tb.lienzo.dispatch({ changes: { from: 3, insert: "¡" }, selection: { anchor: 4 } });
    tb.nodo.trasCambio();
    tb.nodo.trasCursor();
    await hasta(() => texto(ta) === "uno¡\r\n");
    await hasta(() => cursoresDe(ta.lienzo.state)[0]?.head === 4);
  });

  it("el cursor de una pestaña atrasada se lleva al texto de ahora del SharedWorker", async () => {
    const tiempos = { minimo: 10, repetir: 60_000, caducidad: 60_000 };
    const d = demonio();
    const b = navegador(d, "editor-b", undefined, tiempos);
    const tb = await abrir(b.pestaña(), "n1");
    const a = navegador(d, "editor-a", undefined, tiempos).espiada();
    const ta = await abrir(a.cliente, "n1");
    // A no ve aún lo que escribe B (su SharedWorker sí).
    a.espia.retenerEntrada = true;
    escribir(tb, 0, "ZZ");
    await hasta(() => d.texto("n1") === "ZZuno\r\n");
    await new Promise((r) => setTimeout(r, 30));
    // El cursor de A, tras "un" en su texto (sin "ZZ"): para B, tras "ZZun".
    ta.lienzo.dispatch({ selection: { anchor: 2 } });
    ta.nodo.trasCursor();
    await hasta(() => cursoresDe(tb.lienzo.state)[0]?.head === 4);
    a.espia.soltar();
  });

  it("un cursor quieto sigue anunciándose aunque otros escriban y se olvide lo viejo del nodo", async () => {
    const { d, ta, tb } = await dos({ minimo: 10, repetir: 60, caducidad: 400 });
    tb.lienzo.dispatch({ selection: { anchor: 2 } });
    tb.nodo.trasCursor();
    await hasta(() => cursoresDe(ta.lienzo.state)[0]?.head === 2);
    // A escribe delante; B no se mueve ni manda nada más (sin foco). Lo viejo se olvida.
    escribir(ta, 0, "¡");
    await hasta(() => texto(tb) === "¡uno\r\n");
    const antes = avisos(d, HB);
    await hasta(() => avisos(d, HB) > antes + 3, 3000, "más de tres avisos del cursor quieto");
    expect(cursoresDe(ta.lienzo.state)[0]?.head).toBe(3);
  });

  it("el cursor no sale hasta que MAE tiene lo que se escribió delante de él", async () => {
    const { d, ta, tb } = await dos({ minimo: 10, repetir: 60_000, caducidad: 60_000 });
    let soltar: () => void = () => undefined;
    d.retenerRespuestaUpdate = new Promise((r) => (soltar = r));
    // B escribe "X" (en vuelo, MAE no contesta) y luego "Y" con el cursor detrás: "Y" espera.
    escribir(tb, 3, "X");
    await hasta(() => texto(ta) === "unoX\r\n");
    tb.lienzo.dispatch({ changes: { from: 4, insert: "Y" }, selection: { anchor: 5 } });
    tb.nodo.trasCambio();
    tb.nodo.trasCursor();
    const antes = avisos(d, HB);
    await new Promise((r) => setTimeout(r, 100));
    expect(avisos(d, HB)).toBe(antes);
    d.retenerRespuestaUpdate = undefined;
    soltar();
    await hasta(() => texto(ta) === "unoXY\r\n");
    await hasta(() => cursoresDe(ta.lienzo.state)[0]?.head === 5);
  });

  it("al recargar el texto, la pestaña vuelve a tener los cursores de los demás", async () => {
    const { ta, tb } = await dos({ minimo: 10, repetir: 60_000, caducidad: 60_000 });
    tb.lienzo.dispatch({ selection: { anchor: 2 } });
    tb.nodo.trasCursor();
    await hasta(() => cursoresDe(ta.lienzo.state).length === 1);
    const antes = ta.lienzo.state;
    ta.nodo.pedirRecarga();
    await hasta(() => ta.lienzo.state !== antes && cursoresDe(ta.lienzo.state).length === 1);
  });

  it("una página que no se ve deja de anunciar su cursor", async () => {
    const { d, cb, ta, tb } = await dos({ minimo: 10, repetir: 60, caducidad: 400 });
    tb.lienzo.dispatch({ selection: { anchor: 2 } });
    tb.nodo.trasCursor();
    await hasta(() => cursoresDe(ta.lienzo.state).length === 1);
    cb.oculta();
    await new Promise((r) => setTimeout(r, 30));
    const tras = avisos(d, HB);
    await hasta(() => cursoresDe(ta.lienzo.state).length === 0, 2000);
    expect(avisos(d, HB) - tras).toBeLessThanOrEqual(1);
  });

  it("un cursor por navegador: el de la última pestaña con el foco; el anterior deja de anunciarse", async () => {
    const tiempos = { minimo: 10, repetir: 60, caducidad: 400 };
    const d = demonio();
    const a = navegador(d, "editor-a", undefined, tiempos);
    const b = navegador(d, "editor-b", undefined, tiempos);
    const [a1, a2] = [await abrir(a.pestaña(), "n1"), await abrir(a.pestaña(), "n2")];
    const [b1, b2] = [await abrir(b.pestaña(), "n1"), await abrir(b.pestaña(), "n2")];
    b1.lienzo.dispatch({ selection: { anchor: 1 } });
    b1.nodo.trasCursor();
    await hasta(() => cursoresDe(a1.lienzo.state).length === 1);
    b2.lienzo.dispatch({ selection: { anchor: 1 } });
    b2.nodo.trasCursor();
    await hasta(() => cursoresDe(a2.lienzo.state).length === 1);
    // B ya solo está en n2: en n1 se va.
    await hasta(() => cursoresDe(a1.lienzo.state).length === 0, 2000);
    expect(cursoresDe(a2.lienzo.state)).toHaveLength(1);
  });

  it("si el cursor no cambia de fila y columna, no sale otra vez (aunque cambie el texto de otros)", async () => {
    const { d, ta, tb } = await dos({ minimo: 10, repetir: 60_000, caducidad: 60_000 });
    tb.lienzo.dispatch({ selection: { anchor: 1 } });
    tb.nodo.trasCursor();
    await hasta(() => cursoresDe(ta.lienzo.state).length === 1);
    const antes = avisos(d, HB);
    // A escribe detrás del cursor de B; B (con el foco) avisa tras cada cambio, como la vista.
    for (const c of ["a", "b", "c"]) {
      escribir(ta, ta.lienzo.state.doc.length, c);
      await hasta(() => texto(tb).endsWith(c));
      tb.nodo.trasCursor();
    }
    await new Promise((r) => setTimeout(r, 100));
    expect(avisos(d, HB)).toBe(antes);
  });

  it("de cada otro, a lo más un cursor por `minimo` a las pestañas, y el último gana; los de otra KB no", async () => {
    const d = demonio();
    const a = navegador(d, "editor-a", undefined, {
      minimo: 200,
      repetir: 60_000,
      caducidad: 60_000,
    });
    const { cliente, espia } = a.espiada();
    const t = await abrir(cliente, "n1");
    const awareness = (doc: string, col: number, cliente = 77) => ({
      jsonrpc: "2.0",
      method: "notifications/awareness_update",
      params: {
        event: {
          type: "awareness_update",
          data: { client_id: cliente, user_name: "x", cursor_row: 0, cursor_col: col, doc_id: doc },
        },
      },
    });
    // De otra KB con el mismo largo de nombre: si no se mirara la KB, caería en n1.
    d.inyectar(HA, awareness("kbn:kb9:n1", 1, 99));
    for (let col = 0; col <= 3; col++) d.inyectar(HA, awareness("kbn:kb1:n1", col));
    await hasta(() => cursoresDe(t.lienzo.state)[0]?.head === 3);
    const presencias = espia.recibidos.filter((m) => (m as { t?: string }).t === "presencia") as {
      head: number;
    }[];
    expect(presencias.length).toBeLessThanOrEqual(2);
    expect(presencias.at(-1)?.head).toBe(3);
    // Uno más de 77, que sale tras su `minimo`: lo de 99 (de otra KB), llegado antes, ya habría
    // salido también si se hubiera tomado por de esta.
    d.inyectar(HA, awareness("kbn:kb1:n1", 1));
    await hasta(
      () => cursoresDe(t.lienzo.state).some((c) => c.quien === 77 && c.head === 1),
      3000,
      "el aviso siguiente de 77, tras su `minimo`",
    );
    expect(cursoresDe(t.lienzo.state).map((c) => c.quien)).toEqual([77]);
  });

  it("sin conexión, los cursores de los demás se quitan", async () => {
    const { d, ta, tb } = await dos({ minimo: 10, repetir: 60_000, caducidad: 60_000 });
    tb.lienzo.dispatch({ selection: { anchor: 2 } });
    tb.nodo.trasCursor();
    await hasta(() => cursoresDe(ta.lienzo.state).length === 1);
    d.cortar(HA);
    await hasta(() => cursoresDe(ta.lienzo.state).length === 0, 1000);
  });

  it("lo que se da otra vez (al recargar) es el cursor de otro movido con lo que se escribió después", async () => {
    const { ta, tb } = await dos({ minimo: 10, repetir: 60_000, caducidad: 60_000 });
    tb.lienzo.dispatch({ selection: { anchor: 2 } });
    tb.nodo.trasCursor();
    await hasta(() => cursoresDe(ta.lienzo.state)[0]?.head === 2);
    // A escribe delante del cursor de B; B no dice nada más. Al recargar A, ¿dónde está B?
    escribir(ta, 0, "¡");
    await hasta(() => texto(tb) === "¡uno\r\n");
    tb.nodo.sinFoco();
    const antes = ta.lienzo.state;
    ta.nodo.pedirRecarga();
    await hasta(() => ta.lienzo.state !== antes && cursoresDe(ta.lienzo.state).length === 1);
    expect(cursoresDe(ta.lienzo.state)[0]?.head).toBe(3);
  });

  it("una pestaña que deja de verse no manda después el cursor que esperaba", async () => {
    const d = demonio();
    const b = navegador(d, "editor-b").espiada();
    const t = await abrir(b.cliente, "n1");
    b.espia.retenerEntrada = true;
    escribir(t, 0, "x");
    t.lienzo.dispatch({ selection: { anchor: 1 } });
    t.nodo.trasCursor();
    b.cliente.oculta();
    b.espia.soltar();
    await hasta(() => sendableUpdates(t.lienzo.state).length === 0);
    await new Promise((r) => setTimeout(r, 30));
    expect(b.espia.enviados.filter((m) => m.t === "cursor")).toEqual([]);
  });

  it("al recargar, el cursor se queda donde estaba, también para los demás", async () => {
    const { ta, tb } = await dos({ minimo: 10, repetir: 60_000, caducidad: 60_000 });
    tb.lienzo.dispatch({ selection: { anchor: 3 } });
    tb.nodo.trasCursor();
    await hasta(() => cursoresDe(ta.lienzo.state)[0]?.head === 3);
    const antes = tb.lienzo.state;
    tb.nodo.pedirRecarga();
    await hasta(() => tb.lienzo.state.doc !== antes.doc);
    expect(tb.lienzo.state.selection.main.head).toBe(3);
    await new Promise((r) => setTimeout(r, 50));
    expect(cursoresDe(ta.lienzo.state)[0]?.head).toBe(3);
  });

  it("un cursor que espera su turno (ritmo de entrada) se pone donde dijo, aunque el texto cambie entretanto", async () => {
    const d = demonio();
    const a = navegador(d, "editor-a", undefined, {
      minimo: 300,
      repetir: 60_000,
      caducidad: 60_000,
    });
    const ta = await abrir(a.pestaña(), "n1");
    const tb = await abrir(navegador(d, "editor-b").pestaña(), "n1");
    const awareness = (col: number) => ({
      jsonrpc: "2.0",
      method: "notifications/awareness_update",
      params: {
        event: {
          type: "awareness_update",
          data: {
            client_id: 77,
            user_name: "x",
            cursor_row: 0,
            cursor_col: col,
            doc_id: "kbn:kb1:n1",
          },
        },
      },
    });
    d.inyectar(HA, awareness(0));
    d.inyectar(HA, awareness(2));
    await hasta(() => cursoresDe(ta.lienzo.state).length === 1);
    // El segundo espera; mientras, otro escribe delante.
    escribir(tb, 0, "ZZ");
    await hasta(() => texto(ta) === "ZZuno\r\n");
    // Dijo "tras un": tras "ZZun".
    await hasta(() => cursoresDe(ta.lienzo.state)[0]?.head === 4);
  });

  it("al volver la conexión, el cursor sale enseguida (no a la siguiente repetición)", async () => {
    const { d, ta, tb } = await dos({ minimo: 10, repetir: 60_000, caducidad: 60_000 });
    tb.lienzo.dispatch({ selection: { anchor: 2 } });
    tb.nodo.trasCursor();
    await hasta(() => cursoresDe(ta.lienzo.state).length === 1);
    const antes = d.conexiones;
    const avisosAntes = avisos(d, HB);
    d.cortar(HB);
    await hasta(() => d.conexiones > antes);
    await hasta(() => avisos(d, HB) > avisosAntes, 1500);
  });

  it("un cursor quieto no sale otra vez porque el navegador escriba en otro nodo", async () => {
    const d = demonio();
    const tiempos = { minimo: 10, repetir: 60_000, caducidad: 60_000 };
    navegador(d, "editor-a", undefined, tiempos);
    const b = navegador(d, "editor-b", undefined, tiempos);
    const b1 = await abrir(b.pestaña(), "n1");
    const b2 = await abrir(b.pestaña(), "n2");
    b1.lienzo.dispatch({ selection: { anchor: 2 } });
    b1.nodo.trasCursor();
    await hasta(() => avisos(d, HB) === 1);
    // Otra pestaña de B escribe en n2 (sin mover su cursor): lo de n1 no cambia.
    for (const c of ["x", "y", "z"]) {
      escribir(b2, 0, c);
      await hasta(() => d.texto("n2").startsWith(c));
    }
    await new Promise((r) => setTimeout(r, 100));
    expect(avisos(d, HB)).toBe(1);
  });

  it("si al volver el nodo del cursor no se pudo traer, el cursor sale cuando se trae", async () => {
    const { d, ta, tb } = await dos({ minimo: 10, repetir: 60_000, caducidad: 60_000 });
    tb.lienzo.dispatch({ selection: { anchor: 2 } });
    tb.nodo.trasCursor();
    await hasta(() => cursoresDe(ta.lienzo.state).length === 1);
    const antes = avisos(d, HB);
    const traidas = () =>
      d.peticiones.filter((x) => x.huella === HB && x.metodo === "kb/node_fetch").length;
    const t0 = traidas();
    // Al volver, la primera vez que se trae n1 falla (y se reintenta).
    d.fallarFetch.set("n1", 1);
    d.cortar(HB);
    await hasta(() => traidas() >= t0 + 2);
    await hasta(() => avisos(d, HB) > antes, 1500);
  });

  it("una pestaña que abre el nodo después ve a los que ya estaban", async () => {
    const { a, ta, tb } = await dos({ minimo: 10, repetir: 60_000, caducidad: 60_000 });
    tb.lienzo.dispatch({ selection: { anchor: 2, head: 4 } });
    tb.nodo.trasCursor();
    await hasta(() => cursoresDe(ta.lienzo.state).length === 1);
    const otra = await abrir(a.pestaña(), "n1");
    await hasta(() => cursoresDe(otra.lienzo.state).length === 1);
    expect(cursoresDe(otra.lienzo.state)[0]).toMatchObject({ nombre: HB, anchor: 2, head: 4 });
  });

  it("una presencia de otra versión que la de la pestaña se deja pasar; el mismo cursor no sale dos veces salvo al ganar el foco", async () => {
    const d = demonio();
    const { espiada } = navegador(d);
    const { cliente, espia, canal } = espiada();
    const t = await abrir(cliente, "n1");
    const version = getSyncedVersion(t.lienzo.state);
    const presencia = { t: "presencia", nodo: "n1", quien: 9, nombre: "x", anchor: 1, head: 1 };
    canal.port1.postMessage({ ...presencia, version: version + 1 });
    canal.port1.postMessage({ ...presencia, quien: 10, version });
    await hasta(() => cursoresDe(t.lienzo.state).length > 0);
    expect(cursoresDe(t.lienzo.state).map((c) => c.quien)).toEqual([10]);
    const cursores = () => espia.enviados.filter((m) => m.t === "cursor").length;
    t.nodo.trasCursor();
    t.nodo.trasCursor();
    expect(cursores()).toBe(1);
    t.nodo.trasCursor(true);
    expect(cursores()).toBe(2);
  });
});

describe("los cursores de los demás en el estado", () => {
  it("se mueven con lo que se escribe, se ponen dentro del texto y se quitan", () => {
    let st = EditorState.create({ doc: "uno dos", extensions: [presencias] });
    st = st.update({
      effects: ponerPresencia.of({ quien: 1, nombre: "b", anchor: 4, head: 7 }),
    }).state;
    st = st.update({ changes: { from: 0, insert: "QQ" } }).state;
    expect(cursoresDe(st)).toEqual([{ quien: 1, nombre: "b", anchor: 6, head: 9 }]);
    // Uno fuera del texto queda en su final.
    st = st.update({
      effects: ponerPresencia.of({ quien: 2, nombre: "c", anchor: 99, head: 99 }),
    }).state;
    expect(cursoresDe(st).find((c) => c.quien === 2)).toMatchObject({ anchor: 9, head: 9 });
    st = st.update({ effects: quitarPresencia.of(1) }).state;
    expect(cursoresDe(st).map((c) => c.quien)).toEqual([2]);
  });
});

/**
 * Una marca: el proveedor ya trató todo lo que cambió en la colección antes de llamarla (los avisos de
 * la colección llegan y se tratan en orden). Cambia el rol de editor-b (la colección cambia, sus nodos
 * no, así que no pide la lista) y espera a que la pestaña, con `t` abierto, lo vea.
 */
async function marcaColeccion(d: DemonioFalso, t: { lienzo: LienzoMemoria }): Promise<void> {
  const lector = !t.lienzo.state.readOnly;
  d.ponerMiembro(HB, lector ? "viewer" : "editor");
  await hasta(() => t.lienzo.state.readOnly === lector);
}

describe("el título (ADR-0016)", () => {
  it("lo que cambia una pestaña llega a la otra y al demonio; quien abre después lo tiene", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const t1 = await abrir(pestaña(), "n1");
    const t2 = await abrir(pestaña(), "n1");
    let avisos = 0;
    t2.nodo.alCambiarTitulo = () => {
      avisos++;
    };
    expect(t1.nodo.titulo).toBe("n1");
    t1.nodo.editarTitulo("n1", "Uno");
    await hasta(() => d.titulo("n1") === "Uno" && t2.nodo.titulo === "Uno");
    expect(avisos).toBeGreaterThan(0);
    // El cuerpo no se toca.
    expect(d.texto("n1")).toBe("uno\r\n");
    const t3 = await abrir(pestaña(), "n1");
    expect(t3.nodo.titulo).toBe("Uno");
  });

  it("uno en vuelo a la vez: lo que se escribe mientras sale después, y nada se pierde", async () => {
    const d = demonio();
    const { espiada } = navegador(d);
    const p = espiada();
    const t = await abrir(p.cliente, "n1");
    t.nodo.editarTitulo("n1", "n1a");
    t.nodo.editarTitulo("n1a", "n1ab");
    t.nodo.editarTitulo("n1ab", "n1abc");
    const titulos = () => p.espia.enviados.filter((m) => m.t === "titulo");
    expect(titulos()).toEqual([{ t: "titulo", nodo: "n1", base: "n1", valor: "n1a" }]);
    await hasta(() => d.titulo("n1") === "n1abc" && t.nodo.titulo === "n1abc");
    // Una respuesta por cambio, y nada más a quien lo pidió (lo demás es para las otras pestañas).
    await hasta(
      () => p.espia.recibidos.filter((m) => (m as { t: string }).t === "campos").length === 2,
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(p.espia.recibidos.filter((m) => (m as { t: string }).t === "campos")).toHaveLength(2);
    // El segundo, sobre lo que el SharedWorker dijo que quedó.
    expect(titulos()).toEqual([
      { t: "titulo", nodo: "n1", base: "n1", valor: "n1a" },
      { t: "titulo", nodo: "n1", base: "n1a", valor: "n1abc" },
    ]);
  });

  it("lo que escribe otro mientras hay uno en vuelo se une a lo de la pestaña, sin pisarse", async () => {
    const d = demonio();
    const { espiada } = navegador(d);
    const p = espiada();
    const t = await abrir(p.cliente, "n1");
    t.nodo.editarTitulo("n1", "n1a");
    // La pestaña no ve aún la respuesta.
    p.espia.retenerEntrada = true;
    await hasta(() => d.titulo("n1") === "n1a");
    d.escribirTitulo("n1", (x) => {
      x.insert(0, "¡");
    });
    const enElTrabajador = await proveedores[0]?.abrirNodo("n1");
    await hasta(() => enElTrabajador?.campos.titulo === "¡n1a");
    // Mientras, quien edita sigue escribiendo sobre lo que ve.
    t.nodo.editarTitulo("n1a", "n1ab");
    p.espia.soltar();
    await hasta(() => t.nodo.titulo === "¡n1ab" && d.titulo("n1") === "¡n1ab");
  });

  it("de solo lectura, lo escrito en el título se guarda (llevado por encima de lo de otros) y sale al volver a poder escribir, como el cuerpo", async () => {
    const d = demonio();
    const { espiada } = navegador(d);
    const p = espiada();
    const t = await abrir(p.cliente, "n1");
    d.ponerMiembro(HB, "viewer");
    await hasta(() => t.nodo.modo.soloLectura);
    t.nodo.editarTitulo("n1", "n1 mío");
    // Mientras, otro escribe al principio.
    d.escribirTitulo("n1", (x) => {
      x.insert(0, "¡");
    });
    await hasta(() => t.nodo.campos.titulo === "¡n1");
    expect(t.nodo.titulo).toBe("¡n1 mío");
    expect(d.titulo("n1")).toBe("¡n1");
    // Nada sale mientras es de solo lectura (sin ir y venir con el SharedWorker).
    expect(p.espia.enviados.filter((m) => m.t === "titulo")).toHaveLength(0);
    d.ponerMiembro(HB, "editor");
    await hasta(() => d.titulo("n1") === "¡n1 mío" && t.nodo.campos.titulo === "¡n1 mío");
  });

  it("si el SharedWorker lo rechaza por el modo antes de que la pestaña lo sepa, se guarda, se dice, y sale después", async () => {
    const d = demonio();
    const { espiada } = navegador(d);
    const p = espiada();
    const t = await abrir(p.cliente, "n1");
    const avisos: string[] = [];
    t.nodo.alAviso = (m) => avisos.push(m);
    // La pestaña no se entera del cambio de rol hasta soltar.
    p.espia.retenerEntrada = true;
    d.ponerMiembro(HB, "viewer");
    const enElTrabajador = await proveedores[0]?.abrirNodo("n1");
    await hasta(() => enElTrabajador?.soloLectura === true);
    t.nodo.editarTitulo("n1", "n1x");
    expect(p.espia.enviados.filter((m) => m.t === "titulo")).toHaveLength(1);
    p.espia.soltar();
    await hasta(() => avisos.length > 0);
    expect(avisos[0]).toMatch(/^el título se guarda y sale cuando se pueda escribir: solo lectura/);
    expect(t.nodo.titulo).toBe("n1x");
    expect(d.titulo("n1")).toBe("n1");
    d.ponerMiembro(HB, "editor");
    await hasta(() => d.titulo("n1") === "n1x" && t.nodo.campos.titulo === "n1x");
  });

  it("lo que no se podrá escribir nunca (un nodo sin título de texto) vuelve con su motivo y se deja", async () => {
    const d = demonio();
    d.nodos.get("n2")?.getMap("node").delete("title");
    const { pestaña } = navegador(d);
    const t = await abrir(pestaña(), "n2");
    expect(t.nodo.titulo).toBe("");
    const avisos: string[] = [];
    t.nodo.alAviso = (m) => avisos.push(m);
    t.nodo.editarTitulo("", "x");
    await hasta(() => avisos.length > 0);
    expect(avisos[0]).toMatch(/^el título no se cambió: /);
    expect(t.nodo.titulo).toBe("");
    // Y la pestaña sigue pudiendo mandar (la respuesta llegó).
    t.nodo.editarTitulo("", "y");
    await hasta(() => avisos.length > 1);
  });
});

describe("las etiquetas y los alias", () => {
  const etiquetasEnElDemonio = (d: DemonioFalso, id: string) =>
    (d.nodos.get(id)?.getMap("node").get("tags") as { toArray(): string[] }).toArray();

  it("lo que pone y quita una pestaña se ve enseguida, llega a la otra y al demonio", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const t1 = await abrir(pestaña(), "n1");
    const t2 = await abrir(pestaña(), "n1");
    let avisos = 0;
    t2.nodo.alCambiarCabecera = () => {
      avisos++;
    };
    t1.nodo.cambiarConjunto("etiquetas", "poner", "uno");
    // En la pestaña, enseguida (antes de la respuesta).
    expect(t1.nodo.conjunto("etiquetas")).toEqual(["uno"]);
    t1.nodo.cambiarConjunto("alias", "poner", "Otro nombre");
    await hasta(
      () =>
        etiquetasEnElDemonio(d, "n1").includes("uno") &&
        t2.nodo.conjunto("alias").includes("Otro nombre"),
    );
    expect(avisos).toBeGreaterThan(0);
    t2.nodo.cambiarConjunto("etiquetas", "quitar", "uno");
    await hasta(
      () =>
        etiquetasEnElDemonio(d, "n1").length === 0 && t1.nodo.conjunto("etiquetas").length === 0,
    );
  });

  it("uno en vuelo a la vez, en orden: lo de después espera a la respuesta y nada se pierde", async () => {
    const d = demonio();
    const { espiada } = navegador(d);
    const p = espiada();
    const t = await abrir(p.cliente, "n1");
    t.nodo.cambiarConjunto("etiquetas", "poner", "a");
    t.nodo.cambiarConjunto("etiquetas", "poner", "b");
    t.nodo.cambiarConjunto("etiquetas", "quitar", "a");
    expect(p.espia.enviados.filter((m) => m.t === "conjunto")).toHaveLength(1);
    expect(t.nodo.conjunto("etiquetas")).toEqual(["b"]);
    await hasta(() => p.espia.enviados.filter((m) => m.t === "conjunto").length === 3);
    await hasta(() => JSON.stringify(etiquetasEnElDemonio(d, "n1")) === '["b"]');
    expect(t.nodo.conjunto("etiquetas")).toEqual(["b"]);
  });

  it("de solo lectura, lo de la pestaña espera (nada sale) y sale al volver a poder escribir", async () => {
    const d = demonio();
    const { espiada } = navegador(d);
    const p = espiada();
    const t = await abrir(p.cliente, "n1");
    d.ponerMiembro(HB, "viewer");
    await hasta(() => t.nodo.modo.soloLectura);
    t.nodo.cambiarConjunto("etiquetas", "poner", "luego");
    expect(t.nodo.conjunto("etiquetas")).toEqual(["luego"]);
    expect(p.espia.enviados.filter((m) => m.t === "conjunto")).toHaveLength(0);
    d.ponerMiembro(HB, "editor");
    await hasta(() => etiquetasEnElDemonio(d, "n1").includes("luego"));
  });

  it("rechazado por el modo antes de saberlo la pestaña: se guarda, se dice, y sale después", async () => {
    const d = demonio();
    const { espiada } = navegador(d);
    const p = espiada();
    const t = await abrir(p.cliente, "n1");
    const avisos: string[] = [];
    t.nodo.alAviso = (m) => avisos.push(m);
    p.espia.retenerEntrada = true;
    d.ponerMiembro(HB, "viewer");
    const enElTrabajador = await proveedores[0]?.abrirNodo("n1");
    await hasta(() => enElTrabajador?.soloLectura === true);
    t.nodo.cambiarConjunto("etiquetas", "poner", "x");
    p.espia.soltar();
    await hasta(() => avisos.length > 0);
    expect(avisos[0]).toMatch(/^se guarda y sale cuando se pueda escribir: solo lectura/);
    expect(t.nodo.conjunto("etiquetas")).toEqual(["x"]);
    d.ponerMiembro(HB, "editor");
    await hasta(() => etiquetasEnElDemonio(d, "n1").includes("x"));
  });

  it("tras un rechazo por el modo, nada de los campos sale otra vez hasta que llegue un «modo», aunque la pestaña creyera poder escribir", () => {
    const enviados: DePestana[] = [];
    const n = new NodoEnPestana("n1", (m) => enviados.push(m), "p", []);
    n.iniciarCampos({
      titulo: "t",
      etiquetas: [],
      alias: [],
      todo: null,
      prioridad: null,
      orgLiteral: false,
      propiedades: [],
    });
    n.ligar(new LienzoMemoria(n.estadoInicial("", 0)));
    const cuenta = (t: string) => enviados.filter((m) => m.t === t).length;
    n.cambiarConjunto("etiquetas", "poner", "x");
    n.editarTitulo("t", "tt");
    expect([cuenta("conjunto"), cuenta("titulo")]).toEqual([1, 1]);
    const campos = {
      titulo: "t",
      etiquetas: [],
      alias: [],
      todo: null,
      prioridad: null,
      orgLiteral: false,
      propiedades: [],
    };
    const error = { motivo: "modo" as const, mensaje: "solo lectura" };
    n.recibir({ t: "campos", nodo: "n1", campos, eco: "conjunto", error });
    n.recibir({ t: "campos", nodo: "n1", campos, eco: "titulo", error });
    // Sin el «modo», nada sale otra vez (si no, ida y vuelta sin fin).
    expect([cuenta("conjunto"), cuenta("titulo")]).toEqual([1, 1]);
    expect(n.titulo).toBe("tt");
    expect(n.conjunto("etiquetas")).toEqual(["x"]);
    n.recibir({ t: "modo", nodo: "n1", modo: { soloLectura: false } });
    expect([cuenta("conjunto"), cuenta("titulo")]).toEqual([2, 2]);
  });

  it("lo que no se escribirá nunca se deja, se dice, y lo siguiente sale", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const t = await abrir(pestaña(), "n1");
    const avisos: string[] = [];
    t.nodo.alAviso = (m) => avisos.push(m);
    // La pestaña no valida (lo hace la vista): el SharedWorker lo rechaza.
    t.nodo.cambiarConjunto("etiquetas", "poner", "con espacio");
    t.nodo.cambiarConjunto("etiquetas", "poner", "bien");
    await hasta(() => etiquetasEnElDemonio(d, "n1").includes("bien"));
    expect(avisos[0]).toMatch(/^no se pudo poner «con espacio»: /);
    expect(t.nodo.conjunto("etiquetas")).toEqual(["bien"]);
  });
});

describe("el TODO y la prioridad", () => {
  const enElDemonio = (d: DemonioFalso, id: string) => {
    const n = d.nodos.get(id)?.getMap("node");
    return { todo: n?.get("todo"), prio: n?.get("prio"), conPrio: n?.has("prio") };
  };

  it("lo que pone una pestaña se ve enseguida, llega a la otra y al demonio; quitar borra la clave", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const t1 = await abrir(pestaña(), "n1");
    const t2 = await abrir(pestaña(), "n1");
    t1.nodo.ponerMarca("todo", "TODO");
    t1.nodo.ponerMarca("prioridad", "A");
    expect([t1.nodo.marca("todo"), t1.nodo.marca("prioridad")]).toEqual(["TODO", "A"]);
    await hasta(
      () =>
        enElDemonio(d, "n1").todo === "TODO" &&
        enElDemonio(d, "n1").prio === "A" &&
        t2.nodo.marca("prioridad") === "A",
    );
    t2.nodo.ponerMarca("prioridad", null);
    await hasta(() => !enElDemonio(d, "n1").conPrio && t1.nodo.marca("prioridad") === null);
    expect(enElDemonio(d, "n1").todo).toBe("TODO");
  });

  it("saber que el nodo es de una KB org-literal-v1 repinta la cabecera aunque nada más cambie (los desplegables se ocultan sin esperar a otro aviso)", () => {
    const n = new NodoEnPestana("n1", () => undefined, "p", []);
    const campos = {
      titulo: "t",
      etiquetas: [],
      alias: [],
      todo: null,
      prioridad: null,
      orgLiteral: false,
      propiedades: [],
    };
    n.iniciarCampos(campos);
    n.ligar(new LienzoMemoria(n.estadoInicial("", 0)));
    let avisos = 0;
    n.alCambiarCabecera = () => {
      avisos++;
    };
    n.recibir({ t: "campos", nodo: "n1", campos });
    expect(avisos).toBe(0);
    n.recibir({ t: "campos", nodo: "n1", campos: { ...campos, orgLiteral: true } });
    expect(avisos).toBe(1);
    expect(n.campos.orgLiteral).toBe(true);
  });

  it("los conjuntos y las marcas van en una cola, en orden, uno en vuelo", async () => {
    const d = demonio();
    const { espiada } = navegador(d);
    const p = espiada();
    const t = await abrir(p.cliente, "n1");
    t.nodo.cambiarConjunto("etiquetas", "poner", "a");
    t.nodo.ponerMarca("todo", "TODO");
    t.nodo.ponerMarca("todo", "DONE");
    const enviados = () => p.espia.enviados.filter((m) => m.t === "conjunto" || m.t === "marca");
    expect(enviados()).toHaveLength(1);
    expect(t.nodo.marca("todo")).toBe("DONE");
    await hasta(() => enviados().length === 3 && enElDemonio(d, "n1").todo === "DONE");
    expect(enviados().map((m) => m.t)).toEqual(["conjunto", "marca", "marca"]);
  });

  it("de solo lectura, espera y sale después; lo que no se puede escribir se deja y se dice", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const t = await abrir(pestaña(), "n1");
    const avisos: string[] = [];
    t.nodo.alAviso = (m) => avisos.push(m);
    d.ponerMiembro(HB, "viewer");
    await hasta(() => t.nodo.modo.soloLectura);
    t.nodo.ponerMarca("todo", "TODO");
    expect(t.nodo.marca("todo")).toBe("TODO");
    d.ponerMiembro(HB, "editor");
    await hasta(() => enElDemonio(d, "n1").todo === "TODO");
    // La pestaña no valida (lo hace la vista): el SharedWorker lo rechaza.
    t.nodo.ponerMarca("prioridad", "Z");
    t.nodo.ponerMarca("prioridad", "B");
    await hasta(() => enElDemonio(d, "n1").prio === "B");
    expect(avisos.some((a) => a.startsWith("no se pudo poner prioridad «Z»: "))).toBe(true);
  });
});

describe("las propiedades", () => {
  const props = (d: DemonioFalso, id: string) =>
    (
      d.nodos.get(id)?.getMap("node").get("props") as
        { toJSON(): Record<string, unknown> } | undefined
    )?.toJSON();

  it("lo que pone una pestaña se ve enseguida (con la clave y el valor como se guardan), llega a la otra y al demonio; quitar borra la clave", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const t1 = await abrir(pestaña(), "n1");
    const t2 = await abrir(pestaña(), "n1");
    t1.nodo.ponerPropiedad("Color", " rojo ");
    t1.nodo.ponerPropiedad("Alfa", "a");
    expect(t1.nodo.propiedades()).toEqual([
      { clave: "color", valor: "rojo", deMae: false },
      { clave: "alfa", valor: "a", deMae: false },
    ]);
    await hasta(
      () =>
        props(d, "n1")?.["color"] === "rojo" &&
        t2.nodo
          .propiedades()
          .map((p) => p.clave)
          .join() === "alfa,color",
    );
    t2.nodo.ponerPropiedad("color", "azul");
    expect(t2.nodo.propiedades().find((p) => p.clave === "color")?.valor).toBe("azul");
    t2.nodo.ponerPropiedad("alfa", null);
    expect(t2.nodo.propiedades().map((p) => p.clave)).toEqual(["color"]);
    await hasta(() => JSON.stringify(props(d, "n1")) === JSON.stringify({ color: "azul" }));
    await hasta(() => t1.nodo.propiedades().length === 1);
  });

  it("van en la misma cola que los conjuntos y las marcas; lo que no se puede escribir se deja y se dice", async () => {
    const d = demonio();
    const { espiada } = navegador(d);
    const p = espiada();
    const t = await abrir(p.cliente, "n1");
    const avisos: string[] = [];
    t.nodo.alAviso = (m) => avisos.push(m);
    t.nodo.ponerMarca("todo", "TODO");
    t.nodo.ponerPropiedad("id", "otro");
    t.nodo.ponerPropiedad("nota", "x");
    const enviados = () => p.espia.enviados.filter((m) => m.t === "marca" || m.t === "propiedad");
    expect(enviados()).toHaveLength(1);
    await hasta(() => enviados().length === 3 && props(d, "n1")?.["nota"] === "x");
    expect(props(d, "n1")).toEqual({ nota: "x" });
    expect(avisos.some((a) => a.startsWith("no se pudo poner la propiedad id: "))).toBe(true);
  });
});

const peticionesDeLista = (d: DemonioFalso) =>
  d.peticiones.filter((x) => x.metodo === "kb/query.list").length;

describe("el índice (la lista de nodos de la KB)", () => {
  it("no sale antes de tener los títulos de los nodos (no compone con las pistas de la colección)", async () => {
    const d = demonio();
    let soltarLista: () => void = () => undefined;
    d.retenerLista = new Promise<void>((r) => (soltarLista = r));
    d.renombrar("n1", "Uno de verdad");
    const { pestaña } = navegador(d);
    const t = pestaña();
    const vistos: { id: string; titulo: string }[][] = [];
    t.alIndice = (nodos) => vistos.push(nodos);
    t.pedirIndice();
    await hasta(() => d.peticiones.some((x) => x.metodo === "kb/query.list"));
    // La marca dice que la pestaña ya tiene todo lo que el trabajador le mandó al tratar la colección
    // (el índice y el modo van por el mismo puerto, en orden): si el índice saliera de ella, ya estaría.
    await marcaColeccion(d, await abrir(t, "n2"));
    expect(vistos).toEqual([]);
    soltarLista();
    await hasta(() => vistos.length === 1);
    expect(vistos[0]?.find((n) => n.id === "n1")?.titulo).toBe("Uno de verdad");
  });

  it("un nodo nuevo sale ya con su título (el de su documento), no con su identificador", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const t = pestaña();
    const vistos: { id: string; titulo: string }[][] = [];
    t.alIndice = (nodos) => vistos.push(nodos);
    t.pedirIndice();
    await hasta(() => vistos.length === 1);
    d.quitarNodo("n2");
    await hasta(() => vistos.at(-1)?.some((n) => n.id === "n2") === false);
    d.renombrar("n2", "Dos, de vuelta");
    d.añadirNodo("n2");
    await hasta(() => vistos.at(-1)?.some((n) => n.id === "n2") === true);
    for (const l of vistos) {
      const n2 = l.find((n) => n.id === "n2");
      if (n2) expect(["n2", "Dos, de vuelta"]).toContain(n2.titulo);
    }
    // La primera lista con él de vuelta ya lo trae con su título.
    const primera = vistos.findIndex((l, i) => i > 1 && l.some((n) => n.id === "n2"));
    expect(vistos[primera]?.find((n) => n.id === "n2")?.titulo).toBe("Dos, de vuelta");
  });

  it("lo que se pide mientras se traen los títulos se trae justo después, sin esperar al siguiente refresco, y nunca sale un nodo con su identificador por título", async () => {
    const d = demonio();
    // Refresco largo: si se esperara a él, la prueba no lo vería.
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, {
      refrescoTitulosMs: 600_000,
    });
    const t = pestaña();
    const vistos: { id: string; titulo: string }[][] = [];
    t.alIndice = (nodos) => vistos.push(nodos);
    d.renombrar("n1", "Uno");
    d.renombrar("n2", "Dos");
    d.crearNodo("marca", "Marca");
    t.pedirIndice();
    await hasta(() => vistos.length === 1);
    const marca = await abrir(t, "marca");
    d.quitarNodo("n1");
    d.quitarNodo("n2");
    await hasta(() => vistos.at(-1)?.length === 1);
    // Vuelve n2: se piden los títulos, y la respuesta (la de ese momento, solo con n2) se retiene.
    let soltar: () => void = () => undefined;
    d.retenerLista = new Promise<void>((r) => (soltar = r));
    const listas = () => d.peticiones.filter((x) => x.metodo === "kb/query.list").length;
    const antes = listas();
    d.añadirNodo("n2");
    await hasta(() => listas() === antes + 1);
    // Vuelve n1 renombrado mientras: se apunta para justo después (la marca dice que el proveedor ya
    // lo vio, con la petición aún en vuelo).
    d.renombrar("n1", "Uno nuevo");
    d.añadirNodo("n1");
    await marcaColeccion(d, marca);
    d.retenerLista = undefined;
    soltar();
    await hasta(() => vistos.at(-1)?.length === 3);
    // En el orden del demonio (el de los bytes del identificador).
    expect(vistos.at(-1)).toEqual([
      { id: "marca", titulo: "Marca", alias: [], etiquetas: [] },
      { id: "n1", titulo: "Uno nuevo", alias: [], etiquetas: [] },
      { id: "n2", titulo: "Dos", alias: [], etiquetas: [] },
    ]);
    for (const l of vistos)
      for (const n of l) expect(n.titulo, JSON.stringify(vistos)).not.toBe(n.id);
  });

  it("un nodo que llega mientras se traen los títulos por primera vez sale con su título, no con su identificador", async () => {
    const d = demonio();
    d.renombrar("n1", "Uno");
    d.quitarNodo("n2");
    d.renombrar("n2", "Dos");
    let soltar: () => void = () => undefined;
    d.retenerLista = new Promise<void>((r) => (soltar = r));
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, {
      refrescoTitulosMs: 600_000,
    });
    const t = pestaña();
    const vistos: { id: string; titulo: string }[][] = [];
    t.alIndice = (nodos) => vistos.push(nodos);
    t.pedirIndice();
    const n1 = await abrir(t, "n1");
    await hasta(() => d.peticiones.some((x) => x.metodo === "kb/query.list"));
    d.añadirNodo("n2");
    await marcaColeccion(d, n1);
    d.retenerLista = undefined;
    soltar();
    await hasta(() => vistos.at(-1)?.some((n) => n.id === "n2") === true);
    for (const l of vistos)
      for (const n of l) expect(n.titulo, JSON.stringify(vistos)).not.toBe(n.id);
  });

  it("si los títulos no llegan, el estado lo dice (y espera cada vez más); al llegar, se quita y sale el índice", async () => {
    const d = demonio();
    d.fallarLista = 2;
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, { refrescoTitulosMs: 10 });
    const t = pestaña();
    const vistos: { id: string; titulo: string }[][] = [];
    t.alIndice = (nodos) => vistos.push(nodos);
    const detalles: (string | undefined)[] = [];
    t.alCambiarEstado = (e) => detalles.push(e.detalle);
    t.pedirIndice();
    await hasta(() =>
      detalles.some((x) => x?.includes("los títulos de los nodos no llegan") === true),
    );
    expect(vistos).toEqual([]);
    await hasta(() => vistos.length === 1);
    await hasta(() => t.estado.detalle === undefined);
  });

  it("si la lista no llega, la pestaña sabe por qué (el centro lo dice), también si la pide después; al llegar, deja de saberlo", async () => {
    const d = demonio();
    d.fallarLista = 2;
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, { refrescoTitulosMs: 50 });
    const t = pestaña();
    const motivos: (string | undefined)[] = [];
    const vistos: unknown[] = [];
    t.alFallarIndice = (m) => motivos.push(m);
    t.alIndice = (n) => vistos.push(n);
    t.pedirIndice();
    await hasta(() => motivos.some((m) => m?.includes("failed to read collection") === true));
    expect(vistos).toEqual([]);
    // Otra pestaña que pide el índice mientras falla lo sabe enseguida, sin esperar al siguiente fallo.
    const otra = pestaña();
    const suyos: (string | undefined)[] = [];
    otra.alFallarIndice = (m) => suyos.push(m);
    otra.pedirIndice();
    await hasta(() => suyos.some((m) => m?.includes("failed to read collection") === true));
    // Al llegar la lista, el fallo se quita (undefined) y sale el índice.
    await hasta(() => vistos.length === 1);
    await hasta(() => motivos.at(-1) === undefined && motivos.length > 1);
  });

  it("si los títulos siguen sin llegar, cada intento espera el doble que el anterior", async () => {
    const d = demonio();
    d.fallarLista = 1000;
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, { refrescoTitulosMs: 10 });
    pestaña().pedirIndice();
    // Cuándo salió cada petición (lo apunta el demonio de mentira al recibirla, no quien mira): hasta
    // que haya cinco (que haya reintentos lo exige la prueba).
    const listas = () => d.peticiones.filter((x) => x.metodo === "kb/query.list");
    await hasta(() => listas().length >= 5);
    const horas = listas()
      .slice(0, 5)
      .map((x) => x.en);
    // Entre una y la siguiente, al menos el doble de espera cada vez: 20, 40, 80 ms tras la primera
    // espera (10). Sin esperar más, unos 10 ms cada vez. Una máquina cargada solo alarga las esperas
    // (cada una cuenta desde que la anterior falló, después de mandarla), así que no hace fallar la
    // prueba; y con menos de cinco peticiones no pasa.
    const esperas = horas.slice(1).map((h, i) => h - (horas[i] ?? 0));
    for (const [i, e] of esperas.slice(1).entries()) {
      expect(e).toBeGreaterThanOrEqual(10 * 2 ** (i + 1) - 5);
    }
  });

  it("una petición de títulos que no contesta a tiempo no corta la conexión (editar sigue)", async () => {
    const d = demonio();
    d.retenerLista = new Promise<void>(() => undefined);
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, { plazoMs: 50 });
    const t = pestaña();
    const detalles: (string | undefined)[] = [];
    t.alCambiarEstado = (e) => detalles.push(e.detalle);
    t.pedirIndice();
    await hasta(() => detalles.some((x) => x?.includes("no contestó a tiempo") === true));
    expect(d.conexiones).toBe(1);
    expect(t.estado.estado).toBe("en-linea");
  });

  it("es la lista del demonio tal cual, en su orden, aunque la copia de la colección del editor diga otra cosa (MAE: la lista es el conjunto)", async () => {
    const d = demonio();
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, { refrescoTitulosMs: 20 });
    const t = pestaña();
    const vistos: { id: string; titulo: string }[][] = [];
    t.alIndice = (nodos) => vistos.push(nodos);
    t.pedirIndice();
    await hasta(() => vistos.length === 1);
    // A la sesión del editor no le llega nada más de la colección: su copia se queda con n1 y n2.
    d.ensordecer(HB);
    // Uno nuevo, que en la colección va detrás y en la lista delante, y otro que se va.
    d.crearNodo("m0", "Eme");
    d.quitarNodo("n2");
    await hasta(() => vistos.at(-1)?.some((n) => n.id === "m0") === true);
    expect(vistos.at(-1)).toEqual([
      { id: "m0", titulo: "Eme", alias: [], etiquetas: [] },
      { id: "n1", titulo: "n1", alias: [], etiquetas: [] },
    ]);
  });

  it("un nodo de la colección cuyo documento el demonio no puede leer sale con su identificador si no tenía título (como en el almacén de lectura)", async () => {
    const d = demonio();
    d.renombrar("n1", "Uno");
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, {
      refrescoTitulosMs: 600_000,
    });
    const t = pestaña();
    const vistos: { id: string; titulo: string }[][] = [];
    t.alIndice = (nodos) => vistos.push(nodos);
    t.pedirIndice();
    await hasta(() => vistos.length === 1);
    // En la colección, sin documento: la lista lo da como no disponible (MAE).
    d.añadirNodo("sin-documento");
    await hasta(() => vistos.at(-1)?.some((n) => n.id === "sin-documento") === true);
    expect(vistos.at(-1)).toEqual([
      { id: "n1", titulo: "Uno", alias: [], etiquetas: [] },
      { id: "n2", titulo: "n2", alias: [], etiquetas: [] },
      { id: "sin-documento", titulo: "sin-documento", alias: [], etiquetas: [] },
    ]);
  });

  it("un nodo que deja la lista y vuelve sin poder leerse sale con su identificador, no con el título de antes (como el almacén: lo anterior es la última lista)", async () => {
    const d = demonio();
    d.renombrar("n1", "Uno");
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, {
      refrescoTitulosMs: 600_000,
    });
    const t = pestaña();
    const vistos: { id: string; titulo: string }[][] = [];
    t.alIndice = (nodos) => vistos.push(nodos);
    t.pedirIndice();
    await hasta(() => vistos.at(-1)?.find((n) => n.id === "n1")?.titulo === "Uno");
    d.quitarNodo("n1");
    await hasta(() => vistos.at(-1)?.some((n) => n.id === "n1") === false);
    d.noDisponibles.add("n1");
    d.añadirNodo("n1");
    await hasta(() => vistos.at(-1)?.some((n) => n.id === "n1") === true);
    expect(vistos.at(-1)?.find((n) => n.id === "n1")?.titulo).toBe("n1");
  });

  it("un nodo quitado de la colección se va del índice enseguida: la lista se pide otra vez, sin esperar al refresco", async () => {
    const d = demonio();
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, {
      refrescoTitulosMs: 600_000,
    });
    const t = pestaña();
    const vistos: { id: string; titulo: string }[][] = [];
    t.alIndice = (nodos) => vistos.push(nodos);
    t.pedirIndice();
    await hasta(() => vistos.length === 1);
    const antes = peticionesDeLista(d);
    d.quitarNodo("n2");
    await hasta(() => vistos.at(-1)?.some((n) => n.id === "n2") === false);
    expect(peticionesDeLista(d)).toBe(antes + 1);
  });

  it("un nodo que se va y otro que llega en un solo cambio de la colección (el mismo número de nodos) piden la lista", async () => {
    const d = demonio();
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, {
      refrescoTitulosMs: 600_000,
    });
    const t = pestaña();
    const vistos: { id: string; titulo: string }[][] = [];
    t.alIndice = (nodos) => vistos.push(nodos);
    t.pedirIndice();
    await hasta(() => vistos.length === 1);
    const antes = peticionesDeLista(d);
    d.cambiarNodo("n2", "n3", "Tres");
    await hasta(() => vistos.at(-1)?.some((n) => n.id === "n3") === true);
    expect(vistos.at(-1)).toEqual([
      { id: "n1", titulo: "n1", alias: [], etiquetas: [] },
      { id: "n3", titulo: "Tres", alias: [], etiquetas: [] },
    ]);
    expect(peticionesDeLista(d)).toBe(antes + 1);
  });

  it("un cambio de la colección que no toca sus nodos (un rol, la pista de un título) no pide la lista", async () => {
    const d = demonio();
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, {
      refrescoTitulosMs: 600_000,
    });
    const t = pestaña();
    let vistas = 0;
    t.alIndice = () => vistas++;
    t.pedirIndice();
    await hasta(() => vistas === 1);
    const n1 = await abrir(t, "n1");
    const antes = peticionesDeLista(d);
    d.tituloEnLaColeccion("n1", "Pista");
    d.ponerMiembro("SHA256:otra", "viewer");
    await marcaColeccion(d, n1);
    expect(peticionesDeLista(d)).toBe(antes);
  });

  it("una ráfaga de cambios de la colección con la lista en vuelo da una sola petición más, al acabar", async () => {
    const d = demonio();
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, {
      refrescoTitulosMs: 600_000,
    });
    const t = pestaña();
    const vistos: { id: string; titulo: string }[][] = [];
    t.alIndice = (nodos) => vistos.push(nodos);
    t.pedirIndice();
    await hasta(() => vistos.length === 1);
    const n1 = await abrir(t, "n1");
    let soltar: () => void = () => undefined;
    d.retenerLista = new Promise<void>((r) => (soltar = r));
    const antes = peticionesDeLista(d);
    // El primer cambio pide la lista (retenida); los demás llegan con ella en vuelo.
    d.crearNodo("a1", "A1");
    await hasta(() => peticionesDeLista(d) === antes + 1);
    for (const i of [2, 3, 4, 5]) d.crearNodo(`a${String(i)}`, `A${String(i)}`);
    d.quitarNodo("n2");
    await marcaColeccion(d, n1);
    expect(peticionesDeLista(d)).toBe(antes + 1);
    d.retenerLista = undefined;
    soltar();
    await hasta(
      () =>
        vistos
          .at(-1)
          ?.map((n) => n.id)
          .join() === "a1,a2,a3,a4,a5,n1",
    );
    // La retenida y la apuntada mientras (el refresco, a 10 min, no llega a salir).
    expect(peticionesDeLista(d)).toBe(antes + 2);
  });

  it("mientras la lista no llega nunca, un cambio de la colección no la pide otra vez sin espera (la primera sí sale enseguida al unirse)", async () => {
    const d = demonio();
    d.fallarLista = 1000;
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, {
      refrescoTitulosMs: 600_000,
    });
    const t = pestaña();
    t.pedirIndice();
    // La primera, al unirse, aunque el refresco sea de 10 min.
    await hasta(() => t.estado.detalle?.includes("los títulos de los nodos no llegan") === true);
    expect(peticionesDeLista(d)).toBe(1);
    const n1 = await abrir(t, "n1");
    d.crearNodo("n3", "Tres");
    d.quitarNodo("n2");
    d.añadirNodo("n2");
    await marcaColeccion(d, n1);
    // El siguiente intento, con su espera (aquí 5 min, el tope), traerá la lista de entonces.
    expect(peticionesDeLista(d)).toBe(1);
  });

  it("si la lista en vuelo falla, lo que cambió mientras espera al siguiente intento (con su espera), y el índice de antes sigue", async () => {
    const d = demonio();
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, {
      refrescoTitulosMs: 600_000,
    });
    const t = pestaña();
    const vistos: { id: string; titulo: string }[][] = [];
    t.alIndice = (nodos) => vistos.push(nodos);
    t.pedirIndice();
    await hasta(() => vistos.length === 1);
    const n1 = await abrir(t, "n1");
    let soltar: () => void = () => undefined;
    d.retenerLista = new Promise<void>((r) => (soltar = r));
    d.fallarLista = 1;
    const antes = peticionesDeLista(d);
    d.crearNodo("n3", "Tres");
    await hasta(() => peticionesDeLista(d) === antes + 1);
    d.quitarNodo("n2");
    await marcaColeccion(d, n1);
    d.retenerLista = undefined;
    soltar();
    await hasta(() => t.estado.detalle?.includes("los títulos de los nodos no llegan") === true);
    expect(peticionesDeLista(d)).toBe(antes + 1);
    expect(vistos.at(-1)?.map((n) => n.id)).toEqual(["n1", "n2"]);
  });

  it("lo que cambia mientras un reintento está en vuelo se pide justo después, si el reintento sale bien", async () => {
    const d = demonio();
    d.fallarLista = 1;
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, {
      refrescoTitulosMs: 600_000,
    });
    const t = pestaña();
    const vistos: { id: string; titulo: string }[][] = [];
    t.alIndice = (nodos) => vistos.push(nodos);
    t.pedirIndice();
    await hasta(() => t.estado.detalle?.includes("los títulos de los nodos no llegan") === true);
    const n1 = await abrir(t, "n1");
    // El reintento sale al volver la conexión (el saludo pide la lista enseguida), con un fallo
    // apuntado: se retiene.
    let soltar: () => void = () => undefined;
    d.retenerLista = new Promise<void>((r) => (soltar = r));
    d.cortar(HB);
    await hasta(() => peticionesDeLista(d) === 2);
    await hasta(() => t.estado.estado === "en-linea" && !n1.lienzo.state.readOnly);
    d.crearNodo("n3", "Tres");
    await marcaColeccion(d, n1);
    d.retenerLista = undefined;
    soltar();
    await hasta(() => vistos.at(-1)?.some((n) => n.id === "n3") === true);
    expect(peticionesDeLista(d)).toBe(3);
  });

  it("un nodo que el demonio no puede leer se queda con el título que tenía", async () => {
    const d = demonio();
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, { refrescoTitulosMs: 20 });
    const t = pestaña();
    const vistos: { id: string; titulo: string }[][] = [];
    t.alIndice = (nodos) => vistos.push(nodos);
    d.renombrar("n1", "Uno");
    t.pedirIndice();
    await hasta(() => vistos.at(-1)?.find((n) => n.id === "n1")?.titulo === "Uno");
    d.noDisponibles.add("n1");
    const listas = () => d.peticiones.filter((x) => x.metodo === "kb/query.list").length;
    const ahora = listas();
    await hasta(() => listas() >= ahora + 2);
    expect(vistos.at(-1)?.find((n) => n.id === "n1")?.titulo).toBe("Uno");
  });

  it("lleva los alias y las etiquetas de cada nodo (para el buscador del enlace), y se pone al día si cambian", async () => {
    const d = demonio();
    d.crearNodo("n3", "Tres", "", { alias: ["Third"], etiquetas: ["num"] });
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, { refrescoTitulosMs: 20 });
    const t = pestaña();
    const vistos: NodoDelIndice[][] = [];
    t.alIndice = (nodos) => vistos.push(nodos);
    t.pedirIndice();
    await hasta(() => vistos.length === 1);
    expect(vistos[0]?.find((n) => n.id === "n3")).toEqual({
      id: "n3",
      titulo: "Tres",
      alias: ["Third"],
      etiquetas: ["num"],
    });
    expect(vistos[0]?.find((n) => n.id === "n1")).toMatchObject({ alias: [], etiquetas: [] });
    // Solo cambian los alias: sale otra lista; y solo las etiquetas, otra.
    d.cambiarConjunto("n3", "aliases", ["Drei"]);
    await hasta(() => vistos.at(-1)?.find((n) => n.id === "n3")?.alias[0] === "Drei");
    d.cambiarConjunto("n3", "tags", ["número"]);
    await hasta(() => vistos.at(-1)?.find((n) => n.id === "n3")?.etiquetas[0] === "número");
  });

  it("un nodo que el demonio no puede leer ahora se queda con los alias y las etiquetas que tenía (la regla de los títulos)", async () => {
    const d = demonio();
    d.crearNodo("n3", "Tres", "", { alias: ["Third"], etiquetas: ["num"] });
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, { refrescoTitulosMs: 20 });
    const t = pestaña();
    const vistos: NodoDelIndice[][] = [];
    t.alIndice = (nodos) => vistos.push(nodos);
    t.pedirIndice();
    await hasta(() => vistos.length === 1);
    d.noDisponibles.add("n3");
    // Algo que sí cambia, para que salga otra lista.
    d.renombrar("n1", "Uno");
    await hasta(() => vistos.at(-1)?.find((n) => n.id === "n1")?.titulo === "Uno");
    expect(vistos.at(-1)?.find((n) => n.id === "n3")).toEqual({
      id: "n3",
      titulo: "Tres",
      alias: ["Third"],
      etiquetas: ["num"],
    });
  });

  it("llega con los títulos de los nodos (no los de la colección) y se pone al día: un nodo nuevo, otro título, uno quitado", async () => {
    const d = demonio();
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, { refrescoTitulosMs: 20 });
    const t = pestaña();
    const vistos: { id: string; titulo: string }[][] = [];
    t.alIndice = (nodos) => vistos.push(nodos);
    t.pedirIndice();
    await hasta(() => vistos.length === 1);
    expect(vistos[0]).toEqual([
      { id: "n1", titulo: "n1", alias: [], etiquetas: [] },
      { id: "n2", titulo: "n2", alias: [], etiquetas: [] },
    ]);
    // El título de la colección es solo una pista (MAE): cambiarlo no cambia el índice.
    d.tituloEnLaColeccion("n1", "Pista vieja");
    // Renombrar el nodo (su documento, no la colección) llega en el siguiente refresco.
    d.renombrar("n1", "Uno");
    await hasta(() => vistos.at(-1)?.find((n) => n.id === "n1")?.titulo === "Uno");
    expect(vistos.some((l) => l.some((n) => n.titulo === "Pista vieja"))).toBe(false);
    d.crearNodo("n3", "Tres");
    await hasta(() => vistos.at(-1)?.some((n) => n.id === "n3") === true);
    d.quitarNodo("n2");
    await hasta(() => vistos.at(-1)?.some((n) => n.id === "n2") === false);
    // Una pestaña que lo pide después lo tiene enseguida, ya al día.
    const otra = pestaña();
    let suyo: { id: string; titulo: string }[] | undefined;
    otra.alIndice = (nodos) => (suyo = nodos);
    otra.pedirIndice();
    await hasta(() => suyo !== undefined);
    expect(suyo?.map((n) => n.id).sort()).toEqual(["n1", "n3"]);
  });

  it("solo a quien lo pidió, y no cada vez que cambia algo de la colección o se refrescan los títulos sin cambios", async () => {
    const d = demonio();
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, { refrescoTitulosMs: 20 });
    const [conIndice, sinIndice] = [pestaña(), pestaña()];
    let a = 0;
    let b = 0;
    conIndice.alIndice = () => a++;
    sinIndice.alIndice = () => b++;
    conIndice.pedirIndice();
    await hasta(() => a === 1);
    const listas = () => d.peticiones.filter((x) => x.metodo === "kb/query.list").length;
    // Un cambio de rol de otro (la colección cambia, los nodos no) y dos refrescos de los títulos sin
    // cambios: nada que mandar.
    d.ponerMiembro("SHA256:otra", "viewer");
    const ahora = listas();
    await hasta(() => listas() >= ahora + 2);
    expect(a).toBe(1);
    // Un título que cambia, sí: una vez.
    d.renombrar("n1", "Uno");
    await hasta(() => a === 2);
    const despues = listas();
    await hasta(() => listas() >= despues + 2);
    expect(a).toBe(2);
    expect(b).toBe(0);
  });

  it("si la sesión termina, la lista ya no se da", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const t = pestaña();
    let estado = "";
    t.alCambiarEstado = (e) => (estado = e.estado);
    let vistas = 0;
    t.alIndice = () => vistas++;
    t.pedirIndice();
    await hasta(() => vistas === 1);
    d.quitarMiembro(HB);
    await hasta(() => estado === "bloqueado");
    const tarde = pestaña();
    let tardias = 0;
    tarde.alIndice = () => tardias++;
    let estadoTarde = "";
    tarde.alCambiarEstado = (e) => (estadoTarde = e.estado);
    tarde.pedirIndice();
    await hasta(() => estadoTarde === "bloqueado");
    await new Promise((r) => setTimeout(r, 30));
    expect(tardias).toBe(0);
  });
});

describe("el tope del cuerpo de un nodo (ADR-109 D6)", () => {
  it("lo que lo pasaría no se acepta: la pestaña vuelve al texto de antes, dice por qué, y nada sale", async () => {
    const d = demonio();
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, { topeCuerpoNodo: 10 });
    const t = await abrir(pestaña(), "n2");
    const avisos: string[] = [];
    t.nodo.alAviso = (m) => avisos.push(m);
    const otra = await abrir(pestaña(), "n2");
    // "dos" (3 bytes) más 10: 13, por encima del tope. El cursor, al final de lo escrito.
    t.lienzo.dispatch({ selection: { anchor: 3 } });
    escribir(t, 3, "0123456789");
    await hasta(() => texto(t) === "dos" && avisos.length > 0);
    expect(avisos.at(-1)).toMatch(/pasaría de 10 bytes/);
    // Sigue donde estaba (dentro del texto), no al principio.
    expect(t.lienzo.state.selection.main.head).toBe(3);
    expect(texto(otra)).toBe("dos");
    expect(d.texto("n2")).toBe("dos");
    expect(d.peticiones.filter((x) => x.metodo === "kb/node_update")).toEqual([]);
    // Y lo que cabe, sí.
    escribir(t, 3, "1234567");
    await hasta(() => d.texto("n2") === "dos1234567");
  });

  it("escribiendo deprisa cerca del tope, lo que cabe se queda (cambio a cambio, como MAE)", async () => {
    const d = demonio();
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, { topeCuerpoNodo: 5 });
    const t = await abrir(pestaña(), "n2");
    // Tres teclas seguidas: la primera sale sola, las otras dos juntas en el siguiente empujón; de
    // esas, "2" cabe (5 bytes) y "3" no.
    for (const c of ["1", "2", "3"]) escribir(t, t.lienzo.state.doc.length, c);
    await hasta(() => d.texto("n2") === "dos12" && texto(t) === "dos12");
  });

  it("con lo que cabía aceptado y el resto rechazado, la pestaña no vuelve a mandar lo rechazado", async () => {
    const d = demonio();
    const b = navegador(d, "editor-b", undefined, undefined, { topeCuerpoNodo: 5 }).espiada();
    const t = await abrir(b.cliente, "n2");
    // Tres teclas en un solo empujón: "1" y "2" caben (5 bytes), "3" no.
    for (const c of ["1", "2", "3"]) {
      const fin = t.lienzo.state.doc.length;
      t.lienzo.dispatch({ changes: { from: fin, insert: c }, selection: { anchor: fin + 1 } });
    }
    t.nodo.trasCambio();
    await hasta(() => d.texto("n2") === "dos12" && texto(t) === "dos12");
    await new Promise((r) => setTimeout(r, 50));
    expect(t.lienzo.state.selection.main.head).toBe(5);
    expect(b.espia.enviados.filter((m) => m.t === "empujar")).toHaveLength(1);
    // El rechazo y la recarga llegan antes que los cambios de lo aceptado.
    const tipos = b.espia.recibidos.map((m) => (m as { t: string }).t);
    expect(tipos.indexOf("rechazado")).toBeLessThan(tipos.lastIndexOf("cambios"));
  });

  it("al recargar por el tope, el cursor vuelve a donde estaba antes de lo rechazado (no al final)", async () => {
    const d = demonio();
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, { topeCuerpoNodo: 10 });
    const t = await abrir(pestaña(), "n2");
    // Se pega en medio ("d|os"), y el cursor queda detrás de lo pegado: 13 bytes, no cabe.
    t.lienzo.dispatch({ changes: { from: 1, insert: "0123456789" }, selection: { anchor: 11 } });
    t.nodo.trasCambio();
    await hasta(() => texto(t) === "dos" && sendableUpdates(t.lienzo.state).length === 0);
    expect(t.lienzo.state.selection.main.head).toBe(1);
  });

  it("al recargar por el tope, lo aceptado no se pierde ni se dice perdido, y el cursor queda detrás de ello", async () => {
    const d = new DemonioFalso("kb1", { n1: "abc" }, HA);
    d.ponerMiembro(HB, "editor");
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, { topeCuerpoNodo: 7 });
    const t = await abrir(pestaña(), "n1");
    const avisos: string[] = [];
    t.nodo.alAviso = (m) => avisos.push(m);
    // Dos teclas en un empujón: "😀" (4 bytes: 7, cabe) y la Z (8: no).
    t.lienzo.dispatch({ changes: { from: 0, insert: "😀" }, selection: { anchor: 2 } });
    t.lienzo.dispatch({ changes: { from: 2, insert: "Z" }, selection: { anchor: 3 } });
    t.nodo.trasCambio();
    await hasta(() => texto(t) === "😀abc" && sendableUpdates(t.lienzo.state).length === 0);
    // Detrás del "😀" (que se aceptó), no antes: solo la Z se lleva hacia atrás.
    expect(t.lienzo.state.selection.main.head).toBe(2);
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toMatch(
      /: 1 cambio\(s\) sin aceptar se perdieron \(el nodo pasaría de 7 bytes/,
    );
    await hasta(() => d.texto("n1") === "😀abc");
    // El rechazo por el tope era para esa recarga: la siguiente (otra cosa) no lo usa.
    t.lienzo.dispatch({ changes: { from: 0, insert: "q" } });
    const version = getSyncedVersion(t.lienzo.state);
    t.nodo.recibir({ t: "recargar", nodo: "n1", texto: "😀abc", version });
    expect(avisos).toEqual([
      avisos[0],
      "el texto se volvió a cargar: 1 cambio(s) sin aceptar se perdieron",
    ]);
  });

  it("al recargar por el tope, lo borrado que se pierde vuelve delante del cursor (donde estaba antes de borrarlo)", async () => {
    const d = new DemonioFalso("kb1", { n1: "abcd" }, HA);
    d.ponerMiembro(HB, "editor");
    const { pestaña } = navegador(d, "editor-b", undefined, undefined, { topeCuerpoNodo: 4 });
    const t = await abrir(pestaña(), "n1");
    // En un empujón: una Q al principio (5 bytes: no cabe) y, al final, la tecla de retroceso.
    t.lienzo.dispatch({ changes: { from: 0, insert: "Q" }, selection: { anchor: 5 } });
    t.lienzo.dispatch({ changes: { from: 4, to: 5 }, selection: { anchor: 4 } });
    t.nodo.trasCambio();
    await hasta(() => texto(t) === "abcd" && sendableUpdates(t.lienzo.state).length === 0);
    expect(t.lienzo.state.selection.main.head).toBe(4);
  });

  it("una pestaña que se había quedado atrás recarga con el cursor dentro del texto nuevo, nunca entre las mitades de un carácter", async () => {
    const d = demonio();
    const { pestaña } = navegador(d);
    const t = await abrir(pestaña(), "n2");
    const avisos: string[] = [];
    t.nodo.alAviso = (m) => avisos.push(m);
    const version = t.nodo.estado ? getSyncedVersion(t.nodo.estado) : 0;
    t.lienzo.dispatch({ selection: { anchor: 3 } });
    // Su texto ("dos") no es el nuevo (como al recargar porque le faltaba algo): el 3 cae entre las
    // dos mitades del segundo "😀".
    t.nodo.recibir({ t: "recargar", nodo: "n2", texto: "😀😀", version });
    expect(t.lienzo.state.selection.main.head).toBe(2);
    // Y si el texto nuevo es más corto, al final.
    t.nodo.recibir({ t: "recargar", nodo: "n2", texto: "x", version });
    expect(t.lienzo.state.selection.main.head).toBe(1);
    // Sin nada suyo sin aceptar, nada se perdió: no lo dice.
    expect(avisos).toEqual([]);
  });
});

describe("not_member: «try again» and the tab being seen again (no-access.ts)", () => {
  async function blocked() {
    const d = new DemonioFalso("kb1", { n1: "uno" }, HA);
    d.restrictive = true;
    const { pestaña } = navegador(d);
    const client = pestaña();
    await expect(client.abrir("n1")).rejects.toThrow(NO_ACCESS_TEXT);
    await hasta(() => client.estado.estado === "bloqueado");
    expect(client.estado.detalle).toBe(NO_ACCESS_TEXT);
    expect(client.estado.motivo).toBe("sin-acceso");
    const joins = () => d.peticiones.filter((x) => x.metodo === "kb/join").length;
    expect(joins()).toBe(1);
    return { d, client, joins };
  }
  const settle = () => new Promise((r) => setTimeout(r, 100));

  it("«try again» makes exactly one kb/join; once allowed, it joins and the page opens", async () => {
    const { d, client, joins } = await blocked();
    client.retryAccess();
    await hasta(() => joins() === 2);
    await settle();
    expect(joins()).toBe(2);
    expect(client.estado.detalle).toBe(NO_ACCESS_TEXT);
    d.ponerMiembro(HB, "editor");
    client.retryAccess();
    const { lienzo } = await abrir(client, "n1");
    expect(texto({ lienzo })).toBe("uno");
    await hasta(() => client.estado.estado === "en-linea");
    expect(joins()).toBe(3);
    // In line, the request does nothing.
    client.retryAccess();
    await settle();
    expect(joins()).toBe(3);
  });

  it("a join waiting to be accepted (status pending): its own sentence, and «try again» joins once accepted", async () => {
    const d = new DemonioFalso("kb1", { n1: "uno" }, HA);
    const { pestaña } = navegador(d);
    const client = pestaña();
    await expect(client.abrir("n1")).rejects.toThrow(JOIN_PENDING_TEXT);
    await hasta(() => client.estado.estado === "bloqueado");
    expect(client.estado.detalle).toBe(JOIN_PENDING_TEXT);
    expect(client.estado.motivo).toBe("pendiente");
    expect(isNoAccess(client.estado.motivo)).toBe(true);
    expect(noAccessSentence(client.estado.motivo, "en")).toBe(NO_ACCESS.en.pending);
    expect(detalleEnIdioma(JOIN_PENDING_TEXT, "en", client.estado.motivo)).toBe(
      NO_ACCESS.en.pending,
    );
    const joins = () => d.peticiones.filter((x) => x.metodo === "kb/join").length;
    expect(joins()).toBe(1);
    d.ponerMiembro(HB, "editor");
    client.retryAccess();
    const { lienzo } = await abrir(client, "n1");
    expect(texto({ lienzo })).toBe("uno");
    await hasta(() => client.estado.estado === "en-linea");
    expect(joins()).toBe(2);
  });

  it("the tab seen again (visibilitychange and focus together) re-checks once; hidden, not at all", async () => {
    const { client, joins } = await blocked();
    const doc = Object.assign(new EventTarget(), { hidden: true });
    const win = new EventTarget();
    onTabSeen(doc, win, () => {
      client.retryAccess();
    });
    doc.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(joins()).toBe(1);
    doc.hidden = false;
    doc.dispatchEvent(new Event("visibilitychange"));
    win.dispatchEvent(new Event("focus"));
    await hasta(() => joins() === 2);
    await settle();
    expect(joins()).toBe(2);
  });

  it("seen again and again (switching windows): at most one check per gap, so the page is not remounted each time", () => {
    const doc = Object.assign(new EventTarget(), { hidden: false });
    const win = new EventTarget();
    let t = 1_000;
    let checks = 0;
    onTabSeen(
      doc,
      win,
      () => checks++,
      30_000,
      () => t,
    );
    win.dispatchEvent(new Event("focus"));
    expect(checks).toBe(1);
    t += 29_999;
    win.dispatchEvent(new Event("focus"));
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(checks).toBe(1);
    t += 1;
    win.dispatchEvent(new Event("focus"));
    expect(checks).toBe(2);
  });
});

describe("why the session ended reaches the tab (motivoSesion)", () => {
  function setup() {
    const d = demonio();
    const { espiada } = navegador(d);
    return { d, ...espiada() };
  }

  it("an open page that stops carries it in its mode", async () => {
    const { d, cliente, espia } = setup();
    await abrir(cliente, "n1");
    d.retirada = true;
    d.cerrarDocumento(HB, undefined, "slow_consumer");
    await hasta(() => cliente.estado.estado === "bloqueado");
    const stopped = () =>
      espia.recibidos
        .map((m) => (m as { modo?: ModoNodo }).modo?.parado)
        .find((p) => p !== undefined);
    await hasta(() => stopped() !== undefined);
    expect(stopped()).toMatchObject({ motivo: "detenido", motivoSesion: "retirada" });
  });

  it("a page that is not opened carries it in the error the tab gets", async () => {
    const { d, cliente } = setup();
    d.retirada = true;
    const error = await cliente.abrir("n1").then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(PaginaNoAbierta);
    expect((error as PaginaNoAbierta).motivoSesion).toBe("retirada");
  });
});

describe("Despachador.reconectar: tras vincular la clave o el alta en la KB (ADR-0017, enmienda del 2026-12-04)", () => {
  it("la sesión terminada por no ser miembro vuelve sin cerrar la pestaña: tras el alta, otro proveedor se une y la página se abre", async () => {
    // HB aún no es miembro de la KB: kb/join «pending».
    const d = new DemonioFalso("kb1", { n1: "uno", n2: "dos" }, HA);
    const { despacho, pestaña } = navegador(d);
    const cliente = pestaña();
    const estados: string[] = [];
    cliente.alCambiarEstado = (e) => estados.push(e.estado);
    await expect(cliente.abrir("n1")).rejects.toThrow(/solicitud pendiente/);
    await hasta(() => cliente.estado.estado === "bloqueado");
    expect(proveedores).toHaveLength(1);
    // Sin el alta todavía: vuelve a probar, y vuelve a quedarse fuera (reanudable otra vez).
    expect(despacho.reconectar()).toBe(true);
    await hasta(() => proveedores.length === 2 && proveedores[1]?.estado === "bloqueado");
    // Con el alta: la misma pestaña, en línea, y la página se abre.
    d.ponerMiembro(HB, "editor");
    expect(despacho.reconectar()).toBe(true);
    const { lienzo } = await abrir(cliente, "n1");
    expect(texto({ lienzo })).toBe("uno");
    await hasta(() => cliente.estado.estado === "en-linea");
    expect(estados).toContain("conectando");
    expect(proveedores).toHaveLength(3);
    // En línea, no hay nada que reanudar.
    expect(despacho.reconectar()).toBe(false);
    expect(proveedores).toHaveLength(3);
  });

  it("la clave de la sesión revocada (4410: se sustituyó): el proveedor no vuelve solo, pero tras arreglarlo fuera otro sí (#73)", async () => {
    // Un administrador quita la clave de la cuenta (la revoca) y la vincula a otra mientras la página
    // de la clave espera: «Comprobar otra vez» tenía que poder volver a conectar. Antes, la sesión
    // terminaba sin poder reanudarse, y la página se quedaba en «Comprobando…» sin pedir nada más.
    const d = new DemonioFalso("kb1", { n1: "uno" }, HA);
    d.ponerMiembro(HB, "editor");
    const { despacho, pestaña } = navegador(d);
    const cliente = pestaña();
    await abrir(cliente, "n1");
    await hasta(() => cliente.estado.estado === "en-linea");
    d.cerrarCon(HB, 4410, "key_revoked");
    await hasta(() => cliente.estado.estado === "bloqueado");
    expect(cliente.estado.motivo).toBe("clave-sustituida");
    // Solo, no vuelve: la clave revocada no vale ni reconectando.
    await new Promise((r) => setTimeout(r, 50));
    expect(d.conexiones).toBe(1);
    expect(proveedores).toHaveLength(1);
    // Con la página abierta en la pestaña, no: lo que la pestaña guarde sin mandar se perdería al
    // montarla otra vez.
    expect(despacho.intentarReconectar()).toBe("algo-abierto");
    expect(proveedores).toHaveLength(1);
    cliente.cerrar("n1");
    const abiertas = () =>
      [
        ...(despacho as unknown as { pestanas: Set<{ nodos: Map<string, unknown> }> }).pestanas,
      ].some((q) => q.nodos.size > 0);
    await hasta(() => !abiertas());
    // Tras vincular otra (fuera de aquí), la página de la clave lo pide: otra sesión, que MAE autentica
    // de nuevo.
    expect(despacho.reconectar()).toBe(true);
    await hasta(() => d.conexiones === 2 && cliente.estado.estado === "en-linea");
    expect(proveedores).toHaveLength(2);
  });

  it("4410 antes de session/hello (la clave revocada al abrir): igual que después, con su motivo y reanudable; no vuelve solo (#73, Firefox)", async () => {
    // Antes, un cierre antes del saludo era un corte más: «sin-conexion», sin motivo, y se reconectaba
    // solo; la página de la clave no sabía que la clave ya no valía.
    const d = new DemonioFalso("kb1", { n1: "uno" }, HA);
    d.ponerMiembro(HB, "editor");
    let intentos = 0;
    const { despacho, pestaña } = navegador(d, "editor-b", undefined, undefined, {
      conectar: () => {
        intentos++;
        return intentos === 1
          ? Promise.reject(new CerradaAntesDelSaludo("4410 key_revoked", 4410))
          : d.conectar(HB);
      },
    });
    const cliente = pestaña();
    await hasta(() => cliente.estado.estado === "bloqueado");
    expect(cliente.estado.motivo).toBe("clave-sustituida");
    await new Promise((r) => setTimeout(r, 50));
    expect(intentos).toBe(1);
    expect(despacho.reconectar()).toBe(true);
    await hasta(() => cliente.estado.estado === "en-linea");
    expect(intentos).toBe(2);
  });

  it("la clave revocada con algo sin mandar: tampoco reanuda (se mandaría con otra clave)", async () => {
    const d = new DemonioFalso("kb1", { n1: "uno" }, HA);
    d.ponerMiembro(HB, "editor");
    const { despacho, pestaña } = navegador(d, "editor-b", undefined, undefined, {
      firma: { debe: () => true, firmar: () => null },
    });
    const cliente = pestaña();
    const t = await abrir(cliente, "n1");
    escribir(t, 0, "sin mandar ");
    await hasta(() => proveedores[0]?.hayPendiente === true);
    d.cerrarCon(HB, 4410, "key_revoked");
    await hasta(() => cliente.estado.estado === "bloqueado");
    // Reanudable (la clave revocada se arregla fuera): lo que lo impide es lo que no se mandó.
    expect(proveedores[0]?.reanudable).toBe(true);
    expect(proveedores[0]?.hayPendiente).toBe(true);
    expect(despacho.intentarReconectar()).toBe("algo-abierto");
    expect(proveedores).toHaveLength(1);
  });

  it("con algo sin mandar, nunca (se perdería); ni si la sesión no terminó por algo que se arregla fuera", async () => {
    const creados: { reanudable: boolean; hayPendiente: boolean; cerrado: boolean }[] = [];
    const despacho = new Despachador(() => {
      const p = {
        reanudable: true,
        hayPendiente: true,
        cerrado: false,
        alCambiarNodos: () => undefined,
        alFallarLista: () => undefined,
        alPresencia: () => undefined,
        alNodoListo: () => undefined,
        alCambiarEstado: () => undefined,
        cerrar() {
          this.cerrado = true;
        },
      };
      creados.push(p);
      return p as unknown as ProveedorMae;
    });
    // Antes de saludar ninguna pestaña, no hay proveedor que reanudar.
    expect(despacho.reconectar()).toBe(false);
    const canal = new MessageChannel();
    canales.push(canal);
    despacho.conectar(canal.port1);
    canal.port2.postMessage({ t: "hola", editor: "editor-b", kb: "kb1", url: "ws://falso" });
    await hasta(() => creados.length === 1);
    const primero = creados[0];
    if (primero === undefined) throw new Error("sin proveedor");
    expect(despacho.reconectar()).toBe(false);
    primero.hayPendiente = false;
    primero.reanudable = false;
    expect(despacho.reconectar()).toBe(false);
    expect(creados).toHaveLength(1);
    primero.reanudable = true;
    expect(despacho.reconectar()).toBe(true);
    expect(creados).toHaveLength(2);
    expect(primero.cerrado).toBe(true);
  });

  it("el fallo de la lista del proveedor de antes deja de decirse en el índice al reconectar", async () => {
    const fallos: ((motivo: string | undefined) => void)[] = [];
    const despacho = new Despachador(() => {
      const p = {
        reanudable: true,
        hayPendiente: false,
        alCambiarNodos: () => undefined,
        alFallarLista: (f: (motivo: string | undefined) => void) => {
          fallos.push(f);
          return () => undefined;
        },
        alPresencia: () => undefined,
        alNodoListo: () => undefined,
        alCambiarEstado: () => undefined,
        cerrar: () => undefined,
      };
      return p as unknown as ProveedorMae;
    });
    const canal = new MessageChannel();
    canales.push(canal);
    const recibido: { t: string; motivo?: string }[] = [];
    canal.port2.onmessage = (e: MessageEvent<{ t: string; motivo?: string }>) => {
      recibido.push(e.data);
    };
    despacho.conectar(canal.port1);
    canal.port2.postMessage({ t: "hola", editor: "editor-b", kb: "kb1", url: "ws://falso" });
    canal.port2.postMessage({ t: "indice" });
    await hasta(() => fallos.length === 1);
    fallos[0]?.("kb/query.list: sin nodes");
    await hasta(() => recibido.some((m) => m.t === "indice-fallo" && m.motivo !== undefined));
    expect(despacho.reconectar()).toBe(true);
    await hasta(() => recibido.filter((m) => m.t === "indice-fallo").length === 2);
    expect(recibido.filter((m) => m.t === "indice-fallo").at(-1)).toEqual({ t: "indice-fallo" });
  });
});
