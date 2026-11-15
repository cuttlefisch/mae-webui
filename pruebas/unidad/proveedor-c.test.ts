// SPDX-License-Identifier: GPL-3.0-or-later
// El proveedor MAE (src/editor/proveedor.ts) con lo que trae el transporte C (ADR-0004, enmienda del
// 2026-11-14), contra el demonio de mentira: el principal de session/hello, los límites de la trama,
// los cierres 4401, 4403, 1009 y 1011 (response_too_large), session/doc_closed, too_many_open_docs, la
// presencia de y-protocols y el eco de lo propio. Contra el demonio de verdad:
// pruebas/entorno/cliente-c.test.ts y pruebas/entorno/editor.test.ts.
import { ChangeSet } from "@codemirror/state";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { aBase64 } from "../../src/comun/base64.ts";
import { idClienteKb } from "../../src/demonio/kb.ts";
import { codificarAwareness } from "../../src/editor/awareness-yjs.ts";
import { type NodoCompartido } from "../../src/editor/nodo.ts";
import type { PresenciaMae } from "../../src/editor/presencia.ts";
import {
  bytesDeUpdateParaTrama,
  type Conexion,
  KB_DEMASIADO_GRANDE,
  type EstadoProveedor,
  type LimitesSesion,
  ProveedorMae,
  unidadesParaTrama,
} from "../../src/editor/proveedor.ts";
import { DemonioFalso, type OpcionesConexionFalsa } from "../comun/demonio-falso.ts";

const HA = "SHA256:huella-de-a";
const HB = "SHA256:huella-de-b";
const HC = "SHA256:huella-de-c";

async function hasta(cond: () => boolean, ms = 3000): Promise<void> {
  const fin = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > fin) throw new Error("no llegó a tiempo");
    await new Promise((r) => setTimeout(r, 5));
  }
}

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Lo que haría una pestaña al día: un cambio sobre la versión actual. */
function escribir(nodo: NodoCompartido, pos: number, texto: string) {
  return nodo.empujar(nodo.autoridad.version, [
    {
      changes: ChangeSet.of({ from: pos, insert: texto }, nodo.autoridad.longitud, "\n"),
      clientID: "t",
    },
  ]);
}

/** Los límites de una sesión de C con una trama de `trama` bytes. */
const limites = (trama: number): LimitesSesion => ({ maxBytesTrama: trama, maxDocs: 64 });

