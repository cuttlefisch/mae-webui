// SPDX-License-Identifier: GPL-3.0-or-later
// El cliente de C del SharedWorker (src/editor/transporte-c.ts y el proveedor) contra el demonio de
// verdad, por la pasarela del servidor de Vite (desarrollo/pasarela-c.ts), como el navegador: la
// identidad de la clave del entorno (el principal es su huella, el identificador de cliente Yjs sale de
// ella y la valla de época lo acepta), un origen ajeno no pasa de punta a punta, la renovación del token, los cierres 4401 y 4403, si MAE
// devuelve a quien escribe lo suyo, y los cambios más grandes que una trama. Con `npm run test:entorno`.
import { ChangeSet } from "@codemirror/state";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import * as Y from "yjs";
import { abrirComo, huellaEditor, type Editor } from "../../desarrollo/entorno.ts";
import { arrancarPasarela } from "../../desarrollo/pasarela-c.ts";
import { origenVite, token } from "../../desarrollo/ws.ts";
import { aBase64 } from "../../src/comun/base64.ts";
import {
  aplicarBase64,
  cuerpoDe,
  docColeccion,
  docNodo,
  estadoBase64,
  idClienteKb,
  comprobarSembrados,
} from "../../src/demonio/kb.ts";
import type { NodoCompartido } from "../../src/editor/nodo.ts";
import { type Conexion, epocaDe, ProveedorMae } from "../../src/editor/proveedor.ts";
import type { ConexionC, FuenteDeToken } from "../../src/editor/transporte-c.ts";
import { conectarPorC, fuenteDe, pedirCon } from "../comun/c-node.ts";
import { tapar } from "../comun/tapar.ts";

let pasarela: Awaited<ReturnType<typeof arrancarPasarela>>;
const proveedores: ProveedorMae[] = [];
const OTRO_ORIGEN = "http://otro.example";

async function hasta(cond: () => boolean | Promise<boolean>, ms = 30_000): Promise<void> {
  const fin = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > fin) throw new Error("no llegó a tiempo");
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** Una KB nueva de editor-a, con editor-b de editora, y sus nodos. */
async function kbNueva(nodos: Record<string, string>): Promise<string> {
  const kb = `c2-${randomBytes(4).toString("hex")}`;
  const a = await abrirComo("editor-a");
  try {
    const id = idClienteKb(huellaEditor("editor-a"), 0n);
    const lista = Object.entries(nodos).map(([n, cuerpo]) => ({
      id: n,
      titulo: n,
      cuerpo,
      creado: "0",
    }));
    const compartida = await a.pedir("kb/share", {
      kb_id: kb,
      name: kb,
      creator: "editor-a",
      collection_state: estadoBase64(docColeccion(kb, "editor-a", lista, id)),
      nodes: lista.map((n) => ({ id: n.id, state: estadoBase64(docNodo(n, id)) })),
    });
    await comprobarSembrados(
      (m, p) => a.pedir(m, p),
      kb,
      lista.map((n) => n.id),
      compartida,
    );
    await a.pedir("kb/add_member", {
      kb_id: kb,
      member: huellaEditor("editor-b"),
      role: "editor",
      label: "editor-b",
    });
  } finally {
    a.cerrar();
  }
  return kb;
}

async function enElDemonio(kb: string, nodo: string): Promise<Y.Doc> {
  const c = await abrirComo("editor-a");
  try {
    const r = (await c.pedir("kb/node_fetch", { kb_id: kb, node_id: nodo })) as { state: string };
    const doc = new Y.Doc();
    aplicarBase64(doc, r.state);
    return doc;
  } finally {
    c.cerrar();
  }
}

/**
 * Un proveedor por C con la fuente dada (una para todas sus conexiones, como la del SharedWorker);
 * apunta cada WebSocket y cada conexión que abre.
 */
function proveedorC(kb: string, fuente: FuenteDeToken) {
  const sockets: WebSocket[] = [];
  /** El código de cierre de cada WebSocket, cuando se cierra. */
  const cierres: number[] = [];
  const conexiones: ConexionC[] = [];
  const p = new ProveedorMae({
    kb,
    conectar: async (): Promise<Conexion> => {
      const c = await conectarPorC({
        puerto: pasarela.puerto,
        fuente,
        alAbrir: (ws) => {
          sockets.push(ws);
          ws.on("close", (codigo: number) => cierres.push(codigo));
        },
      });
      conexiones.push(c);
      return c;
    },
    espera: () => 200,
  });
  proveedores.push(p);
  return { p, sockets, cierres, conexiones };
}

/** Una fuente que da, por orden, los tokens de `pasos` (y después, los de `luego`). */
function fuenteEnPasos(pasos: (() => Promise<string>)[], luego: FuenteDeToken): FuenteDeToken {
  let i = 0;
  return { token: () => (pasos[i++] ?? (() => luego.token()))() };
}

/** Lo que haría una pestaña al día: un cambio sobre la versión actual. */
const escribir = (n: NodoCompartido, pos: number, texto: string) =>
  n.empujar(n.autoridad.version, [
    {
      changes: ChangeSet.of({ from: pos, insert: texto }, n.autoridad.longitud, "\n"),
      clientID: "t",
    },
  ]);

