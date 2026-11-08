// SPDX-License-Identifier: GPL-3.0-or-later
// Las pestañas y el SharedWorker por dentro (src/editor/pestana.ts, src/editor/despacho.ts), con
// MessageChannel de verdad, el proveedor de verdad y el demonio de mentira: varias pestañas de un
// navegador sobre el mismo nodo, sin Y.Doc en ninguna.
import { getSyncedVersion } from "@codemirror/collab";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { afterEach, describe, expect, it } from "vitest";
import { Despachador } from "../../src/editor/despacho.ts";
import type { DePestana } from "../../src/editor/mensajes.ts";
import {
  ClientePestana,
  type Lienzo,
  type NodoEnPestana,
  type PuertoPestana,
} from "../../src/editor/pestana.ts";
import { ProveedorMae } from "../../src/editor/proveedor.ts";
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

async function hasta(cond: () => boolean, ms = 3000): Promise<void> {
  const fin = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > fin) throw new Error("no llegó a tiempo");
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
  retener = false;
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
    for (const m of this.retenidos.splice(0)) this.puerto.postMessage(m);
    for (const e of this.entrantes.splice(0)) this.oyente?.(e);
  }
  addEventListener(tipo: "message", f: (e: { data: unknown }) => void): void {
    this.oyente = f;
    this.puerto.addEventListener(tipo, (e) => {
      if (this.retener) this.entrantes.push({ data: e.data });
      else f(e);
    });
  }
  start(): void {
    this.puerto.start();
  }
}

function navegador(d: DemonioFalso, editor = "editor-b", maxCambios?: number) {
  const despacho = new Despachador((c) => {
    const p = new ProveedorMae({
      kb: c.kb,
      conectar: () => d.conectar(HUELLAS[c.editor] ?? "SHA256:nadie"),
      espera: () => 5,
    });
    proveedores.push(p);
    return p;
  }, maxCambios);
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

describe("pestañas y SharedWorker", () => {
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