describe("el proveedor con lo de C", () => {
  const proveedores: ProveedorMae[] = [];
  afterEach(() => {
    for (const p of proveedores.splice(0)) p.cerrar();
  });

  function demonio() {
    const d = new DemonioFalso("kb1", { n1: "uno", n2: "dos" }, HA);
    d.ponerMiembro(HB, "editor");
    return d;
  }

  /** Un proveedor de `huella` por C: cada conexión con su principal y lo que diga `c`. */
  function montar(
    d: DemonioFalso,
    huella: string,
    c: OpcionesConexionFalsa | (() => OpcionesConexionFalsa) = {},
    puerta?: () => Promise<void>,
  ) {
    const p = new ProveedorMae({
      kb: d.kb,
      conectar: async (): Promise<Conexion> => {
        await puerta?.();
        return d.conectar(huella, { principal: huella, ...(typeof c === "function" ? c() : c) });
      },
      espera: () => 5,
      plazoMs: 1000,
    });
    proveedores.push(p);
    const estados: { e: EstadoProveedor; detalle?: string }[] = [];
    p.alCambiarEstado((e, detalle) => estados.push({ e, ...(detalle ? { detalle } : {}) }));
    return { p, estados };
  }

  const metodos = (d: DemonioFalso, huella: string) =>
    d.peticiones.filter((x) => x.huella === huella).map((x) => x.metodo);

  it("el identificador sale del principal de session/hello: el primer mensaje es kb/join", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const n1 = await p.abrirNodo("n1");
    expect(n1.idCliente).toBe(idClienteKb(HB, 0n));
    expect(metodos(d, HB)[0]).toBe("kb/join");
  });

  it("una conexión sin principal (no es de C) no sigue: bloqueado, sin mandar nada ni reconectar", async () => {
    const d = demonio();
    const { p, estados } = montar(d, HB, { sinPrincipal: true });
    await expect(p.abrirNodo("n1")).rejects.toThrow(/principal de la sesión/);
    expect(p.estado).toBe("bloqueado");
    expect(estados.at(-1)?.detalle).toMatch(/principal de la sesión/);
    await esperar(50);
    expect(metodos(d, HB)).toEqual([]);
    expect(d.conexiones).toBe(1);
  });

  it("1011 response_too_large al unirse (la KB no cabe en el tope de salida): para esta KB con el aviso, sin volver a unirse", async () => {
    const d = demonio();
    let suelta: () => void = () => undefined;
    d.retenerJoin = new Promise<void>((r) => (suelta = r));
    const { p, estados } = montar(d, HB);
    const abierto = p.abrirNodo("n1");
    await hasta(() => metodos(d, HB).includes("kb/join"));
    // Como mae-daemon 0.14.153: cierra sin respuesta, con el tipo en el motivo.
    d.cerrarCon(HB, 1011, "1011 response_too_large");
    suelta();
    await expect(abierto).rejects.toThrow(KB_DEMASIADO_GRANDE);
    expect(p.estado).toBe("bloqueado");
    expect(estados.at(-1)).toEqual({ e: "bloqueado", detalle: KB_DEMASIADO_GRANDE });
    expect(KB_DEMASIADO_GRANDE).toBe(
      "Esta KB es demasiado grande para abrirla así; hace falta la carga por páginas",
    );
    // Con una espera de 5 ms, un bucle de reconexión habría abierto decenas en este tiempo.
    await esperar(100);
    expect(d.conexiones).toBe(1);
    expect(metodos(d, HB).filter((m) => m === "kb/join")).toHaveLength(1);
    expect(estados.map((x) => x.e)).not.toContain("sin-conexion");
  });

  it("1011 response_too_large con la KB ya abierta (al volver a unirse): también para, y los nodos se detienen con su texto", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const n1 = await p.abrirNodo("n1");
    d.cerrarCon(HB, 1011, "response_too_large");
    await hasta(() => p.estado === "bloqueado");
    expect(n1.bloqueado?.message).toBe(KB_DEMASIADO_GRANDE);
    await esperar(100);
    expect(d.conexiones).toBe(1);
  });

  it("otro 1011 (un error del demonio, sin response_too_large) es un corte más: reconecta", async () => {
    for (const motivo of ["1011 internal_error", "1011", "1011 response_too_large_x"]) {
      const d = demonio();
      const { p } = montar(d, HB);
      await p.abrirNodo("n1");
      d.cerrarCon(HB, 1011, motivo);
      await hasta(() => p.estado === "en-linea" && d.conexiones === 2);
      p.cerrar();
    }
  });

  it("si kb/join autorizó a otro principal que el de la sesión, termina (no escribe como otro)", async () => {
    const d = demonio();
    d.principalDelJoin = HA;
    const { p } = montar(d, HB);
    await expect(p.abrirNodo("n1")).rejects.toThrow(/otro principal/);
    expect(p.estado).toBe("bloqueado");
  });

  it("si kb/join no dice el principal (ausente, null o vacío), termina: no se sabe con quién autorizó", async () => {
    for (const caso of ["ausente", null, ""] as const) {
      const d = demonio();
      if (caso === "ausente") d.joinSinPrincipal = true;
      else d.principalDelJoin = caso;
      const { p, estados } = montar(d, HB);
      await expect(p.abrirNodo("n1")).rejects.toThrow(/no dice con qué principal/);
      expect(p.estado).toBe("bloqueado");
      expect(estados.at(-1)?.detalle).toMatch(/no dice con qué principal/);
      await esperar(50);
      expect(d.conexiones).toBe(1);
      p.cerrar();
    }
  });

  it("4403 (la renovación traía otra identidad): termina y no reconecta", async () => {
    const d = demonio();
    const { p, estados } = montar(d, HB);
    await p.abrirNodo("n1");
    d.cerrarCon(HB, 4403, "principal_changed");
    await hasta(() => p.estado === "bloqueado");
    expect(estados.at(-1)?.detalle).toMatch(/otra identidad/);
    await esperar(50);
    expect(d.conexiones).toBe(1);
  });

  it("4401 (el plazo venció): reconecta, y lo escrito sin confirmar llega", async () => {
    const d = demonio();
    d.retenerRespuestaUpdate = new Promise(() => undefined);
    const { p } = montar(d, HB);
    const n1 = await p.abrirNodo("n1");
    escribir(n1, 0, "[antes del cierre] ");
    await hasta(() => d.updates.length === 1);
    d.retenerRespuestaUpdate = undefined;
    d.cerrarCon(HB, 4401, "token_expired");
    await hasta(() => p.estado === "en-linea" && d.conexiones === 2 && !n1.hayPendiente);
    expect(d.texto("n1")).toBe("[antes del cierre] uno");
    expect(n1.bloqueado).toBeUndefined();
  });

  it("un cambio de texto más grande que una trama se escribe en partes que caben, y llega entero", async () => {
    const d = demonio();
    const trama = 64 * 1024;
    const { p } = montar(d, HB, { limites: limites(trama) });
    const n1 = await p.abrirNodo("n1");
    const grande = "ñx𝄞".repeat(40_000);
    escribir(n1, 3, grande);
    await hasta(() => !n1.hayPendiente, 10_000);
    expect(n1.bloqueado).toBeUndefined();
    expect(d.texto("n1")).toBe(`uno${grande}`);
    const deB = d.updates.filter((u) => u.huella === HB);
    expect(deB.length).toBeGreaterThan(1);
    for (const u of deB) expect(u.bytes).toBeLessThanOrEqual(bytesDeUpdateParaTrama(trama));
  });

  it("los límites de una conexión nueva valen para los nodos que ya estaban abiertos", async () => {
    const d = demonio();
    let n = 0;
    // La primera conexión sin límites; la segunda, con una trama de 64 KiB.
    const { p } = montar(d, HB, () => (++n === 1 ? {} : { limites: limites(64 * 1024) }));
    const n1 = await p.abrirNodo("n1");
    d.cortar(HB);
    await hasta(() => p.estado === "en-linea" && d.conexiones === 2);
    const grande = "x".repeat(200_000);
    escribir(n1, 0, grande);
    await hasta(() => !n1.hayPendiente, 10_000);
    expect(n1.bloqueado).toBeUndefined();
    expect(d.texto("n1")).toBe(`${grande}uno`);
  });

  it("lo reautorizado tras una época nueva también va en partes que caben en una trama", async () => {
    const d = demonio();
    let abierta: () => void = () => undefined;
    let cerrada: Promise<void> | undefined;
    const { p } = montar(
      d,
      HB,
      { limites: limites(64 * 1024) },
      () => cerrada ?? Promise.resolve(),
    );
    const n1 = await p.abrirNodo("n1");
    cerrada = new Promise((r) => (abierta = r));
    d.cortar(HB);
    await hasta(() => p.estado === "sin-conexion");
    const grande = "y".repeat(150_000);
    escribir(n1, 0, grande);
    d.ponerMiembro(HB, "viewer");
    d.ponerMiembro(HB, "editor");
    cerrada = undefined;
    abierta();
    await hasta(() => p.estado === "en-linea" && !n1.hayPendiente, 10_000);
    expect(n1.bloqueado).toBeUndefined();
    expect(d.texto("n1")).toBe(`${grande}uno`);
  });

  it("un cambio que no cabe en una trama para solo su nodo, sin cerrar la conexión ni preguntar a la colección", async () => {
    const d = demonio();
    const { p } = montar(d, HB, { limites: limites(64 * 1024) });
    const n1 = await p.abrirNodo("n1");
    const n2 = await p.abrirNodo("n2");
    // Un título de 100 KB: un solo cambio de Yjs, que no se parte.
    n1.ponerTitulo(n1.campos.titulo, "t".repeat(100_000));
    await hasta(() => n1.bloqueado !== undefined);
    expect(n1.bloqueado?.motivo).toBe("rechazado");
    expect(n1.bloqueado?.message).toMatch(/no cabe en una trama/);
    // El otro sigue, por la misma conexión; nadie volvió a unirse a la KB por esto.
    escribir(n2, 0, "sigue ");
    await hasta(() => d.texto("n2") === "sigue dos");
    expect(d.conexiones).toBe(1);
    expect(metodos(d, HB).filter((m) => m === "kb/join")).toHaveLength(1);
  });

  it("1009 (una trama de más que el cliente no vio): para los nodos con un cambio en vuelo, no lo reenvía, y reconecta", async () => {
    const d = demonio();
    const { p } = montar(d, HB, { tope1009: 32 * 1024 });
    const n1 = await p.abrirNodo("n1");
    const n2 = await p.abrirNodo("n2");
    escribir(n1, 0, "z".repeat(50_000));
    await hasta(() => n1.bloqueado !== undefined);
    expect(n1.bloqueado?.message).toMatch(/1009/);
    await hasta(() => p.estado === "en-linea" && d.conexiones === 2);
    escribir(n2, 0, "sigue ");
    await hasta(() => d.texto("n2") === "sigue dos");
    await esperar(50);
    // No se reenvió: ni otra conexión cerrada, ni el cambio en el demonio.
    expect(d.conexiones).toBe(2);
    expect(d.texto("n1")).toBe("uno");
  });

  it("session/doc_closed de un nodo (slow_consumer): se une otra vez y trae lo que no le llegó", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const n1 = await p.abrirNodo("n1");
    const a = montar(d, HA).p;
    const a1 = await a.abrirNodo("n1");
    const joinsAntes = metodos(d, HB).filter((m) => m === "kb/join").length;
    d.retenerJoin = new Promise((r) => setTimeout(r, 50));
    d.cerrarDocumento(HB, "n1", "slow_consumer");
    // Lo que A escribe mientras está cerrado no le llega a B por sync_update.
    escribir(a1, 0, "[de A] ");
    await hasta(() => n1.autoridad.texto === "[de A] uno");
    d.retenerJoin = undefined;
    expect(metodos(d, HB).filter((m) => m === "kb/join").length).toBe(joinsAntes + 1);
    // Y después le llega lo nuevo, que la suscripción volvió.
    escribir(a1, a1.autoridad.longitud, " [después]");
    await hasta(() => n1.autoridad.texto === "[de A] uno [después]");
    // Sin reconectar: las dos sesiones de siempre (B y A).
    expect(d.conexiones).toBe(2);
  });

  it("session/doc_closed a medio saludo (tras traer el nodo, antes de estar lista): se trata al terminar el saludo", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const n1 = await p.abrirNodo("n1");
    const a = montar(d, HA).p;
    const a1 = await a.abrirNodo("n1");
    // B vuelve; su kb/node_fetch de n1 se queda esperando (con el estado de antes)…
    let soltar: () => void = () => undefined;
    d.retenerFetch = new Promise((r) => (soltar = r));
    d.cortar(HB);
    await hasta(
      () =>
        d.peticiones.filter((x) => x.huella === HB && x.metodo === "kb/node_fetch").length === 2,
    );
    // …y mientras, MAE le cierra n1 y A escribe: no le llega por sync_update.
    d.cerrarDocumento(HB, "n1", "slow_consumer");
    escribir(a1, 0, "[a medio saludo] ");
    await hasta(() => !a1.hayPendiente);
    d.retenerFetch = undefined;
    soltar();
    await hasta(() => n1.autoridad.texto === "[a medio saludo] uno");
    expect(p.estado).toBe("en-linea");
  });

  it("session/doc_closed de la colección: se une otra vez, y lo que cambió en ella se trata", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    const n2 = await p.abrirNodo("n2");
    d.cerrarDocumento(HB, undefined, "slow_consumer");
    // Sin la colección, quitar n2 no le llegaría nunca.
    d.ensordecer(HB);
    d.quitarNodo("n2");
    await hasta(() => n2.bloqueado?.motivo === "retirado");
  });

  it("session/doc_closed not_member, ya sin ser miembro: kb/join lo dice y la sesión termina", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    await p.abrirNodo("n1");
    d.ensordecer(HB);
    d.quitarMiembro(HB);
    await esperar(30);
    expect(p.estado).toBe("en-linea");
    d.cerrarDocumento(HB, "n1", "not_member");
    await hasta(() => p.estado === "bloqueado");
  });

  it("too_many_open_docs al unirse: termina, sin reconectar en bucle", async () => {
    const d = demonio();
    d.demasiadosDocs = true;
    const { p, estados } = montar(d, HB);
    await expect(p.abrirNodo("n1")).rejects.toThrow(/no deja abrir/);
    expect(estados.at(-1)?.detalle).toMatch(/too|documentos|no deja/);
    await esperar(50);
    expect(d.conexiones).toBe(1);
  });

  it("too_many_open_docs al traer un nodo: falla al abrirlo, sin reintentar", async () => {
    const d = demonio();
    d.demasiadosDocsFetch = true;
    const { p } = montar(d, HB);
    await expect(p.abrirNodo("n1")).rejects.toThrow(/no deja abrir más documentos/);
    expect(metodos(d, HB).filter((m) => m === "kb/node_fetch")).toHaveLength(1);
  });

  it("la presencia de y-protocols de otra KB, sin principal sellado o vacía (se fue) no cuenta", async () => {
    const d = demonio();
    const { p } = montar(d, HB);
    await p.abrirNodo("n1");
    const llegan: PresenciaMae[] = [];
    p.alPresencia((_n, pr) => llegan.push(pr));
    const estado = {
      user_name: "x",
      cursor_row: 0,
      cursor_col: 1,
      selection: null,
      mode: "insert",
    };
    const trama = (kb: string, principals: Record<string, string>, e: unknown = estado) => ({
      jsonrpc: "2.0",
      method: "sync/awareness",
      params: {
        doc: `kbn:${kb}:n1`,
        kb_id: kb,
        node_id: "n1",
        update: aBase64(codificarAwareness([{ cliente: 7, reloj: 1, estado: e }])),
        principals,
      },
    });
    d.inyectar(HB, trama("kb9", { "7": HA }));
    d.inyectar(HB, trama("kb1", { "8": HA }));
    d.inyectar(HB, trama("kb1", { "7": HA }, null));
    await esperar(30);
    expect(llegan).toEqual([]);
    // La que vale, sí (con la etiqueta del miembro: «creadora»).
    d.inyectar(HB, trama("kb1", { "7": HA }));
    await hasta(() => llegan.length === 1);
    expect(llegan[0]).toMatchObject({ cliente: 7, nombre: "creadora" });
  });

  it("la presencia sale en la forma de y-protocols y llega con el nombre del principal sellado, no con el que dice; quien solo mira también la recibe", async () => {
    const d = demonio();
    d.ponerMiembro(HC, "viewer");
    const b = montar(d, HB).p;
    const c = montar(d, HC).p;
    await b.abrirNodo("n1");
    await c.abrirNodo("n1");
    const enC: { nodo: string; p: PresenciaMae }[] = [];
    c.alPresencia((nodo, pr) => enC.push({ nodo, p: pr }));
    b.enviarPresencia("n1", "me-lo-invento", { fila: 0, columna: 2 }, [
      { fila: 0, columna: 1 },
      { fila: 0, columna: 2 },
    ]);
    await hasta(() => enC.length > 0);
    // La etiqueta del miembro (en el demonio de mentira, su huella), nunca la que mandó.
    expect(enC[0]).toMatchObject({
      nodo: "n1",
      p: {
        nombre: HB,
        cursor: { fila: 0, columna: 2 },
        seleccion: [
          { fila: 0, columna: 1 },
          { fila: 0, columna: 2 },
        ],
      },
    });
    // C nunca mandó presencia: la recibe por notifications/subscribe.
    expect(metodos(d, HC)).not.toContain("sync/awareness");
  });

  it("si MAE dice que el clientID de la presencia es de otro (awareness_not_owned), toma otro", async () => {
    const d = demonio();
    d.ponerMiembro(HC, "editor");
    const a = montar(d, HA).p;
    const b = montar(d, HB).p;
    await a.abrirNodo("n2");
    await b.abrirNodo("n1");
    await b.abrirNodo("n2");
    const enA: PresenciaMae[] = [];
    a.alPresencia((_n, pr) => enA.push(pr));
    // B se anuncia en n1 (A no lo ve: está en n2) y así se sabe su clientID…
    const otro = montar(d, HC).p;
    await otro.abrirNodo("n1");
    const enOtro: PresenciaMae[] = [];
    otro.alPresencia((_n, pr) => enOtro.push(pr));
    b.enviarPresencia("n1", "b", { fila: 0, columna: 0 }, undefined);
    await hasta(() => enOtro.length > 0);
    const idB = enOtro[0]?.cliente ?? 0;
    // …y otra sesión (de otra identidad) lo usa antes que B en n2.
    const robo = await d.conectar(HC);
    robo.enviar({
      jsonrpc: "2.0",
      id: 1,
      method: "sync/awareness",
      params: {
        kb_id: "kb1",
        node_id: "n2",
        update: Buffer.from([1, ...varUint(idB), 1, 2, 0x7b, 0x7d]).toString("base64"),
      },
    });
    await esperar(20);
    b.enviarPresencia("n2", "b", { fila: 0, columna: 1 }, undefined);
    await esperar(30);
    b.enviarPresencia("n2", "b", { fila: 0, columna: 2 }, undefined);
    await hasta(() => enA.some((x) => x.cursor.columna === 2));
    expect(enA.find((x) => x.cursor.columna === 2)?.cliente).not.toBe(idB);
    expect(enA.find((x) => x.cursor.columna === 2)?.nombre).toBe(HB);
  });

  it("el eco de lo propio (si MAE lo mandara) no cambia nada: ni el texto, ni el identificador, ni las pestañas", async () => {
    const d = demonio();
    d.eco = true;
    const { p } = montar(d, HB);
    const n1 = await p.abrirNodo("n1");
    const id = n1.idCliente;
    let avisos = 0;
    n1.alCambiar(() => avisos++);
    escribir(n1, 3, " y más");
    expect(avisos).toBe(1);
    const version = n1.autoridad.version;
    await hasta(() => !n1.hayPendiente);
    // El eco llega (el demonio de mentira lo manda antes de contestar) y no hace nada.
    await esperar(30);
    expect(n1.autoridad.texto).toBe("uno y más");
    expect(n1.autoridad.version).toBe(version);
    expect(avisos).toBe(1);
    expect(n1.idCliente).toBe(id);
    expect(n1.doc.clientID).toBe(id);
    expect(n1.bloqueado).toBeUndefined();
    expect(d.texto("n1")).toBe("uno y más");
  });
});