beforeAll(async () => {
  pasarela = await arrancarPasarela({});
});

afterAll(async () => {
  for (const p of proveedores) p.cerrar();
  await pasarela.cerrar();
});

describe("el cliente de C contra el demonio de verdad", () => {
  // Antes se comparaba con el puente, que abría la sesión mTLS con la misma clave: ahora,
  // con lo que eso garantizaba. El principal es la huella de esa clave, el identificador de cliente Yjs
  // es el que deriva de ella, y la valla de época del demonio acepta lo que se escribe con él
  // (con otro, «rebase required» pararía el nodo). Que kb/join diga el mismo principal lo comprueba el
  // proveedor al unirse (si no, termina).
  it("la identidad es la de la clave del entorno: el principal es la huella, el identificador de cliente Yjs sale de ella y la valla de época acepta lo que escribe", async () => {
    const kb = await kbNueva({ n1: "uno" });
    for (const editor of ["editor-a", "editor-b"] as Editor[]) {
      const c = await conectarPorC({ puerto: pasarela.puerto, fuente: fuenteDe(editor) });
      expect(c.principal).toBe(huellaEditor(editor));
      c.cerrar();
      const porC = proveedorC(kb, fuenteDe(editor)).p;
      const nC = await porC.abrirNodo("n1");
      expect(porC.estado).toBe("en-linea");
      expect(nC.idCliente).toBe(idClienteKb(huellaEditor(editor), 0n));
      escribir(nC, 0, `[${editor}] `);
      await hasta(() => !nC.hayPendiente);
      expect(nC.bloqueado).toBeUndefined();
      // Leído por la sesión mTLS de editor-a (otra clave, otro camino): lo escrito está.
      expect(cuerpoDe(await enElDemonio(kb, "n1"))).toContain(`[${editor}] `);
      porC.cerrar();
    }
  });

  it("un origen ajeno no pasa de punta a punta: ni saca ticket, ni usa uno sacado desde Vite; el de Vite sí", async () => {
    const t = await token("editor-a");
    const ticket = async (origen: string) => {
      const r = await pedirCon(origen)(
        `http://127.0.0.1:${String(pasarela.puerto)}/mae/ws/ticket`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${t}` },
        },
      );
      return { estado: r.status, cuerpo: await r.text() };
    };
    const ajeno = await ticket(OTRO_ORIGEN);
    expect(ajeno.estado, tapar(ajeno.cuerpo)).toBe(403);
    expect((JSON.parse(ajeno.cuerpo) as { kind?: unknown }).kind).toBe("origin_not_allowed");
    // Un ticket de Vite, usado desde el origen ajeno (y otro, desde Vite: el control).
    const abrir = async (origen: string) => {
      const bien = await ticket(origenVite());
      expect(bien.estado, tapar(bien.cuerpo)).toBe(200);
      const tk = (JSON.parse(bien.cuerpo) as { ticket: string }).ticket;
      return new Promise<number>((resolver) => {
        const ws = new WebSocket(
          `ws://127.0.0.1:${String(pasarela.puerto)}/mae/ws`,
          ["mae.v1", `mae.ticket.${tk}`],
          { origin: origen },
        );
        ws.once("open", () => {
          resolver(101);
          ws.terminate();
        });
        ws.once("unexpected-response", (_q, r) => {
          resolver(r.statusCode ?? 0);
          r.resume();
        });
        ws.once("error", () => {
          resolver(-1);
        });
      });
    };
    expect(await abrir(OTRO_ORIGEN)).toBe(403);
    expect(await abrir(origenVite())).toBe(101);
    // Y el proveedor desde el origen ajeno no llega a conectar.
    await expect(
      conectarPorC({ puerto: pasarela.puerto, fuente: fuenteDe("editor-a"), origen: OTRO_ORIGEN }),
    ).rejects.toThrow(/403 origin_not_allowed/);
  });

  it("renovar antes del plazo: con un token nuevo de la misma identidad, la sesión sigue, sin reconectar, y el plazo se mueve", async () => {
    const kb = await kbNueva({ n1: "uno" });
    const { p, sockets, conexiones } = proveedorC(
      kb,
      fuenteEnPasos([() => token("editor-b", "3s")], fuenteDe("editor-b")),
    );
    const n1 = await p.abrirNodo("n1");
    const antes = conexiones[0]?.plazo ?? 0;
    // El aviso llega enseguida (el plazo, a menos de 60 s); la renovación lo lleva a 15 min.
    await hasta(() => (conexiones[0]?.plazo ?? 0) > antes + 10 * 60_000);
    await new Promise((r) => setTimeout(r, 4000));
    expect(sockets).toHaveLength(1);
    expect(p.estado).toBe("en-linea");
    escribir(n1, 0, "[renovada] ");
    await hasta(async () => cuerpoDe(await enElDemonio(kb, "n1")) === "[renovada] uno");
  });

  it("renovar con otra identidad: el demonio cierra con 4403 y el proveedor termina, sin seguir como otro ni reconectar", async () => {
    const kb = await kbNueva({ n1: "uno" });
    const { p, sockets, cierres } = proveedorC(
      kb,
      fuenteEnPasos([() => token("editor-b", "3s"), () => token("editor-a")], fuenteDe("editor-b")),
    );
    // El cierre puede llegar antes de que se abra el nodo (el aviso de renovar llega enseguida).
    await p.abrirNodo("n1").catch(() => undefined);
    await hasta(() => p.estado === "bloqueado");
    await new Promise((r) => setTimeout(r, 1000));
    expect(cierres).toEqual([4403]);
    expect(sockets).toHaveLength(1);
  });

  it("sin renovar: el demonio cierra con 4401 al vencer el plazo, y el proveedor vuelve con un token nuevo; lo escrito llega", async () => {
    const kb = await kbNueva({ n1: "uno" });
    const { p, sockets, cierres } = proveedorC(
      kb,
      fuenteEnPasos(
        [() => token("editor-b", "3s"), () => Promise.reject(new Error("sin token para renovar"))],
        fuenteDe("editor-b"),
      ),
    );
    const n1 = await p.abrirNodo("n1");
    await hasta(() => cierres.length > 0 && sockets.length > 1 && p.estado === "en-linea");
    expect(cierres).toEqual([4401]);
    escribir(n1, 0, "[otra sesión] ");
    await hasta(async () => cuerpoDe(await enElDemonio(kb, "n1")) === "[otra sesión] uno");
  });

  it("MAE no devuelve a quien escribe lo suyo (el eco); a los demás, sí", async () => {
    const kb = await kbNueva({ n1: "uno" });
    const abrir = async (editor: Editor) => {
      const c = await conectarPorC({ puerto: pasarela.puerto, fuente: fuenteDe(editor) });
      const llegan: Record<string, unknown>[] = [];
      c.alRecibir((m) => llegan.push(m));
      c.enviar({ jsonrpc: "2.0", id: 1, method: "kb/join", params: { kb_id: kb } });
      await hasta(() => llegan.some((m) => m["id"] === 1));
      const union = llegan.find((m) => m["id"] === 1)?.["result"] as { collection_state: string };
      // La época, de la colección (como el proveedor): en JSON, un u64 grande perdería cifras.
      return { c, llegan, epoca: epocaDe(union.collection_state, huellaEditor(editor)) };
    };
    const b = await abrir("editor-b");
    const a = await abrir("editor-a");
    const doc = await enElDemonio(kb, "n1");
    doc.clientID = idClienteKb(huellaEditor("editor-b"), b.epoca);
    const antes = Y.encodeStateVector(doc);
    (doc.getMap("node").get("body") as Y.Text).insert(0, "eco? ");
    const update = aBase64(Y.encodeStateAsUpdate(doc, antes));
    b.c.enviar({
      jsonrpc: "2.0",
      id: 2,
      method: "kb/node_update",
      params: { kb_id: kb, node_id: "n1", update },
    });
    const esDeN1 = (m: Record<string, unknown>) =>
      m["method"] === "notifications/sync_update" &&
      JSON.stringify(m).includes(`"kbn:${kb}:n1"`) &&
      JSON.stringify(m).includes(update);
    await hasta(() => b.llegan.some((m) => m["id"] === 2) && a.llegan.some(esDeN1));
    await new Promise((r) => setTimeout(r, 1000));
    expect(b.llegan.filter(esDeN1)).toEqual([]);
    a.c.cerrar();
    b.c.cerrar();
  });

  it("un pegado que cabe en el nodo pero no en una trama llega entero, en partes", async () => {
    const kb = await kbNueva({ n1: "uno" });
    const { p, sockets } = proveedorC(kb, fuenteDe("editor-b"));
    const n1 = await p.abrirNodo("n1");
    // 900 000 unidades: menos que el tope del nodo (1 MiB), más que una trama (1 MiB en base64).
    const grande = "ñ".repeat(100_000) + "x".repeat(800_000);
    escribir(n1, 3, grande);
    await hasta(() => !n1.hayPendiente, 60_000);
    expect(n1.bloqueado).toBeUndefined();
    expect(cuerpoDe(await enElDemonio(kb, "n1"))).toBe(`uno${grande}`);
    expect(sockets).toHaveLength(1);
  });

  it("un cambio que no cabe en una trama (un título enorme) para solo su nodo, sin cerrar la conexión", async () => {
    const kb = await kbNueva({ n1: "uno", n2: "dos" });
    const { p, sockets } = proveedorC(kb, fuenteDe("editor-b"));
    const n1 = await p.abrirNodo("n1");
    const n2 = await p.abrirNodo("n2");
    n1.ponerTitulo(n1.campos.titulo, "t".repeat(900_000));
    await hasta(() => n1.bloqueado !== undefined);
    expect(n1.bloqueado?.message).toMatch(/no cabe en una trama/);
    escribir(n2, 0, "sigue ");
    await hasta(async () => cuerpoDe(await enElDemonio(kb, "n2")) === "sigue dos");
    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.readyState).toBe(WebSocket.OPEN);
  });
});
