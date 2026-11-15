// SPDX-License-Identifier: GPL-3.0-or-later
// El puente de desarrollo contra el demonio de verdad: lo que mandaría una página de Vite por
// WebSocket llega al demonio como el editor de la ruta, y la convergencia sale igual que con la conexión directa.
// Se corre con `npm run test:entorno` (con su propio demonio: scripts/entorno.sh pruebas).
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import * as Y from "yjs";
import {
  aplicarBase64,
  cuerpoDe,
  docColeccion,
  docNodo,
  estadoBase64,
  idClienteKb,
} from "../../src/demonio/kb.ts";
import { abrirComo, huellaEditor, RAIZ, type Editor } from "../../desarrollo/entorno.ts";
import { arrancarPuente, origenesDeVite, type Puente } from "../../desarrollo/puente.ts";

const kb = `puente-${randomBytes(4).toString("hex")}`;
const ORIGEN = "http://127.0.0.1:5179";
type Mensaje = Record<string, unknown>;

/** Lo que haría la página: JSON-RPC por WebSocket, con identificadores numéricos propios. */
class Pagina {
  private siguiente = 1;
  private readonly pendientes = new Map<number, (m: Mensaje) => void>();
  readonly avisos: Mensaje[] = [];
  readonly cerrado: Promise<{ codigo: number; motivo: string }>;
  readonly ws: WebSocket;
  constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on("message", (d: Buffer) => {
      const m = JSON.parse(d.toString("utf8")) as Mensaje;
      const p = typeof m["id"] === "number" ? this.pendientes.get(m["id"]) : undefined;
      if (p && typeof m["id"] === "number") {
        this.pendientes.delete(m["id"]);
        p(m);
      } else this.avisos.push(m);
    });
    this.cerrado = new Promise((r) => {
      ws.once("close", (codigo: number, motivo: Buffer) => {
        r({ codigo, motivo: motivo.toString("utf8") });
      });
    });
  }
  /** La respuesta entera ({result} o {error}), tal como llega. */
  pedir(method: string, params?: unknown): Promise<Mensaje> {
    const id = this.siguiente++;
    return new Promise((r) => {
      this.pendientes.set(id, r);
      this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }
  async resultado(method: string, params?: unknown): Promise<unknown> {
    const r = await this.pedir(method, params);
    if (r["error"]) throw new Error(JSON.stringify(r["error"]));
    return r["result"];
  }
}

let puente: Puente;
const paginas: Pagina[] = [];
async function abrir(editor: Editor): Promise<Pagina> {
  const ws = new WebSocket(`ws://127.0.0.1:${String(puente.puerto)}/${editor}`, {
    headers: { Origin: ORIGEN },
  });
  const p = new Pagina(ws);
  await new Promise((r, x) => {
    ws.once("open", r);
    ws.once("error", x);
  });
  paginas.push(p);
  return p;
}

async function hasta(cond: () => boolean, ms = 3000): Promise<void> {
  const fin = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > fin) throw new Error("no llegó a tiempo");
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Réplica de un nodo con el identificador del editor, puesto después de cargar. */
async function replica(p: Pagina, editor: Editor, nodo: string): Promise<Y.Doc> {
  const r = (await p.resultado("kb/node_fetch", { kb_id: kb, node_id: nodo })) as { state: string };
  const doc = new Y.Doc();
  aplicarBase64(doc, r.state);
  doc.clientID = idClienteKb(huellaEditor(editor), 0n);
  return doc;
}

function insertar(doc: Y.Doc, pos: number, texto: string): string {
  const antes = Y.encodeStateVector(doc);
  (doc.getMap("node").get("body") as Y.Text).insert(pos, texto);
  return Buffer.from(Y.encodeStateAsUpdate(doc, antes)).toString("base64");
}

beforeAll(async () => {
  puente = await arrancarPuente({
    puerto: 0,
    origenes: origenesDeVite(5179),
    abrir: abrirComo,
    identidad: huellaEditor,
  });
  // La KB de esta ejecución, creada por la conexión directa (como la siembra).
  const a = await abrirComo("editor-a");
  try {
    const id = idClienteKb(huellaEditor("editor-a"), 0n);
    const nodos = [{ id: "n1", titulo: "Uno", cuerpo: "Uno\n", creado: "0" }];
    await a.pedir("kb/share", {
      kb_id: kb,
      name: kb,
      creator: "editor-a",
      collection_state: estadoBase64(docColeccion(kb, "editor-a", nodos, id)),
      nodes: nodos.map((n) => ({ id: n.id, state: estadoBase64(docNodo(n, id)) })),
    });
    await a.pedir("kb/add_member", {
      kb_id: kb,
      member: huellaEditor("editor-b"),
      role: "editor",
      label: "editor-b",
    });
  } finally {
    a.cerrar();
  }
});

/**
 * Los procesos que arranca una prueba. Si Vitest la corta (--bail, su plazo), la da por acabada sin
 * esperarla y su `finally` no llega a correr: el proceso seguiría vivo con el stderr del trabajador
 * de Vitest, y Vitest, que espera a que ese stderr se cierre, no acabaría nunca. Se matan aquí.
 */
const hijos = new Set<ChildProcess>();
afterAll(async () => {
  for (const p of paginas) p.ws.terminate();
  await Promise.all(
    [...hijos].map(async (h) => {
      if (h.exitCode !== null || h.signalCode !== null) return;
      const fin = once(h, "exit");
      h.kill("SIGKILL");
      await fin;
    }),
  );
  await puente.cerrar();
});

describe("el puente con el demonio de verdad", () => {
  it("la respuesta vuelve con el identificador de la página, tal cual", async () => {
    const p = await abrir("editor-a");
    expect(await p.pedir("$/ping")).toEqual({ jsonrpc: "2.0", id: 1, result: "pong" });
  });

  it("cada ruta es la identidad de su editor: editor-c no es miembro y no lee", async () => {
    const [a, b, c] = await Promise.all([abrir("editor-a"), abrir("editor-b"), abrir("editor-c")]);
    await expect(a.resultado("kb/node_fetch", { kb_id: kb, node_id: "n1" })).resolves.toBeTruthy();
    await expect(b.resultado("kb/node_fetch", { kb_id: kb, node_id: "n1" })).resolves.toBeTruthy();
    await expect(c.resultado("kb/node_fetch", { kb_id: kb, node_id: "n1" })).rejects.toThrow(
      /not a member/,
    );
  });

  it("por /editor-b, la valla de época solo deja pasar el identificador de editor-b", async () => {
    const b = await abrir("editor-b");
    const doc = await replica(b, "editor-b", "n1");
    doc.clientID = idClienteKb(huellaEditor("editor-a"), 0n);
    await expect(
      b.resultado("kb/node_update", { kb_id: kb, node_id: "n1", update: insertar(doc, 0, "X") }),
    ).rejects.toThrow(/rebase required/);
    const bien = await replica(b, "editor-b", "n1");
    await expect(
      b.resultado("kb/node_update", { kb_id: kb, node_id: "n1", update: insertar(bien, 0, "b") }),
    ).resolves.not.toBeUndefined();
  });

  it("dos editores por el puente a la vez convergen, y el demonio tiene ese texto", async () => {
    const [a, b] = await Promise.all([abrir("editor-a"), abrir("editor-b")]);
    await a.resultado("kb/join", { kb_id: kb });
    await b.resultado("kb/join", { kb_id: kb });
    const da = await replica(a, "editor-a", "n1");
    const db = await replica(b, "editor-b", "n1");
    for (const [p, doc] of [
      [a, da],
      [b, db],
    ] as const) {
      p.ws.on("message", (d: Buffer) => {
        const ev = (
          JSON.parse(d.toString("utf8")) as {
            params?: { event?: { type?: string; data?: Record<string, unknown> } };
          }
        ).params?.event;
        if (ev?.type === "sync_update" && ev.data?.["buffer_name"] === `kbn:${kb}:n1`) {
          aplicarBase64(doc, String(ev.data["update_base64"]));
        }
      });
    }
    const [ua, ub] = [insertar(da, 0, "a𝄞 "), insertar(db, 2, " ñb")];
    await Promise.all([
      a.resultado("kb/node_update", { kb_id: kb, node_id: "n1", update: ua }),
      b.resultado("kb/node_update", { kb_id: kb, node_id: "n1", update: ub }),
    ]);
    await hasta(() => cuerpoDe(da) === cuerpoDe(db));
    const servidor = await replica(await abrir("editor-a"), "editor-a", "n1");
    expect(cuerpoDe(servidor)).toBe(cuerpoDe(da));
    for (const t of ["a𝄞 ", " ñb"]) expect(cuerpoDe(servidor)).toContain(t);
  });

  it("un identificador con el prefijo reservado del cliente cierra el WebSocket (1008)", async () => {
    const p = await abrir("editor-a");
    p.ws.send(JSON.stringify({ jsonrpc: "2.0", id: "mae-web/1", method: "$/ping" }));
    expect(await p.cerrado).toEqual({
      codigo: 1008,
      motivo: expect.stringMatching(/reservado/) as string,
    });
  });

  it("el arranque (scripts/entorno.sh puente) solo admite el origen de Vite, y para con SIGTERM", async () => {
    const hijo = spawn(process.execPath, ["desarrollo/arrancar-puente.ts"], {
      cwd: RAIZ,
      env: { ...process.env, MAE_WEB_PUERTO_PUENTE: "0", MAE_WEB_PUERTO: "5181" },
      stdio: ["ignore", "pipe", "inherit"],
    });
    hijos.add(hijo);
    try {
      const [linea] = (await once(hijo.stdout, "data")) as [Buffer];
      const puerto = /ws:\/\/127\.0\.0\.1:(\d+)\//.exec(linea.toString())?.[1];
      expect(puerto).toBeDefined();
      const probar = (origen: string) =>
        new Promise<string>((r) => {
          const ws = new WebSocket(`ws://127.0.0.1:${String(puerto)}/editor-a`, {
            headers: { Origin: origen },
          });
          ws.once("open", () => {
            ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "$/ping" }));
          });
          ws.once("message", (d: Buffer) => {
            r(d.toString("utf8"));
            ws.close();
          });
          ws.once("unexpected-response", (_q, res) => {
            r(String(res.statusCode));
          });
          ws.once("error", (e) => {
            r(e.message);
          });
        });
      expect(JSON.parse(await probar("http://127.0.0.1:5181"))).toMatchObject({ result: "pong" });
      expect(await probar("http://127.0.0.1:5179")).toBe("403");
      const fin = once(hijo, "exit");
      hijo.kill("SIGTERM");
      expect((await fin)[0]).toBe(0);
    } finally {
      hijo.kill("SIGKILL");
    }
  });
});