describe("los tamaños de una trama de C", () => {
  it("un update del tamaño que da bytesDeUpdateParaTrama, en base64 y con el sobre, cabe en la trama", () => {
    for (const trama of [16 * 1024, 64 * 1024, 1024 * 1024, 4 * 1024 * 1024]) {
      const bytes = bytesDeUpdateParaTrama(trama);
      const sobre = JSON.stringify({
        jsonrpc: "2.0",
        id: 2 ** 31,
        method: "kb/node_update",
        params: {
          kb_id: "k".repeat(500),
          node_id: "n".repeat(500),
          update: "A".repeat(Math.ceil(bytes / 3) * 4),
        },
      });
      expect(new TextEncoder().encode(sobre).length, String(trama)).toBeLessThanOrEqual(trama);
      // Y no se desperdicia más que el margen.
      expect(bytes, String(trama)).toBeGreaterThan(((trama - 8192) / 4) * 3);
    }
  });

  it("un cambio de Yjs con unidadesParaTrama unidades (las de más bytes) cabe en bytesDeUpdateParaTrama", () => {
    const trama = 64 * 1024;
    const doc = new Y.Doc();
    const t = doc.getText("body");
    t.insert(0, "x");
    const antes = Y.encodeStateVector(doc);
    // U+FFFF: 3 bytes de UTF-8 por unidad, lo más.
    t.insert(1, "￿".repeat(unidadesParaTrama(trama)));
    expect(Y.encodeStateAsUpdate(doc, antes).length).toBeLessThanOrEqual(
      bytesDeUpdateParaTrama(trama),
    );
  });
});

/** varUint de lib0 (para el robo de un clientID en la prueba). */
function varUint(n: number): number[] {
  const r: number[] = [];
  let v = n;
  while (v > 0x7f) {
    r.push(0x80 | (v % 0x80));
    v = Math.floor(v / 0x80);
  }
  r.push(v);
  return r;
}
