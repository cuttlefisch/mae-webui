// SPDX-License-Identifier: GPL-3.0-or-later
// El nodo compartido (src/editor/nodo.ts) y el proveedor MAE (src/editor/proveedor.ts), contra un
// demonio de mentira (pruebas/comun/demonio-falso.ts). Contra el de verdad, por C:
// pruebas/entorno/editor.test.ts.
import { ChangeSet } from "@codemirror/state";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { instantiate } from "mae-crypto";
import * as Y from "yjs";
import { aBase64 } from "../../src/comun/base64.ts";
import { docNodo, estadoBase64, idClienteKb } from "../../src/demonio/kb.ts";
import { ID_EXTERNO } from "../../src/editor/autoridad.ts";
import {
  MAX_UPDATE_MAE,
  NodoBloqueado,
  NodoCompartido,
  NodoSoloLectura,
  ORIGEN_LOCAL,
} from "../../src/editor/nodo.ts";
import {
  epocaDe,
  MENSAJE_SIN_CLAVE,
  leerColeccion,
  ProveedorMae,
  type Conexion,
  type EstadoProveedor,
  type OpcionesProveedor,
} from "../../src/editor/proveedor.ts";
import type { OperacionPorFirmar } from "../../src/editor/llavero.ts";
import { FirmaDelDemonio } from "../../src/editor/sesion-servidor.ts";
import { DemonioFalso, NEGATIVA_SOLO_LECTURA } from "../comun/demonio-falso.ts";
import {
  MENSAJE_REINTENTANDO,
  MENSAJE_SIN_REINTENTAR,
  type Motivo,
} from "../../src/editor/mensajes.ts";
import { MAX_REINTENTOS_GUARDADO } from "../../src/editor/reintento.ts";

const HA = "SHA256:huella-de-a";
const HB = "SHA256:huella-de-b";
const ID_A = idClienteKb(HA, 0n);

/** Lo que haría una pestaña al día: un cambio sobre la versión actual. */
function escribir(nodo: NodoCompartido, pos: number, texto: string, quien = "t") {
  return nodo.empujar(nodo.autoridad.version, [
    {
      changes: ChangeSet.of({ from: pos, insert: texto }, nodo.autoridad.longitud, "\n"),
      clientID: quien,
    },
  ]);
}

async function hasta(cond: () => boolean, ms = 2000, que?: string): Promise<void> {
  const fin = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > fin) throw new Error(`no llegó a tiempo${que ? `: ${que}` : ""}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const cuerpo = (doc: Y.Doc) => (doc.getMap("node").get("body") as Y.Text).toJSON();

/** Los identificadores de cliente de las operaciones de un cambio. */
const clientesDe = (u: Uint8Array | undefined) =>
  new Set(Y.decodeUpdate(u ?? new Uint8Array()).structs.map((st) => st.id.client));

describe("NodoCompartido", () => {
  it("pone el identificador derivado después de cargar: con operaciones suyas de antes, no cambia", () => {
    // El estado lo escribió esta misma identidad antes (operaciones con ID_A).
    const estado = estadoBase64(
      docNodo({ id: "n", titulo: "n", cuerpo: "hola", creado: "0" }, ID_A),
    );
    const nodo = new NodoCompartido(estado, ID_A);
    expect(nodo.doc.clientID).toBe(ID_A);
    // Un cambio de otro tampoco lo cambia.
    const otro = new Y.Doc();
    Y.applyUpdate(
      otro,
      nodo.doc.getMap("node").doc ? Y.encodeStateAsUpdate(nodo.doc) : new Uint8Array(),
    );
    otro.clientID = 4242;
    const antes = Y.encodeStateVector(otro);
    (otro.getMap("node").get("body") as Y.Text).insert(0, "¡");
    nodo.aplicarRemoto(aBase64(Y.encodeStateAsUpdate(otro, antes)));
    expect(nodo.doc.clientID).toBe(ID_A);
    expect(nodo.bloqueado).toBeUndefined();
    // Y lo que escribe una pestaña sale con el identificador derivado.
    escribir(nodo, 5, " y adiós");
    const p = nodo.pendiente();
    expect(p).toBeDefined();
    const clientes = Y.decodeUpdate(p?.update ?? new Uint8Array()).structs.map((s) => s.id.client);
    expect(new Set(clientes)).toEqual(new Set([ID_A]));
    expect(cuerpo(nodo.doc)).toBe("¡hola y adiós");
  });

  it("si llegan operaciones nuevas de su mismo identificador (otro escribe con su identidad), se bloquea", () => {
    const estado = estadoBase64(docNodo({ id: "n", titulo: "n", cuerpo: "x", creado: "0" }, 1));
    const nodo = new NodoCompartido(estado, ID_A);
    const bloqueos: NodoBloqueado[] = [];
    nodo.alBloquearse((e) => bloqueos.push(e));
    const gemelo = new Y.Doc();
    Y.applyUpdate(gemelo, Y.encodeStateAsUpdate(nodo.doc));
    gemelo.clientID = ID_A;
    const antes = Y.encodeStateVector(gemelo);
    (gemelo.getMap("node").get("body") as Y.Text).insert(1, "!");
    nodo.aplicarRemoto(aBase64(Y.encodeStateAsUpdate(gemelo, antes)));
    expect(nodo.bloqueado).toBeInstanceOf(NodoBloqueado);
    expect(bloqueos).toHaveLength(1);
    expect(() => escribir(nodo, 0, "a")).toThrow(NodoBloqueado);
  });

  it("si el texto de las pestañas y el del Y.Doc dejan de coincidir, se bloquea", () => {
    const estado = estadoBase64(docNodo({ id: "n", titulo: "n", cuerpo: "abc", creado: "0" }, 1));
    const nodo = new NodoCompartido(estado, ID_A);
    // Alguien toca el cuerpo sin pasar por la autoridad.
    nodo.doc.transact(() => {
      (nodo.doc.getMap("node").get("body") as Y.Text).insert(0, "?");
    }, ORIGEN_LOCAL);
    expect(() => escribir(nodo, 0, "z")).toThrow(NodoBloqueado);
    expect(nodo.bloqueado?.message).toMatch(/no coinciden/);
  });

  it("y si deja de coincidir sin que cambie la longitud, lo ve tras el siguiente cambio remoto", () => {
    const estado = estadoBase64(docNodo({ id: "n", titulo: "n", cuerpo: "abc", creado: "0" }, 1));
    const nodo = new NodoCompartido(estado, ID_A);
    nodo.doc.transact(() => {
      const c = nodo.doc.getMap("node").get("body") as Y.Text;
      c.delete(0, 1);
      c.insert(0, "?");
    }, ORIGEN_LOCAL);
    const otro = new Y.Doc();
    Y.applyUpdate(otro, Y.encodeStateAsUpdate(nodo.doc));
    otro.clientID = 77;
    const antes = Y.encodeStateVector(otro);
    otro.getMap("node").set("title", "otro título");
    nodo.aplicarRemoto(aBase64(Y.encodeStateAsUpdate(otro, antes)));
    expect(nodo.bloqueado?.message).toMatch(/no coinciden/);
  });

  it("los cambios de las pestañas van al Y.Doc y a lo pendiente; los remotos, a la autoridad", () => {
    const estado = estadoBase64(
      docNodo({ id: "n", titulo: "n", cuerpo: "a\r\nb", creado: "0" }, 1),
    );
    const nodo = new NodoCompartido(estado, ID_A);
    const vistos: string[] = [];
    nodo.alCambiar((nuevos) => vistos.push(...nuevos.map((c) => c.clientID)));
    escribir(nodo, 1, "𝄞", "pestaña-1");
    expect(cuerpo(nodo.doc)).toBe("a𝄞\r\nb");
    const p = nodo.pendiente();
    expect(p?.cuantos).toBe(1);
    // Lo pendiente, aplicado a una copia del estado de partida, da lo mismo.
    const copia = new Y.Doc();
    Y.applyUpdate(
      copia,
      Y.encodeStateAsUpdate(docNodo({ id: "n", titulo: "n", cuerpo: "a\r\nb", creado: "0" }, 1)),
    );
    Y.applyUpdate(copia, p?.update ?? new Uint8Array());
    expect(cuerpo(copia)).toBe("a𝄞\r\nb");
    nodo.confirmar(1);
    expect(nodo.pendiente()).toBeUndefined();
    // Un cambio remoto.
    const otro = new Y.Doc();
    Y.applyUpdate(otro, Y.encodeStateAsUpdate(nodo.doc));
    otro.clientID = 99;
    const antes = Y.encodeStateVector(otro);
    (otro.getMap("node").get("body") as Y.Text).insert(0, "\r");
    nodo.aplicarRemoto(aBase64(Y.encodeStateAsUpdate(otro, antes)));
    expect(nodo.autoridad.texto).toBe("\ra𝄞\r\nb");
    expect(vistos).toEqual(["pestaña-1", ID_EXTERNO]);
    expect(nodo.pendiente()).toBeUndefined();
  });
});

describe("NodoCompartido: oyentes", () => {
  it("un oyente que falla no deja sin aviso a los demás, y su error se informa", () => {
    const estado = estadoBase64(docNodo({ id: "n", titulo: "n", cuerpo: "ab", creado: "0" }, 1));
    const nodo = new NodoCompartido(estado, ID_A);
    const informado = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const vistos: number[] = [];
    nodo.alCambiar(() => {
      throw new Error("oyente roto");
    });
    nodo.alCambiar((nuevos) => vistos.push(nuevos.length));
    try {
      expect(() => escribir(nodo, 0, "x")).not.toThrow();
      expect(vistos).toEqual([1]);
      expect(informado).toHaveBeenCalledTimes(1);
      expect(nodo.bloqueado).toBeUndefined();
    } finally {
      informado.mockRestore();
    }
  });
});

describe("leerColeccion: la lista de nodos", () => {
  it("todos los nodos, valga lo que valga su pista de título (el título no sale de la colección)", () => {
    const doc = new Y.Doc();
    const nodos = new Y.Map<unknown>();
    doc.getMap("collection").set("nodes", nodos);
    const texto = new Y.Text();
    texto.insert(0, "no soy título");
    nodos.set("n1", "  Uno  ");
    nodos.set("n2", "");
    nodos.set("n3", 7);
    nodos.set("n4", texto);
    const { nodos: ids } = leerColeccion(doc, "SHA256:x");
    expect([...ids]).toEqual(["n1", "n2", "n3", "n4"]);
  });
});

describe("epocaDe", () => {
  it("lee la época de member_roles; sin entrada, no es miembro", () => {
    const doc = new Y.Doc();
    const roles = new Y.Map<unknown>();
    doc.getMap("collection").set("member_roles", roles);
    roles.set(HA, { role: "owner", epoch: "0" });
    roles.set(HB, { role: "editor", epoch: "18446744073709551615" });
    const estado = estadoBase64(doc);
    expect(epocaDe(estado, HA)).toBe(0n);
    expect(epocaDe(estado, HB)).toBe(18446744073709551615n);
    expect(() => epocaDe(estado, "SHA256:otra")).toThrow(/no es miembro/);
  });
});

describe("NodoCompartido: lectura, época y lotes", () => {
  // Sin el tope del cuerpo (0): estas pruebas son de lotes y transporte; el tope tiene las suyas.
  const nuevo = (cuerpo = "abc") =>
    new NodoCompartido(
      estadoBase64(docNodo({ id: "n", titulo: "n", cuerpo, creado: "0" }, 1)),
      ID_A,
      0,
    );

  it("en solo lectura no acepta cambios de las pestañas, pero sigue recibiendo los de MAE", () => {
    const nodo = nuevo();
    nodo.ponerSoloLectura(true);
    expect(() => escribir(nodo, 0, "x")).toThrow(NodoSoloLectura);
    const otro = new Y.Doc();
    Y.applyUpdate(otro, Y.encodeStateAsUpdate(nodo.doc));
    otro.clientID = 31;
    const antes = Y.encodeStateVector(otro);
    (otro.getMap("node").get("body") as Y.Text).insert(0, "R");
    nodo.aplicarRemoto(aBase64(Y.encodeStateAsUpdate(otro, antes)));
    expect(nodo.autoridad.texto).toBe("Rabc");
    nodo.ponerSoloLectura(false);
    escribir(nodo, 0, "y");
    expect(nodo.autoridad.texto).toBe("yRabc");
  });

  it("con la época nueva escribe con el identificador nuevo; con cambios sin mandar, los reautoriza", () => {
    const nodo = nuevo();
    const ID_NUEVO = idClienteKb(HA, 7n);
    nodo.cambiarIdCliente(ID_NUEVO);
    escribir(nodo, 0, "x");
    expect(clientesDe(nodo.pendiente()?.update)).toEqual(new Set([ID_NUEVO]));
    // Con eso sin mandar, otra época: no sale nada (la valla lo rechazaría) hasta reautorizarlo.
    // Lo que tiene MAE: el estado de partida (lo escrito no salió).
    const servidor = Y.encodeStateAsUpdate(nuevo().doc);
    const ID_OTRO = idClienteKb(HA, 8n);
    nodo.cambiarIdCliente(ID_OTRO);
    expect(nodo.bloqueado).toBeUndefined();
    expect(nodo.porReautorizar).toBe(true);
    expect(nodo.pendiente()).toBeUndefined();
    // Se sigue escribiendo mientras tanto: va con lo demás.
    escribir(nodo, 4, "y");
    nodo.reautorizar(aBase64(servidor), nodo.epocaPorReautorizar);
    expect(nodo.bloqueado).toBeUndefined();
    expect(nodo.porReautorizar).toBe(false);
    expect(nodo.idCliente).toBe(ID_OTRO);
    expect(nodo.doc.clientID).toBe(ID_OTRO);
    expect(nodo.autoridad.texto).toBe("xabcy");
    // Lo pendiente: solo operaciones nuevas, con el identificador de la época nueva.
    const p = nodo.pendiente()?.update;
    expect(clientesDe(p)).toEqual(new Set([ID_OTRO]));
    // Y sobre lo que tiene MAE da el texto de las pestañas.
    const mae = new Y.Doc();
    Y.applyUpdate(mae, servidor);
    Y.applyUpdate(mae, p ?? new Uint8Array());
    expect(cuerpo(mae)).toBe("xabcy");
  });

  it("reautorizar une lo no enviado con lo que escribieron otros, sin sobrescribir nada", () => {
    const base = nuevo("uno dos tres");
    const nodo = new NodoCompartido(aBase64(Y.encodeStateAsUpdate(base.doc)), ID_A);
    escribir(nodo, 3, " y medio");
    // Borrar también es un cambio que reautorizar.
    nodo.empujar(nodo.autoridad.version, [
      { changes: ChangeSet.of({ from: 12, to: 16 }, nodo.autoridad.longitud, "\n"), clientID: "t" },
    ]);
    expect(nodo.autoridad.texto).toBe("uno y medio tres");
    nodo.cambiarIdCliente(idClienteKb(HA, 9n));
    // Mientras, en MAE, otro escribió al final y al principio.
    const mae = new Y.Doc();
    Y.applyUpdate(mae, Y.encodeStateAsUpdate(base.doc));
    mae.clientID = 77;
    (mae.getMap("node").get("body") as Y.Text).insert(12, "!");
    (mae.getMap("node").get("body") as Y.Text).insert(0, "¡");
    const vistos: string[] = [];
    nodo.alCambiar(() => vistos.push(nodo.autoridad.texto));
    nodo.reautorizar(aBase64(Y.encodeStateAsUpdate(mae)), nodo.epocaPorReautorizar);
    expect(nodo.bloqueado).toBeUndefined();
    expect(nodo.autoridad.texto).toBe("¡uno y medio tres!");
    // Lo de otros llegó a las pestañas; lo reautorizado no se les vuelve a mandar.
    expect(vistos).toEqual(["¡uno y medio tres!"]);
    Y.applyUpdate(mae, nodo.pendiente()?.update ?? new Uint8Array());
    expect(cuerpo(mae)).toBe("¡uno y medio tres!");
  });

  it("reautorizar lo que MAE ya tenía (se perdió la respuesta) no duplica nada", () => {
    const nodo = nuevo();
    escribir(nodo, 3, "d");
    // MAE lo aceptó, pero la respuesta no llegó: sigue pendiente.
    const mae = new Y.Doc();
    Y.applyUpdate(mae, Y.encodeStateAsUpdate(nodo.doc));
    escribir(nodo, 4, "e");
    nodo.cambiarIdCliente(idClienteKb(HA, 10n));
    nodo.reautorizar(aBase64(Y.encodeStateAsUpdate(mae)), nodo.epocaPorReautorizar);
    expect(nodo.autoridad.texto).toBe("abcde");
    Y.applyUpdate(mae, nodo.pendiente()?.update ?? new Uint8Array());
    expect(cuerpo(mae)).toBe("abcde");
  });

  it("lo que llega de MAE después de que traer el estado empiece también cuenta al reautorizar", () => {
    const base = nuevo();
    const nodo = new NodoCompartido(aBase64(Y.encodeStateAsUpdate(base.doc)), ID_A);
    escribir(nodo, 0, "x");
    nodo.cambiarIdCliente(idClienteKb(HA, 11n));
    // El estado que se trae es de antes de un cambio de otro, que llega antes que él.
    const viejo = aBase64(Y.encodeStateAsUpdate(base.doc));
    const otro = new Y.Doc();
    Y.applyUpdate(otro, Y.encodeStateAsUpdate(base.doc));
    otro.clientID = 88;
    const antes = Y.encodeStateVector(otro);
    (otro.getMap("node").get("body") as Y.Text).insert(3, "!");
    nodo.aplicarRemoto(aBase64(Y.encodeStateAsUpdate(otro, antes)));
    nodo.reautorizar(viejo, nodo.epocaPorReautorizar);
    expect(nodo.bloqueado).toBeUndefined();
    expect(nodo.autoridad.texto).toBe("xabc!");
    Y.applyUpdate(otro, nodo.pendiente()?.update ?? new Uint8Array());
    expect(cuerpo(otro)).toBe("xabc!");
  });

  it("lo reautorizado sale en cambios que MAE acepta aunque lo no enviado, junto, pase de su tope", () => {
    const nodo = nuevo("");
    // Escrito en dos cambios que MAE acepta (el €, 3 bytes en UTF-8: lo peor por unidad UTF-16).
    const mitad = "€".repeat(800_000);
    escribir(nodo, 0, mitad);
    escribir(nodo, mitad.length, mitad);
    expect(Y.encodeStateAsUpdate(nodo.doc).length).toBeGreaterThan(MAX_UPDATE_MAE);
    // Juntos no se mandan nunca, aunque se pida más.
    expect(nodo.pendiente(Infinity)?.cuantos).toBe(1);
    nodo.cambiarIdCliente(idClienteKb(HA, 13n));
    nodo.reautorizar(aBase64(Y.encodeStateAsUpdate(nuevo("").doc)), nodo.epocaPorReautorizar);
    expect(nodo.bloqueado).toBeUndefined();
    const mae = new Y.Doc();
    Y.applyUpdate(mae, Y.encodeStateAsUpdate(nuevo("").doc));
    let enviados = 0;
    for (let lote = nodo.pendiente(0); lote; lote = nodo.pendiente(0)) {
      expect(lote.update.length).toBeLessThanOrEqual(MAX_UPDATE_MAE);
      Y.applyUpdate(mae, lote.update);
      nodo.confirmar(lote.cuantos);
      enviados++;
    }
    expect(nodo.bloqueado).toBeUndefined();
    expect(enviados).toBeGreaterThan(1);
    expect(cuerpo(mae)).toBe(mitad + mitad);
  });

  it("un nodo parado no da nada que mandar (guarda su texto)", () => {
    const nodo = nuevo();
    escribir(nodo, 0, "x");
    nodo.detener("rechazado", "prueba");
    expect(nodo.pendiente()).toBeUndefined();
    expect(nodo.autoridad.texto).toBe("xabc");
  });

  it("un estado pedido antes de ver la época nueva no sirve para reautorizar: se aplica y nada más", () => {
    const nodo = nuevo();
    escribir(nodo, 0, "x");
    const pedidoAntes = nodo.epocaPorReautorizar;
    expect(pedidoAntes).toBeUndefined();
    const estado = aBase64(Y.encodeStateAsUpdate(nuevo().doc));
    nodo.cambiarIdCliente(idClienteKb(HA, 14n));
    nodo.reautorizar(estado, pedidoAntes);
    expect(nodo.bloqueado).toBeUndefined();
    expect(nodo.porReautorizar).toBe(true);
    expect(nodo.idCliente).toBe(ID_A);
    expect(nodo.pendiente()).toBeUndefined();
    // Y con uno pedido después, sí.
    nodo.reautorizar(estado, nodo.epocaPorReautorizar);
    expect(nodo.porReautorizar).toBe(false);
    expect(nodo.idCliente).toBe(idClienteKb(HA, 14n));
  });

  it("si lo pendiente se confirma antes de reautorizar, pasa a la época nueva sin más", () => {
    const nodo = nuevo();
    escribir(nodo, 0, "x");
    const lote = nodo.pendiente();
    nodo.cambiarIdCliente(idClienteKb(HA, 12n));
    nodo.confirmar(lote?.cuantos ?? 0);
    expect(nodo.porReautorizar).toBe(false);
    expect(nodo.idCliente).toBe(idClienteKb(HA, 12n));
    escribir(nodo, 0, "y");
    expect(clientesDe(nodo.pendiente()?.update)).toEqual(new Set([idClienteKb(HA, 12n)]));
  });

  it("lo pendiente sale en lotes hasta el tamaño pedido, y uno demasiado grande para el nodo", () => {
    const nodo = nuevo("");
    for (const t of ["a", "b", "c", "d"]) escribir(nodo, nodo.autoridad.longitud, t.repeat(100));
    const lote = nodo.pendiente(250);
    expect(lote?.cuantos).toBeGreaterThanOrEqual(1);
    expect(lote?.cuantos).toBeLessThan(4);
    const todo = nodo.pendiente(1024 * 1024);
    expect(todo?.cuantos).toBe(4);
    // Un cambio más grande que lo que acepta MAE no se manda nunca: el nodo se para con el texto.
    const grande = nuevo("");
    escribir(grande, 0, "x".repeat(MAX_UPDATE_MAE + 10));
    expect(grande.pendiente()).toBeUndefined();
    expect(grande.bloqueado?.motivo).toBe("rechazado");
    expect(grande.autoridad.longitud).toBe(MAX_UPDATE_MAE + 10);
  });
});

describe("ProveedorMae, contra un demonio de mentira", () => {
  const proveedores: ProveedorMae[] = [];
  afterEach(() => {
    for (const p of proveedores.splice(0)) p.cerrar();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function montar(
    d: DemonioFalso,
    huella: string,
    extra: Partial<Omit<OpcionesProveedor, "kb">> = {},
  ) {
    const p = new ProveedorMae({
      kb: d.kb,
      conectar: () => d.conectar(huella),
      espera: () => 5,
      plazoMs: 1000,
      ...extra,
    });
    proveedores.push(p);
    const estados: EstadoProveedor[] = [];
    const detalles: string[] = [];
    const motivos: (Motivo | undefined)[] = [];
    p.alCambiarEstado((e, detalle, motivo) => {
      estados.push(e);
      if (detalle) detalles.push(detalle);
      motivos.push(motivo);
    });
    return { p, estados, detalles, motivos };
  }

  function demonio() {
    const d = new DemonioFalso("kb1", { n1: "uno\r\n", n2: "dos" }, HA);
    d.ponerMiembro(HB, "editor");
    return d;
  }

  const metodos = (d: DemonioFalso, conexion: number) =>
    d.peticiones.filter((x) => x.conexion === conexion).map((x) => x.metodo);

  describe("soltar un nodo y los reintentos de traerlo", () => {
    /** Deja pasar lo que el demonio de mentira entrega (con temporizadores de 0 ms). */
    const entregar = async () => {
      for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(1);
    };
    const tiene = (p: ProveedorMae) => (p as unknown as { nodos: Map<string, unknown> }).nodos;

    it("se suelta a los 30 s, no antes; abrirlo dentro del plazo lo conserva sin traerlo otra vez", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const d = demonio();
      const { p } = montar(d, HB);
      const abriendo = p.abrirNodo("n1");
      await entregar();
      const nodo = await abriendo;
      const destruido = vi.fn();
      nodo.doc.on("destroy", destruido);
      // Volver atrás o recargar la página, dentro del plazo.
      p.soltarNodo("n1");
      await vi.advanceTimersByTimeAsync(29_000);
      expect(await p.abrirNodo("n1")).toBe(nodo);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(tiene(p).has("n1")).toBe(true);
      expect(d.peticiones.filter((x) => x.metodo === "kb/node_fetch")).toHaveLength(1);
      p.soltarNodo("n1");
      await vi.advanceTimersByTimeAsync(29_999);
      expect(tiene(p).has("n1")).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(tiene(p).has("n1")).toBe(false);
      expect(destruido).toHaveBeenCalledOnce();
    });

    it("con un reintento esperando, otro motivo para traerlo no deja dos temporizadores; y no se suelta", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const d = demonio();
      const { p } = montar(d, HB, { espera: () => 600_000, graciaLiberarMs: 100 });
      const abriendo = p.abrirNodo("n1");
      await entregar();
      await abriendo;
      d.fallarFetch.set("n1", 2);
      d.cerrarDocumento(HB, "n1", "slow_consumer");
      await entregar();
      const conUno = vi.getTimerCount();
      d.cerrarDocumento(HB, "n1", "slow_consumer");
      await entregar();
      expect(d.fallarFetch.get("n1")).toBe(0);
      expect(vi.getTimerCount()).toBe(conUno);
      p.soltarNodo("n1");
      await vi.advanceTimersByTimeAsync(1000);
      expect(tiene(p).has("n1")).toBe(true);
      // Traído al fin (otro motivo): el reintento se olvida con su temporizador, y ya se suelta.
      d.cerrarDocumento(HB, "n1", "slow_consumer");
      await entregar();
      await vi.advanceTimersByTimeAsync(1000);
      expect(tiene(p).has("n1")).toBe(false);
      const traidas = () => d.peticiones.filter((x) => x.metodo === "kb/node_fetch").length;
      const antes = traidas();
      await vi.advanceTimersByTimeAsync(700_000);
      expect(traidas()).toBe(antes);
    });
  });

  describe("la firma de las operaciones de contenido (ADR-0017, enmienda del 2026-11-21)", () => {
    const WASM = readFileSync(
      new URL("../../vendor/mae-crypto/mae_crypto_wasm.wasm", import.meta.url),
    );
    /** Una clave de verdad y un firmante que se puede cerrar (como el llavero sin la clave). */
    function firmante() {
      const m = instantiate(WASM);
      const k = m.importSeed(aBase64(new Uint8Array(32).fill(0x5a)));
      const estado = { abierta: true, firmadas: 0 };
      const firmar = (o: OperacionPorFirmar) => {
        if (!estado.abierta) return null;
        estado.firmadas++;
        return m.signOp({
          key: k.key,
          kb_id: o.kb,
          node_id: o.nodo,
          base_sv: o.baseSv,
          epoch: o.epoca.toString(),
          update: o.update,
        });
      };
      const verifica = (q: Record<string, unknown>) =>
        m.verifyOp({
          kb_id: String(q["kb_id"]),
          node_id: String(q["node_id"]),
          base_sv: String(q["base_sv"]),
          epoch: String(q["epoch"]),
          update: String(q["update"]),
          issued_at: Number(q["issued_at"]),
          author_pubkey: String(q["author_pubkey"]),
          sig: String(q["sig"]),
        });
      return { m, k, estado, firmar, verifica };
    }

    it("cada kb/node_update sale firmado: verifica, con la época de la colección y el base_sv de antes del lote", async () => {
      const d = demonio();
      d.ponerMiembro(HB, "editor", "18446744073709551615");
      const f = firmante();
      const { p } = montar(d, HB, { firma: { debe: () => true, firmar: f.firmar } });
      const nodo = await p.abrirNodo("n2");
      await hasta(() => p.estado === "en-linea");
      const antes = aBase64(Y.encodeStateVector(nodo.doc));
      escribir(nodo, 3, " uno");
      escribir(nodo, 7, " dos");
      await hasta(() => d.texto("n2") === "dos uno dos" && !nodo.hayPendiente);
      expect(d.paramsUpdate.length).toBeGreaterThan(0);
      for (const q of d.paramsUpdate) {
        expect(f.verifica(q)).toBe(true);
        expect(q["author"]).toBe(f.k.fingerprint);
        expect(q["epoch"]).toBe("18446744073709551615");
      }
      expect(d.paramsUpdate[0]?.["base_sv"]).toBe(antes);
    });

    it("sin la clave no sale nada y el estado lo dice; al abrirla, sale firmado", async () => {
      const d = demonio();
      const f = firmante();
      f.estado.abierta = false;
      const { p, detalles, motivos } = montar(d, HB, {
        firma: { debe: () => true, firmar: f.firmar },
      });
      const nodo = await p.abrirNodo("n2");
      await hasta(() => p.estado === "en-linea");
      escribir(nodo, 3, " espera");
      await hasta(() => detalles.includes(MENSAJE_SIN_CLAVE), 2000, "el aviso");
      expect(motivos.at(-1)).toBe("sin-clave");
      await new Promise((r) => setTimeout(r, 50));
      expect(d.updates).toEqual([]);
      expect(nodo.hayPendiente).toBe(true);
      f.estado.abierta = true;
      p.mandarPendientes();
      await hasta(() => d.texto("n2") === "dos espera" && !nodo.hayPendiente);
      expect(d.paramsUpdate.every((q) => f.verifica(q))).toBe(true);
      await hasta(() => p.estado === "en-linea");
    });

    it.each([
      ["exige firmar: sale firmado aunque el servidor diga que no", true, true],
      ["no lo dice: sin firmar, lo del servidor", false, false],
    ] as const)(
      "session/hello %s (FirmaDelDemonio, como el SharedWorker)",
      async (_n, requerida, firmado) => {
        const d = demonio();
        const f = firmante();
        const fd = new FirmaDelDemonio();
        let avisos = 0;
        const { p } = montar(d, HB, {
          conectar: () => d.conectar(HB, { firmaRequerida: requerida }),
          firma: {
            // El servidor no firma en esta KB (MAE_WEB_FIRMAR_KBS sin ella).
            debe: () => fd.debe(false),
            firmar: f.firmar,
            alFirmaRequerida: (r) => {
              if (fd.poner(r)) avisos++;
            },
          },
        });
        const nodo = await p.abrirNodo("n2");
        escribir(nodo, 3, " hola");
        await hasta(() => d.texto("n2") === "dos hola" && !nodo.hayPendiente);
        expect(avisos).toBe(requerida ? 1 : 0);
        expect(fd.enKb(false)).toBe(requerida);
        expect(f.estado.firmadas > 0).toBe(firmado);
        for (const q of d.paramsUpdate)
          if (firmado) expect(f.verifica(q)).toBe(true);
          else expect(Object.keys(q).sort()).toEqual(["kb_id", "node_id", "update"]);
      },
    );

    it("sin la firma encendida para la KB, sale sin cabecera, como siempre", async () => {
      const d = demonio();
      const f = firmante();
      const { p } = montar(d, HB, { firma: { debe: () => false, firmar: f.firmar } });
      const nodo = await p.abrirNodo("n2");
      escribir(nodo, 3, " libre");
      await hasta(() => d.texto("n2") === "dos libre");
      expect(f.estado.firmadas).toBe(0);
      for (const q of d.paramsUpdate)
        expect(Object.keys(q).sort()).toEqual(["kb_id", "node_id", "update"]);
    });

    it("si el proveedor termina (deja de ser miembro), lo dice: la clave se olvida", async () => {
      const d = demonio();
      const f = firmante();
      let terminado = 0;
      const { p } = montar(d, HB, {
        firma: {
          debe: () => true,
          firmar: f.firmar,
          alTerminar: () => {
            terminado++;
          },
        },
      });
      await p.abrirNodo("n2");
      await hasta(() => p.estado === "en-linea");
      expect(terminado).toBe(0);
      d.quitarMiembro(HB);
      await hasta(() => terminado > 0, 3000, "terminar");
    });

    it("si no se puede firmar, se para solo ese nodo, sin mandar nada", async () => {
      const d = demonio();
      const { p } = montar(d, HB, {
        firma: {
          debe: () => true,
          firmar: () => {
            throw new Error("nul-in-field");
          },
        },
      });
      const nodo = await p.abrirNodo("n2");
      escribir(nodo, 3, " x");
      await hasta(() => nodo.bloqueado !== undefined);
      expect(nodo.bloqueado?.message).toMatch(/no se pudo firmar/);
      expect(d.updates).toEqual([]);
    });
  });

  it("quien pide los nodos cuando ya se conocen los tiene enseguida, y luego cada cambio", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    await p.abrirNodo("n1");
    const vistas: string[][] = [];
    p.alCambiarNodos((nodos) => vistas.push(nodos.map((n) => n.id)));
    expect(vistas).toEqual([["n1", "n2"]]);
    d.crearNodo("n3", "n3");
    await hasta(() => vistas.length === 2);
    expect(vistas[1]).toEqual(["n1", "n2", "n3"]);
  });

  it("abre un nodo con el identificador de su huella y su época, y lo que escribe llega al demonio", async () => {
    const d = demonio();
    const { p, estados } = montar(d, HB);
    const nodo = await p.abrirNodo("n1");
    expect(nodo.idCliente).toBe(idClienteKb(HB, 0n));
    expect(nodo.autoridad.texto).toBe("uno\r\n");
    escribir(nodo, 3, "𝄞");
    await hasta(() => d.texto("n1") === "uno𝄞\r\n" && p.estado === "en-linea");
    expect(estados).toContain("sincronizando");
    expect(await p.abrirNodo("n1")).toBe(nodo);
  });

  it("lo que escribe otro llega por sync_update, gracias a kb/join", async () => {
    const d = demonio();
    const na = await montar(d, HA).p.abrirNodo("n2");
    const nb = await montar(d, HB).p.abrirNodo("n2");
    escribir(na, 0, "a:");
    escribir(nb, 3, ":b");
    await hasta(() => na.autoridad.texto === nb.autoridad.texto && na.autoridad.texto.length === 7);
    expect(d.texto("n2")).toBe(na.autoridad.texto);
  });

  it("un cambio de otro que llega mientras se trae el nodo no se pierde", async () => {
    const d = demonio();
    const na = await montar(d, HA).p.abrirNodo("n1");
    let soltar: () => void = () => undefined;
    d.retenerFetch = new Promise((r) => (soltar = r));
    const abriendo = montar(d, HB).p.abrirNodo("n1");
    // Hasta que el kb/node_fetch de b (con el estado de antes) espera de verdad.
    await hasta(() => d.peticiones.some((x) => x.huella === HB && x.metodo === "kb/node_fetch"));
    escribir(na, 0, "nuevo ");
    await hasta(() => d.texto("n1") === "nuevo uno\r\n");
    d.retenerFetch = undefined;
    soltar();
    expect((await abriendo).autoridad.texto).toBe("nuevo uno\r\n");
  });

  it("sin conexión sigue escribiendo; al volver trae lo de otros y manda lo suyo", async () => {
    const d = demonio();
    const na = await montar(d, HA).p.abrirNodo("n2");
    const { p: b, estados } = montar(d, HB);
    const nb = await b.abrirNodo("n2");
    d.cortar(HB);
    await hasta(() => estados.includes("sin-conexion"));
    escribir(nb, 3, " (sin red)");
    escribir(na, 0, "otro: ");
    await hasta(() => d.texto("n2") === "otro: dos");
    await hasta(() => d.texto("n2").includes("(sin red)") && nb.autoridad.texto === d.texto("n2"));
    await hasta(() => na.autoridad.texto === d.texto("n2"));
    expect(d.texto("n2")).toBe("otro: dos (sin red)");
    await hasta(() => b.estado === "en-linea");
  });

  it("si la respuesta se pierde, al volver lo manda otra vez sin duplicar nada", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const nodo = await p.abrirNodo("n1");
    d.perderRespuestaUpdate = true;
    escribir(nodo, 0, "una vez ");
    await hasta(() => d.updates.length >= 2 && p.estado === "en-linea");
    expect(d.texto("n1")).toBe("una vez uno\r\n");
  });

  it("un cambio en vuelo a la vez por nodo: lo que se escribe mientras espera va después, y nada se pierde", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const nodo = await p.abrirNodo("n1");
    let soltar: () => void = () => undefined;
    d.retenerRespuestaUpdate = new Promise((r) => (soltar = r));
    escribir(nodo, 0, "a");
    await hasta(() => d.updates.length === 1);
    escribir(nodo, 1, "b");
    escribir(nodo, 2, "c");
    await new Promise((r) => setTimeout(r, 20));
    // Mientras el primero espera respuesta, no sale otro.
    expect(d.peticiones.filter((x) => x.metodo === "kb/node_update")).toHaveLength(1);
    // Se corta antes de contestar: lo que no se confirmó se manda al volver.
    d.cortar(HB);
    d.retenerRespuestaUpdate = undefined;
    soltar();
    await hasta(() => d.texto("n1") === "abcuno\r\n" && p.estado === "en-linea");
  });

  it("al volver no manda nada hasta terminar el saludo y traer lo de otros", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const nodo = await p.abrirNodo("n1");
    let soltar: () => void = () => undefined;
    d.retenerJoin = new Promise((r) => (soltar = r));
    d.cortar(HB);
    await hasta(() => d.conexiones === 2);
    escribir(nodo, 0, "pronto ");
    await new Promise((r) => setTimeout(r, 30));
    expect(metodos(d, 2)).toEqual(["kb/join"]);
    expect(p.estado).toBe("sin-conexion");
    d.retenerJoin = undefined;
    soltar();
    await hasta(() => d.texto("n1") === "pronto uno\r\n");
    // El saludo entero, en orden, antes de escribir nada; después, lo suyo y los títulos de los nodos
    // (kb/query.list), en cualquier orden.
    const m = metodos(d, 2);
    expect(m.slice(0, 3)).toEqual([
      "kb/join",
      // La presencia, con sync_update en la misma lista.
      "notifications/subscribe",
      "kb/node_fetch",
    ]);
    expect(m.slice(3).sort()).toEqual(["kb/node_update", "kb/query.list"]);
  });

  /** MAE vuelve a `copia` (Y.encodeStateAsUpdate) de un nodo, sin que nadie esté conectado. */
  const volverA = (d: DemonioFalso, nodo: string, copia: Uint8Array) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, copia);
    d.nodos.set(nodo, doc);
  };
  const copiaDe = (d: DemonioFalso, nodo: string) =>
    Y.encodeStateAsUpdate(d.nodos.get(nodo) ?? new Y.Doc());

  it("si MAE volvió a una copia anterior, el nodo se para con su texto y no manda nada; los demás siguen, y abrirlo otra vez sigue desde la copia", async () => {
    const d = demonio();
    const { p, estados } = montar(d, HB);
    const n1 = await p.abrirNodo("n1");
    const n2 = await p.abrirNodo("n2");
    const copia = copiaDe(d, "n1");
    escribir(n1, 0, "confirmado ");
    await hasta(() => d.texto("n1") === "confirmado uno\r\n" && !n1.hayPendiente);
    d.cortar(HB);
    volverA(d, "n1", copia);
    await hasta(() => estados.includes("sin-conexion"));
    escribir(n1, 0, "sin mandar ");
    escribir(n2, 0, "sigue ");
    await hasta(() => n1.bloqueado !== undefined && d.texto("n2") === "sigue dos");
    expect(n1.bloqueado?.motivo).toBe("restaurado");
    expect(n1.autoridad.texto).toBe("sin mandar confirmado uno\r\n");
    expect(() => escribir(n1, 0, "más ")).toThrow(NodoBloqueado);
    expect(d.updates.filter((u) => u.nodo === "n1")).toHaveLength(1);
    expect(d.texto("n1")).toBe("uno\r\n");
    await hasta(() => p.estado === "en-linea");

    const otraVez = await p.abrirNodo("n1");
    expect(otraVez).not.toBe(n1);
    expect(otraVez.autoridad.texto).toBe("uno\r\n");
    escribir(otraVez, 0, "después ");
    await hasta(() => d.texto("n1") === "después uno\r\n" && !otraVez.hayPendiente);
  });

  /** MAE vuelve a una copia de la lista de páginas (y de los roles), sin que nadie esté conectado. */
  const listaDe = (d: DemonioFalso) => Y.encodeStateAsUpdate(d.coleccion);
  const volverALista = (d: DemonioFalso, copia: Uint8Array) => {
    d.volverAColeccion(copia);
  };

  it("si la copia es de antes de que otro creara la página que hay abierta, se para (ya no está en la KB), y la lista vale", async () => {
    const d = demonio();
    const { p, estados } = montar(d, HB);
    const n1 = await p.abrirNodo("n1");
    const copia = listaDe(d);
    d.crearNodo("n9", "Nueva", "nueve");
    const n9 = await p.abrirNodo("n9");
    await hasta(() => p.estado === "en-linea");
    d.cortar(HB);
    volverALista(d, copia);
    d.nodos.delete("n9");
    await hasta(() => estados.includes("sin-conexion"));
    escribir(n1, 0, "sigue ");
    await hasta(() => d.texto("n1") === "sigue uno\r\n" && p.estado === "en-linea");
    expect(n9.bloqueado?.motivo).toBe("retirado");
    expect(n9.autoridad.texto).toBe("nueve");
    expect(n1.bloqueado).toBeUndefined();
    await expect(p.abrirNodo("n9")).rejects.toThrow(/no está en la KB/);
  });

  it("si la copia es de antes de cambiar el rol, escribe con la época de la copia, que es la que espera MAE", async () => {
    const d = demonio();
    const { p, estados } = montar(d, HB);
    const n1 = await p.abrirNodo("n1");
    const antes = n1.idCliente;
    const copia = listaDe(d);
    d.ponerMiembro(HB, "viewer");
    d.ponerMiembro(HB, "editor");
    await hasta(() => n1.idCliente !== antes);
    d.cortar(HB);
    volverALista(d, copia);
    await hasta(() => estados.includes("sin-conexion"));
    await hasta(() => p.estado === "en-linea");
    expect(n1.idCliente).toBe(antes);
    escribir(n1, 0, "con la de antes ");
    await hasta(() => d.texto("n1") === "con la de antes uno\r\n" && !n1.hayPendiente);
    expect(n1.bloqueado).toBeUndefined();
  });

  it("una página que otro crea mientras se une la KB, con la lista pedida antes, no se pierde", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    await p.abrirNodo("n1");
    const copia = listaDe(d);
    d.crearNodo("n8", "Otra", "ocho");
    await p.abrirNodo("n8");
    d.cortar(HB);
    volverALista(d, copia);
    let creada = false;
    d.antesDeContestarJoin = () => {
      d.crearNodo("n9", "Nueva", "nueve");
      creada = true;
    };
    await hasta(() => creada && p.estado === "en-linea");
    // Un fallo pasajero al traerla: solo se reintenta si está en la lista.
    d.fallarFetch.set("n9", 1);
    expect((await p.abrirNodo("n9")).autoridad.texto).toBe("nueve");
    await expect(p.abrirNodo("n8")).rejects.toThrow(/no está en la KB/);
  });

  it("lo que llega de otro mientras se trae el estado, pedido antes, no parece una copia anterior", async () => {
    const d = demonio();
    const na = await montar(d, HA).p.abrirNodo("n2");
    const { p: b } = montar(d, HB);
    const nb = await b.abrirNodo("n2");
    let soltar: () => void = () => undefined;
    d.retenerFetch = new Promise((r) => (soltar = r));
    d.cortar(HB);
    await hasta(() => metodos(d, 3).includes("kb/node_fetch"));
    // La respuesta, con el estado de antes, aún no ha salido: esto llega primero, por sync_update.
    escribir(na, 0, "otro: ");
    await hasta(() => nb.autoridad.texto === "otro: dos");
    d.retenerFetch = undefined;
    soltar();
    await hasta(() => b.estado === "en-linea");
    expect(nb.bloqueado).toBeUndefined();
    escribir(nb, 0, "y yo ");
    await hasta(() => d.texto("n2") === "y yo otro: dos");
  });

  it("un nodo quitado de la KB se para solo él, con su texto; los demás siguen", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const n1 = await p.abrirNodo("n1");
    const n2 = await p.abrirNodo("n2");
    d.cortar(HB);
    escribir(n1, 0, "sin enviar ");
    escribir(n2, 0, "también ");
    d.quitarNodo("n1");
    await hasta(() => d.texto("n2") === "también dos" && p.estado === "en-linea");
    expect(n1.bloqueado?.motivo).toBe("retirado");
    // Su texto, con lo no enviado, sigue en las pestañas.
    expect(n1.autoridad.texto).toBe("sin enviar uno\r\n");
    expect(d.texto("n1")).toBe("uno\r\n");
    // Y estando conectados, igual: lo quita otro y se entera al momento.
    d.quitarNodo("n2");
    await hasta(() => n2.bloqueado?.motivo === "retirado");
    expect(p.estado).toBe("en-linea");
    await expect(p.abrirNodo("n9")).rejects.toThrow(/no está en la KB/);
  });

  it("un nodo que existe pero MAE no pudo traer se reintenta solo él; los demás no esperan", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const n1 = await p.abrirNodo("n1");
    const n2 = await p.abrirNodo("n2");
    d.cortar(HB);
    escribir(n1, 0, "uno: ");
    escribir(n2, 0, "dos: ");
    d.fallarFetch.set("n1", 2);
    await hasta(() => d.texto("n2") === "dos: dos");
    await hasta(() => d.texto("n1") === "uno: uno\r\n" && p.estado === "en-linea");
    expect(n1.bloqueado).toBeUndefined();
    // Al abrir, igual: existe, falla una vez, se reintenta.
    const d2 = demonio();
    d2.fallarFetch.set("n2", 1);
    const nodo = await montar(d2, HB).p.abrirNodo("n2");
    expect(nodo.autoridad.texto).toBe("dos");
  });

  it("si pasa a lector, los nodos quedan de solo lectura y no manda nada; al volver a editor, sigue", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const nodo = await p.abrirNodo("n1");
    d.ponerMiembro(HB, "viewer");
    await hasta(() => nodo.soloLectura);
    expect(() => escribir(nodo, 0, "x")).toThrow(NodoSoloLectura);
    // Sigue recibiendo lo de otros.
    const na = await montar(d, HA).p.abrirNodo("n1");
    escribir(na, 0, "A ");
    await hasta(() => nodo.autoridad.texto === "A uno\r\n");
    d.ponerMiembro(HB, "editor");
    await hasta(() => !nodo.soloLectura);
    escribir(nodo, 0, "B ");
    await hasta(() => d.texto("n1") === "B A uno\r\n" && p.estado === "en-linea");
    expect(nodo.idCliente).toBe(idClienteKb(HB, BigInt(d.miembro(HB)?.epoch ?? "0")));
  });

  it("otra época sin conexión: lo no enviado se reautoriza con el identificador nuevo y llega", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const n1 = await p.abrirNodo("n1");
    const n2 = await p.abrirNodo("n2");
    const na = await montar(d, HA).p.abrirNodo("n2");
    d.cortar(HB);
    escribir(n2, 3, " pendiente");
    d.ponerMiembro(HB, "editor", "424242");
    // Otro escribe en el mismo nodo mientras tanto.
    escribir(na, 0, "otro: ");
    await hasta(() => d.texto("n2") === "otro: dos pendiente" && p.estado === "en-linea");
    expect(n2.bloqueado).toBeUndefined();
    expect(n2.idCliente).toBe(idClienteKb(HB, 424242n));
    await hasta(() => n2.autoridad.texto === "otro: dos pendiente");
    await hasta(() => na.autoridad.texto === "otro: dos pendiente");
    // El nodo sin nada pendiente sigue, también con el nuevo.
    escribir(n1, 0, "nueva época ");
    await hasta(() => d.texto("n1") === "nueva época uno\r\n");
    expect(n1.idCliente).toBe(idClienteKb(HB, 424242n));
    // Y se escribe con normalidad después.
    escribir(n2, 0, "¡");
    await hasta(() => d.texto("n2") === "¡otro: dos pendiente" && p.estado === "en-linea");
  });

  it("otra época con la respuesta de lo mandado perdida: al reautorizar no se duplica nada", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const nodo = await p.abrirNodo("n2");
    // La reconexión espera en kb/join hasta que cambie la época.
    let soltar: () => void = () => undefined;
    d.retenerJoin = new Promise((r) => (soltar = r));
    d.perderRespuestaUpdate = true;
    escribir(nodo, 3, " una vez");
    await hasta(() => d.updates.length === 1 && p.estado !== "en-linea");
    d.ponerMiembro(HB, "editor", "5150");
    d.retenerJoin = undefined;
    soltar();
    await hasta(() => p.estado === "en-linea" && !nodo.hayPendiente);
    expect(nodo.bloqueado).toBeUndefined();
    expect(d.texto("n2")).toBe("dos una vez");
    expect(nodo.autoridad.texto).toBe("dos una vez");
  });

  it("mientras se trae el estado para reautorizar no sale nada ni se trae dos veces; lo escrito entonces va con ello", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const nodo = await p.abrirNodo("n2");
    // Lector con algo sin mandar (de cuando era editor).
    d.cortar(HB);
    escribir(nodo, 3, " antes");
    d.ponerMiembro(HB, "viewer");
    await hasta(() => p.estado === "sincronizando" && nodo.soloLectura);
    const traidas = () => d.peticiones.filter((x) => x.metodo === "kb/node_fetch").length;
    let soltar: () => void = () => undefined;
    d.retenerFetch = new Promise((r) => (soltar = r));
    const antes = traidas();
    // Vuelve a editor con la conexión en marcha: se trae el estado para reautorizar.
    d.ponerMiembro(HB, "editor");
    await hasta(() => !nodo.soloLectura && traidas() === antes + 1);
    escribir(nodo, nodo.autoridad.longitud, " durante");
    await new Promise((r) => setTimeout(r, 30));
    expect(traidas()).toBe(antes + 1);
    expect(d.peticiones.filter((x) => x.metodo === "kb/node_update")).toEqual([]);
    d.retenerFetch = undefined;
    soltar();
    await hasta(() => d.texto("n2") === "dos antes durante" && !nodo.hayPendiente);
    expect(nodo.bloqueado).toBeUndefined();
  });

  it("si no se puede traer el estado para reautorizar, se reintenta con espera, sin tormenta", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const nodo = await p.abrirNodo("n2");
    d.cortar(HB);
    escribir(nodo, 3, " tarde");
    d.ponerMiembro(HB, "viewer");
    await hasta(() => p.estado === "sincronizando" && nodo.soloLectura);
    const traidas = () => d.peticiones.filter((x) => x.metodo === "kb/node_fetch").length;
    const antes = traidas();
    d.fallarFetch.set("n2", 3);
    d.ponerMiembro(HB, "editor");
    await hasta(() => d.texto("n2") === "dos tarde" && !nodo.hayPendiente);
    // Tres fallos y el bueno: cada reintento, una petición.
    expect(traidas() - antes).toBe(4);
    expect(nodo.bloqueado).toBeUndefined();
  });

  it("un estado pedido antes de ver la época nueva no se usa para reautorizar: se trae otra vez, y no se pierde lo de otros", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const nodo = await p.abrirNodo("n2");
    const na = await montar(d, HA).p.abrirNodo("n2");
    const traidas = () => d.peticiones.filter((x) => x.metodo === "kb/node_fetch").length;
    const antes = traidas();
    // Al volver, el estado del nodo se toma y la respuesta se retiene.
    let soltar: () => void = () => undefined;
    d.retenerFetch = new Promise((r) => (soltar = r));
    d.cortar(HB);
    escribir(nodo, 3, " pend");
    await hasta(() => traidas() === antes + 1);
    // Después de tomarlo: otro escribe (llega a b), y luego cambia la época de b.
    escribir(na, 0, "X");
    await hasta(() => nodo.autoridad.texto === "Xdos pend");
    d.ponerMiembro(HB, "editor", "6060");
    await hasta(() => nodo.porReautorizar);
    d.retenerFetch = undefined;
    soltar();
    await hasta(() => d.texto("n2") === "Xdos pend" && p.estado === "en-linea");
    expect(nodo.bloqueado).toBeUndefined();
    expect(nodo.idCliente).toBe(idClienteKb(HB, 6060n));
  });

  it("una respuesta sin estado al traer para reautorizar se reintenta con espera, sin tormenta", async () => {
    const d = demonio();
    let sinEstado = false;
    const conectar = async (): Promise<Conexion> => {
      const c = await d.conectar(HB);
      const traer = new Set<unknown>();
      return {
        ...(c.principal === undefined ? {} : { principal: c.principal }),
        enviar(m) {
          if (m["method"] === "kb/node_fetch") traer.add(m["id"]);
          c.enviar(m);
        },
        alRecibir(o) {
          c.alRecibir((m) => {
            o(sinEstado && traer.has(m["id"]) ? { ...m, result: null } : m);
          });
        },
        alCerrar(o) {
          c.alCerrar(o);
        },
        cerrar() {
          c.cerrar();
        },
      };
    };
    const { p } = montar(d, HB, { conectar, espera: () => 50 });
    const nodo = await p.abrirNodo("n2");
    const traidas = () => d.peticiones.filter((x) => x.metodo === "kb/node_fetch").length;
    const antes = traidas();
    sinEstado = true;
    d.cortar(HB);
    escribir(nodo, 3, " luego");
    d.ponerMiembro(HB, "editor", "7070");
    // Con espera, cuatro intentos llevan al menos tres esperas de 50 ms; en tormenta, casi nada.
    const desde = Date.now();
    await hasta(() => traidas() - antes >= 4, 2000, "cuatro intentos de traerlo");
    expect(Date.now() - desde).toBeGreaterThanOrEqual(3 * 50 - 5);
    expect(p.estado).not.toBe("bloqueado");
    sinEstado = false;
    await hasta(() => d.texto("n2") === "dos luego" && p.estado === "en-linea");
    expect(nodo.bloqueado).toBeUndefined();
  });

  it("al reautorizar tras un reintento, lo de otros que trae el estado no hace traerlo otra vez", async () => {
    const d = demonio();
    const { p } = montar(d, HB, { espera: () => 100 });
    const nodo = await p.abrirNodo("n2");
    const na = await montar(d, HA).p.abrirNodo("n2");
    d.cortar(HB);
    escribir(nodo, 3, " mío");
    d.ponerMiembro(HB, "viewer");
    await hasta(() => p.estado === "sincronizando" && nodo.soloLectura);
    const traidas = () => d.peticiones.filter((x) => x.metodo === "kb/node_fetch").length;
    const antes = traidas();
    d.fallarFetch.set("n2", 1);
    d.ponerMiembro(HB, "editor");
    await hasta(() => traidas() === antes + 1);
    // Mientras espera el reintento, otro escribe y b no lo recibe: llega con el estado.
    d.ensordecer(HB);
    escribir(na, 0, "otro ");
    await hasta(() => d.texto("n2") === "otro dos");
    await hasta(() => d.texto("n2") === "otro dos mío" && !nodo.hayPendiente);
    expect(traidas() - antes).toBe(2);
    expect(nodo.bloqueado).toBeUndefined();
  });

  it("con algo sin mandar, pasar a lector lo guarda sin mandarlo; al volver a editor, llega", async () => {
    const d = demonio();
    const { p, detalles } = montar(d, HB);
    const nodo = await p.abrirNodo("n2");
    d.cortar(HB);
    escribir(nodo, 3, " guardado");
    d.ponerMiembro(HB, "viewer");
    await hasta(() => p.estado === "sincronizando" && nodo.soloLectura);
    await new Promise((r) => setTimeout(r, 30));
    expect(nodo.bloqueado).toBeUndefined();
    expect(nodo.hayPendiente).toBe(true);
    // No está al día, y lo dice.
    expect(p.estado).toBe("sincronizando");
    expect(detalles.at(-1)).toMatch(/solo lectura: hay cambios sin mandar/);
    expect(d.updates).toEqual([]);
    expect(d.peticiones.filter((x) => x.metodo === "kb/node_update")).toEqual([]);
    d.ponerMiembro(HB, "editor");
    await hasta(() => d.texto("n2") === "dos guardado" && !nodo.hayPendiente);
    expect(nodo.idCliente).toBe(idClienteKb(HB, BigInt(d.miembro(HB)?.epoch ?? "0")));
  });

  it("dejar de ser miembro termina la sesión: no manda nada más ni reconecta", async () => {
    const d = demonio();
    const { p, detalles } = montar(d, HB);
    const nodo = await p.abrirNodo("n1");
    d.quitarMiembro(HB);
    await hasta(() => p.estado === "bloqueado");
    expect(detalles.join(" ")).toMatch(/ya no es miembro/);
    expect(() => escribir(nodo, 0, "x")).toThrow(NodoBloqueado);
    await new Promise((r) => setTimeout(r, 30));
    expect(d.conexiones).toBe(1);
    expect(d.peticiones.filter((x) => x.metodo === "kb/node_update")).toEqual([]);
  });

  it("una identidad que no es miembro: una sola conexión, y abrir un nodo rechaza", async () => {
    const d = demonio();
    const { p } = montar(d, "SHA256:nadie");
    await expect(p.abrirNodo("n1")).rejects.toThrow(/no es miembro/);
    await new Promise((r) => setTimeout(r, 50));
    expect(d.conexiones).toBe(1);
  });

  it("un rechazo que la colección no explica para solo ese nodo, sin reenviar con cada tecla", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const n1 = await p.abrirNodo("n1");
    const n2 = await p.abrirNodo("n2");
    d.rechazarUpdates = "algo que la colección no explica";
    escribir(n1, 0, "x");
    await hasta(() => n1.bloqueado !== undefined);
    expect(n1.bloqueado?.motivo).toBe("rechazado");
    expect(() => escribir(n1, 0, "y")).toThrow(NodoBloqueado);
    expect(d.peticiones.filter((x) => x.metodo === "kb/node_update")).toHaveLength(1);
    // El otro nodo sigue.
    d.rechazarUpdates = undefined;
    escribir(n2, 0, "sigue ");
    await hasta(() => d.texto("n2") === "sigue dos" && p.estado === "en-linea");
  });

  it("un rechazo por la valla con la época ya cambiada: lo explica la colección, no es un fallo del nodo", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const nodo = await p.abrirNodo("n1");
    // La época cambia sin que el aviso llegue antes que el cambio (se corta el reparto a b).
    d.ensordecer(HB);
    d.ponerMiembro(HB, "editor", "777");
    escribir(nodo, 0, "x");
    // La colección lo explica (otra época): se reautoriza y llega, sin parar el nodo.
    await hasta(() => d.texto("n1") === "xuno\r\n" && p.estado === "en-linea");
    expect(nodo.bloqueado).toBeUndefined();
    expect(nodo.idCliente).toBe(idClienteKb(HB, 777n));
  });

  it("un cambio remoto que no se puede llevar a las pestañas bloquea el nodo, sin lanzar", () => {
    const estado = estadoBase64(docNodo({ id: "n", titulo: "n", cuerpo: "abc", creado: "0" }, 1));
    const nodo = new NodoCompartido(estado, ID_A);
    const otro = new Y.Doc();
    Y.applyUpdate(otro, Y.encodeStateAsUpdate(nodo.doc));
    otro.clientID = 55;
    const antes = Y.encodeStateVector(otro);
    // Un objeto incrustado en el cuerpo: Y.Text lo admite; el cuerpo de un nodo, no.
    (otro.getMap("node").get("body") as Y.Text).insertEmbed(1, { imagen: "x" });
    expect(() => {
      nodo.aplicarRemoto(aBase64(Y.encodeStateAsUpdate(otro, antes)));
    }).not.toThrow();
    expect(nodo.bloqueado?.motivo).toBe("remoto-invalido");
  });

  it("un cambio de MAE que no se puede aplicar (no es base64) bloquea el nodo, sin lanzar", () => {
    const estado = estadoBase64(docNodo({ id: "n", titulo: "n", cuerpo: "abc", creado: "0" }, 1));
    const nodo = new NodoCompartido(estado, ID_A);
    expect(() => {
      nodo.aplicarRemoto("esto no es base64 ¡!");
    }).not.toThrow();
    expect(nodo.bloqueado?.message).toMatch(/no se pudo aplicar/);
  });

  it("otro que escribe con la misma identidad termina la sesión entera", async () => {
    const d = demonio();
    const { p, detalles } = montar(d, HB);
    const nodo = await p.abrirNodo("n2");
    const gemelo = new Y.Doc();
    Y.applyUpdate(gemelo, Y.encodeStateAsUpdate(nodo.doc));
    gemelo.clientID = idClienteKb(HB, 0n);
    const antes = Y.encodeStateVector(gemelo);
    (gemelo.getMap("node").get("body") as Y.Text).insert(0, "!");
    nodo.aplicarRemoto(aBase64(Y.encodeStateAsUpdate(gemelo, antes)));
    await hasta(() => p.estado === "bloqueado");
    expect(detalles.join(" ")).toMatch(/misma identidad/);
  });

  it("los cambios pendientes salen en lotes de hasta maxBytesUpdate", async () => {
    const d = demonio();
    const { p } = montar(d, HB, { maxBytesUpdate: 300 });
    const nodo = await p.abrirNodo("n2");
    d.cortar(HB);
    for (const t of ["a", "b", "c", "d", "e"])
      escribir(nodo, nodo.autoridad.longitud, t.repeat(120));
    await hasta(() => d.texto("n2").length === 3 + 600 && p.estado === "en-linea");
    expect(d.updates.length).toBeGreaterThan(1);
    for (const u of d.updates) expect(u.bytes).toBeLessThanOrEqual(300 + 64);
  });

  it("un oyente del estado que falla no corta la reconexión ni el bloqueo", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const informado = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      p.alCambiarEstado((e) => {
        if (e === "sin-conexion" || e === "bloqueado") throw new Error("oyente roto");
      });
      const nodo = await p.abrirNodo("n1");
      d.cortar(HB);
      escribir(nodo, 0, "tras el corte ");
      await hasta(() => d.texto("n1") === "tras el corte uno\r\n");
      d.quitarMiembro(HB);
      await hasta(() => p.estado === "bloqueado");
      expect(nodo.bloqueado?.motivo).toBe("detenido");
      expect(informado).toHaveBeenCalled();
    } finally {
      informado.mockRestore();
    }
  });

  it("quien se suscribe tarde recibe el estado con su motivo; cerrar() lo deja en cerrado", async () => {
    const d = demonio();
    const { p } = montar(d, "SHA256:nadie");
    await expect(p.abrirNodo("n1")).rejects.toThrow();
    const vistos: [string, string | undefined][] = [];
    p.alCambiarEstado((e, detalle) => vistos.push([e, detalle]));
    expect(vistos[0]?.[0]).toBe("bloqueado");
    expect(vistos[0]?.[1]).toMatch(/no es miembro/);
    const q = montar(demonio(), HB).p;
    await q.abrirNodo("n1");
    q.cerrar();
    expect(q.estado).toBe("cerrado");
  });

  it("cerrar() rechaza a quien espera, no vuelve a conectar, y uno que cierra mientras conecta no saluda", async () => {
    const d = demonio();
    let soltar: () => void = () => undefined;
    d.retenerJoin = new Promise((r) => (soltar = r));
    const { p } = montar(d, HB);
    const abriendo = p.abrirNodo("n1");
    await hasta(() => d.conexiones === 1);
    p.cerrar();
    await expect(abriendo).rejects.toThrow(/cerró/);
    soltar();
    await new Promise((r) => setTimeout(r, 30));
    expect(d.conexiones).toBe(1);

    let abrir: (c: Awaited<ReturnType<DemonioFalso["conectar"]>>) => void = () => undefined;
    const q = new ProveedorMae({
      kb: d.kb,
      conectar: () => new Promise((r) => (abrir = r)),
      espera: () => 5,
    });
    q.cerrar();
    abrir(await d.conectar(HB));
    await new Promise((r) => setTimeout(r, 20));
    expect(metodos(d, 2)).toEqual([]);
  });

  it("una conexión que no se abre a tiempo se reintenta, y si se abre tarde se cierra", async () => {
    const d = demonio();
    let intentos = 0;
    let tardia: (() => void) | undefined;
    const cerradas: string[] = [];
    const p = new ProveedorMae({
      kb: d.kb,
      conectar: () => {
        intentos++;
        if (intentos > 1) return d.conectar(HB);
        return new Promise((r) => {
          tardia = () => {
            r({
              enviar: () => undefined,
              alRecibir: () => undefined,
              alCerrar: () => undefined,
              cerrar: () => cerradas.push("tardía"),
            });
          };
        });
      },
      espera: () => 5,
      plazoMs: 300,
    });
    proveedores.push(p);
    const nodo = await p.abrirNodo("n1");
    expect(nodo.autoridad.texto).toBe("uno\r\n");
    tardia?.();
    await new Promise((r) => setTimeout(r, 10));
    expect(cerradas).toEqual(["tardía"]);
  });

  it("una petición sin respuesta cierra la conexión y se vuelve a intentar", async () => {
    const d = demonio();
    let soltar: () => void = () => undefined;
    d.retenerJoin = new Promise((r) => (soltar = r));
    const p = new ProveedorMae({
      kb: d.kb,
      conectar: () => d.conectar(HB),
      espera: () => 5,
      plazoMs: 100,
    });
    proveedores.push(p);
    const abriendo = p.abrirNodo("n1");
    await hasta(() => d.conexiones >= 2);
    d.retenerJoin = undefined;
    soltar();
    expect((await abriendo).autoridad.texto).toBe("uno\r\n");
  });

  it("abrir un nodo mientras la conexión cae lo intenta en la siguiente", async () => {
    const d = demonio();
    let soltar: () => void = () => undefined;
    const { p } = montar(d, HB);
    await p.abrirNodo("n2");
    d.retenerFetch = new Promise((r) => (soltar = r));
    const abriendo = p.abrirNodo("n1");
    await hasta(() => d.peticiones.filter((x) => x.metodo === "kb/node_fetch").length === 2);
    d.cortar(HB);
    d.retenerFetch = undefined;
    soltar();
    expect((await abriendo).autoridad.texto).toBe("uno\r\n");
    expect(d.conexiones).toBe(2);
  });

  it("si al volver la sesión es de otra identidad, termina", async () => {
    const d = demonio();
    let n = 0;
    const p = new ProveedorMae({
      kb: d.kb,
      conectar: () => d.conectar(++n === 1 ? HB : HA),
      espera: () => 5,
    });
    proveedores.push(p);
    const nodo = await p.abrirNodo("n1");
    d.cortar(HB);
    await hasta(() => p.estado === "bloqueado");
    expect(nodo.bloqueado?.motivo).toBe("detenido");
    // Ni un mensaje como la otra identidad: lo dice session/hello, antes de pedir nada.
    expect(d.peticiones.filter((x) => x.huella === HA).map((x) => x.metodo)).toEqual([]);
  });

  it("un reintento que vence durante el saludo no se pierde: el nodo se trae y manda al estar lista", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const n1 = await p.abrirNodo("n1");
    await p.abrirNodo("n2");
    d.cortar(HB);
    escribir(n1, 0, "no se pierde ");
    d.fallarFetch.set("n1", 1);
    // El kb/node_fetch de n2 tarda más que la espera del reintento de n1 (5 ms).
    let soltar: () => void = () => undefined;
    d.retenerFetch = new Promise((r) => (soltar = r));
    await hasta(
      () =>
        d.peticiones.filter((x) => x.conexion === 2 && x.metodo === "kb/node_fetch").length === 2,
    );
    await new Promise((r) => setTimeout(r, 40));
    d.retenerFetch = undefined;
    soltar();
    await hasta(() => d.texto("n1") === "no se pierde uno\r\n" && p.estado === "en-linea");
  });

  it("un nodo quitado mientras se abre no se abre (MAE seguiría aceptando lo que se escriba en él)", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    await p.abrirNodo("n2");
    let soltar: () => void = () => undefined;
    d.retenerFetch = new Promise((r) => (soltar = r));
    const abriendo = p.abrirNodo("n1");
    await hasta(() => d.peticiones.filter((x) => x.metodo === "kb/node_fetch").length === 2);
    d.quitarNodo("n1");
    await new Promise((r) => setTimeout(r, 20));
    d.retenerFetch = undefined;
    soltar();
    await expect(abriendo).rejects.toThrow(/se quitó de la KB mientras se abría/);
  });

  it("un nodo quitado y vuelto a poner se puede abrir otra vez", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const viejo = await p.abrirNodo("n1");
    d.quitarNodo("n1");
    await hasta(() => viejo.bloqueado?.motivo === "retirado");
    await expect(p.abrirNodo("n1")).rejects.toThrow(/no está en la KB/);
    d.añadirNodo("n1");
    await new Promise((r) => setTimeout(r, 20));
    const nuevo = await p.abrirNodo("n1");
    expect(nuevo).not.toBe(viejo);
    expect(nuevo.bloqueado).toBeUndefined();
    escribir(nuevo, 0, "otra vez ");
    await hasta(() => d.texto("n1") === "otra vez uno\r\n");
  });

  it("un error de MAE en kb/join (quizá pasajero) reconecta, no termina la sesión", async () => {
    const d = demonio();
    d.fallarJoin = 2;
    const { p } = montar(d, HB);
    const nodo = await p.abrirNodo("n1");
    expect(nodo.bloqueado).toBeUndefined();
    expect(d.conexiones).toBe(3);
    expect(p.estado).toBe("en-linea");
  });

  const enviados = (d: DemonioFalso) =>
    d.peticiones.filter((x) => x.metodo === "kb/node_update").length;

  /** Un nodo abierto, con el demonio rechazando sus cambios con `kind`, y el reloj falso. */
  async function conFallo(kind: string) {
    const d = demonio();
    const { p, detalles, motivos } = montar(d, HB);
    const nodo = await p.abrirNodo("n1");
    await hasta(() => p.estado === "en-linea");
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(1);
    d.rechazarUpdates = "fallo";
    d.rechazarUpdatesKind = kind;
    escribir(nodo, 0, "x");
    await vi.advanceTimersByTimeAsync(0);
    return { d, p, nodo, detalles, motivos };
  }

  it("un fallo pasajero guarda lo escrito y lo reintenta con esperas que crecen, sin mandar con cada tecla", async () => {
    const { d, p, nodo, detalles, motivos } = await conFallo("internal");
    expect(enviados(d)).toBe(1);
    expect(nodo.bloqueado).toBeUndefined();
    expect(nodo.hayPendiente).toBe(true);
    expect(detalles.at(-1)).toBe(MENSAJE_REINTENTANDO);
    expect(motivos.at(-1)).toBe("reintentando");
    escribir(nodo, 1, "y");
    await vi.advanceTimersByTimeAsync(1999);
    expect(enviados(d)).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(enviados(d)).toBe(2);
    // La segunda espera es el doble.
    await vi.advanceTimersByTimeAsync(3999);
    expect(enviados(d)).toBe(2);
    d.rechazarUpdates = undefined;
    // La respuesta del demonio de mentira llega en otra vuelta: unos ms de más.
    await vi.advanceTimersByTimeAsync(10);
    expect(d.texto("n1")).toBe("xyuno\r\n");
    expect(nodo.hayPendiente).toBe(false);
    expect(p.estado).toBe("en-linea");
  });

  it("agotados los reintentos deja de mandar y lo dice; al escribir pasado un minuto prueba una vez", async () => {
    const { d, nodo, detalles, motivos } = await conFallo("internal");
    await vi.advanceTimersByTimeAsync(600_000);
    expect(enviados(d)).toBe(1 + MAX_REINTENTOS_GUARDADO);
    expect(detalles.at(-1)).toBe(MENSAJE_SIN_REINTENTAR);
    expect(motivos.at(-1)).toBe("sin-guardar");
    expect(nodo.bloqueado).toBeUndefined();
    escribir(nodo, 0, "a");
    await vi.advanceTimersByTimeAsync(0);
    expect(enviados(d)).toBe(2 + MAX_REINTENTOS_GUARDADO);
    escribir(nodo, 0, "b");
    await vi.advanceTimersByTimeAsync(0);
    expect(enviados(d)).toBe(2 + MAX_REINTENTOS_GUARDADO);
    d.rechazarUpdates = undefined;
    await vi.advanceTimersByTimeAsync(60_000);
    escribir(nodo, 0, "c");
    await vi.advanceTimersByTimeAsync(0);
    expect(d.texto("n1")).toBe("cbaxuno\r\n");
  });

  it("un rechazo con un tipo permanente sigue parando el nodo, sin reintentos", async () => {
    const { d, nodo } = await conFallo("signature_invalid");
    await vi.advanceTimersByTimeAsync(600_000);
    expect(nodo.bloqueado?.motivo).toBe("rechazado");
    expect(enviados(d)).toBe(1);
  });

  it("cerrar() durante la espera no deja ningún reintento", async () => {
    const { d, p } = await conFallo("internal");
    p.cerrar();
    await vi.advanceTimersByTimeAsync(10);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(enviados(d)).toBe(1);
  });

  it("si al mirar la colección tras un rechazo MAE falla, reconecta en vez de parar el nodo", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const nodo = await p.abrirNodo("n1");
    d.rechazarUpdates = "algo pasajero";
    d.rechazarUpdatesVeces = 1;
    d.fallarJoin = 1;
    escribir(nodo, 0, "x");
    await hasta(() => d.texto("n1") === "xuno\r\n" && p.estado === "en-linea");
    expect(d.conexiones).toBe(2);
    expect(nodo.bloqueado).toBeUndefined();
  });

  it("mientras se mira la colección tras un rechazo, no sale nada más", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const nodo = await p.abrirNodo("n1");
    d.rechazarUpdates = "rechazado";
    let soltar: () => void = () => undefined;
    d.retenerJoin = new Promise((r) => (soltar = r));
    escribir(nodo, 0, "a");
    await hasta(() => d.peticiones.filter((x) => x.metodo === "kb/join").length === 2);
    escribir(nodo, 1, "b");
    escribir(nodo, 2, "c");
    await new Promise((r) => setTimeout(r, 20));
    expect(d.peticiones.filter((x) => x.metodo === "kb/node_update")).toHaveLength(1);
    d.retenerJoin = undefined;
    soltar();
    await hasta(() => nodo.bloqueado?.motivo === "rechazado");
    expect(d.peticiones.filter((x) => x.metodo === "kb/node_update")).toHaveLength(1);
  });

  it("si tras un rechazo kb/join dice que ya no es miembro, termina la sesión", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const nodo = await p.abrirNodo("n1");
    // Sin aviso de la colección (no le llega): lo descubre al mirar tras el rechazo.
    d.ensordecer(HB);
    d.quitarMiembro(HB);
    d.rechazarUpdates = "not a member";
    escribir(nodo, 0, "x");
    await hasta(() => p.estado === "bloqueado");
    expect(nodo.bloqueado?.motivo).toBe("detenido");
  });

  it("abrir un nodo siendo lector lo abre de solo lectura", async () => {
    const d = demonio();
    d.ponerMiembro(HB, "viewer");
    const { p } = montar(d, HB);
    const nodo = await p.abrirNodo("n1");
    expect(nodo.soloLectura).toBe(true);
    expect(() => escribir(nodo, 0, "x")).toThrow(NodoSoloLectura);
  });

  it("una colección que no se puede leer termina la sesión", async () => {
    const d = demonio();
    const { p, detalles } = montar(d, HB);
    await p.abrirNodo("n1");
    d.inyectar(HB, {
      jsonrpc: "2.0",
      method: "notifications/sync_update",
      params: {
        event: { type: "sync_update", data: { buffer_name: "kbc:kb1", update_base64: "¡no!" } },
      },
    });
    await hasta(() => p.estado === "bloqueado");
    expect(detalles.join(" ")).toMatch(/colección/);
  });

  it("otra época con un lote en vuelo: no sale el siguiente con la anterior; lo aceptado no se duplica y lo demás llega", async () => {
    const d = demonio();
    const { p } = montar(d, HB, { maxBytesUpdate: 200 });
    const nodo = await p.abrirNodo("n2");
    let soltar: () => void = () => undefined;
    d.retenerRespuestaUpdate = new Promise((r) => (soltar = r));
    for (const t of ["a", "b", "c"]) escribir(nodo, nodo.autoridad.longitud, t.repeat(150));
    await hasta(() => d.updates.length === 1);
    // Otra época mientras el primer lote (ya aplicado) espera respuesta.
    d.ponerMiembro(HB, "editor", "31337");
    await hasta(() => nodo.porReautorizar);
    await new Promise((r) => setTimeout(r, 30));
    expect(d.peticiones.filter((x) => x.metodo === "kb/node_update")).toHaveLength(1);
    d.retenerRespuestaUpdate = undefined;
    soltar();
    const esperado = `dos${"a".repeat(150)}${"b".repeat(150)}${"c".repeat(150)}`;
    await hasta(() => d.texto("n2") === esperado && p.estado === "en-linea");
    expect(nodo.bloqueado).toBeUndefined();
    expect(nodo.autoridad.texto).toBe(esperado);
  });

  it("si MAE dice que el documento pasaría de su tope (quota_exceeded), se para solo ese nodo, sin mirar la colección ni reenviar", async () => {
    const d = demonio();
    d.topeDocumento = 8;
    const { p } = montar(d, HB, { topeCuerpoNodo: 0 });
    const n1 = await p.abrirNodo("n1");
    const n2 = await p.abrirNodo("n2");
    const unionesAntes = d.peticiones.filter((x) => x.metodo === "kb/join").length;
    escribir(n2, 3, "123456789");
    await hasta(() => n2.bloqueado !== undefined);
    expect(n2.bloqueado?.motivo).toBe("rechazado");
    expect(n2.bloqueado?.message).toMatch(/tope de 8 bytes/);
    // Lo dice el tipo del error: ni kb/join para mirar la colección, ni otro intento.
    expect(d.peticiones.filter((x) => x.metodo === "kb/join").length).toBe(unionesAntes);
    expect(d.peticiones.filter((x) => x.metodo === "kb/node_update")).toHaveLength(1);
    expect(n2.autoridad.texto).toBe("dos123456789");
    expect(d.texto("n2")).toBe("dos");
    // El otro nodo sigue.
    escribir(n1, 0, "x");
    await hasta(() => d.texto("n1") === "xuno\r\n" && p.estado === "en-linea");
  });

  it("la negativa del demonio falso a una KB de solo lectura es la del ejemplo de MAE", () => {
    const ejemplo = JSON.parse(
      readFileSync(new URL("../datos/kb-writers/read_only.json", import.meta.url), "utf8"),
    ) as { write_refused: unknown };
    expect(NEGATIVA_SOLO_LECTURA).toEqual(ejemplo.write_refused);
  });

  it("si la KB pasa a solo lectura (kb_read_only), se para el nodo que escribe, con su motivo, sin mirar la colección ni reenviar; lo escrito se queda", async () => {
    const d = demonio();
    const { p } = montar(d, HB, { topeCuerpoNodo: 0 });
    const n1 = await p.abrirNodo("n1");
    const n2 = await p.abrirNodo("n2");
    const unionesAntes = d.peticiones.filter((x) => x.metodo === "kb/join").length;
    d.soloLecturaKb = true;
    escribir(n2, 3, "x");
    await hasta(() => n2.bloqueado !== undefined);
    expect(n2.bloqueado?.motivo).toBe("kb-solo-lectura");
    expect(d.peticiones.filter((x) => x.metodo === "kb/join").length).toBe(unionesAntes);
    expect(d.peticiones.filter((x) => x.metodo === "kb/node_update")).toHaveLength(1);
    expect(n2.autoridad.texto).toBe("dosx");
    expect(d.texto("n2")).toBe("dos");
    // El otro nodo, al escribir, también se para: la KB entera no toma nada.
    escribir(n1, 0, "y");
    await hasta(() => n1.bloqueado !== undefined);
    expect(n1.bloqueado?.motivo).toBe("kb-solo-lectura");
    expect(d.texto("n1")).toBe("uno\r\n");
  });

  it("un nodo que está en la colección pero MAE nunca da: abrir se rinde tras unos intentos", async () => {
    const d = demonio();
    d.fallarFetch.set("n1", 100);
    const { p } = montar(d, HB);
    await expect(p.abrirNodo("n1")).rejects.toThrow(/no se pudo traer/);
    expect(d.peticiones.filter((x) => x.metodo === "kb/node_fetch").length).toBe(6);
  });

  it("abrir el mismo nodo dos veces a la vez da el mismo, con un solo kb/node_fetch", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const [x, y] = await Promise.all([p.abrirNodo("n2"), p.abrirNodo("n2")]);
    expect(x).toBe(y);
    expect(d.peticiones.filter((r) => r.metodo === "kb/node_fetch")).toHaveLength(1);
  });
});
