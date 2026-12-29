// SPDX-License-Identifier: GPL-3.0-or-later
// El núcleo del editor contra el demonio de verdad, por C (la pasarela del servidor de Vite,
// desarrollo/pasarela-c.ts, como el SharedWorker): dos editores (editor-a con dos pestañas, editor-b
// con una), cada uno con su proveedor MAE, escriben a la vez y convergen entre ellos y con lo que tiene
// el demonio; un "\r" y un carácter astral llegan tal cual; editor-b pierde la conexión,
// sigue escribiendo y converge al volver; y una KB más grande que el tope de salida del demonio se une
// por páginas (kb/join sin páginas cierra con 1011), y las demás siguen. Con `npm run test:entorno`.
import { collab, getSyncedVersion, receiveUpdates, sendableUpdates } from "@codemirror/collab";
import { ChangeSet, EditorState } from "@codemirror/state";
import { createPrivateKey, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  cuerpoDe,
  docColeccion,
  docNodo,
  estadoBase64,
  idClienteKb,
  aplicarBase64,
  type NodoSemilla,
  comprobarSembrados,
} from "../../src/demonio/kb.ts";
import { abrirWs, origenVite, pedirHttps, type SesionWs, token } from "../../desarrollo/ws.ts";
import { CampoInvalido, leerCampos } from "../../src/editor/campos.ts";
import type { NodoCompartido } from "../../src/editor/nodo.ts";
import type { PresenciaMae } from "../../src/editor/presencia.ts";
import { ProveedorMae, type OpcionesProveedor } from "../../src/editor/proveedor.ts";
import type { OperacionPorFirmar } from "../../src/editor/llavero.ts";
import { instantiate } from "mae-crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as Y from "yjs";
import { abrirComo, DIR_IDENTIDADES, huellaEditor, type Editor } from "../../desarrollo/entorno.ts";
import { arrancarPasarela } from "../../desarrollo/pasarela-c.ts";
import { conectarPorC, fuenteDe } from "../comun/c-node.ts";

const kb = `editor-${randomBytes(4).toString("hex")}`;
/** La KB de la prueba del tope del demonio: un nodo en su tope, que la prueba siguiente trae entero
 * con kb/join por C. No toca la de las demás. */
const kbTope = `tope-${randomBytes(4).toString("hex")}`;
/** La KB de la prueba del 1011: dos nodos de 7 MB, más que el tope de salida del demonio. Las
 * siguientes la unen por páginas, a mano y con el editor. */
const kbSuma = `suma-${randomBytes(4).toString("hex")}`;
const INICIAL = "* Título\r\nCuerpo con 𝄞 y ñ.\n";
let pasarela: Awaited<ReturnType<typeof arrancarPasarela>>;
const proveedores: ProveedorMae[] = [];
/** Los WebSocket de cada editor, para poder cortarlos. */
const sockets = new Map<Editor, WebSocket[]>();

const porEditor = new Map<Editor, ProveedorMae[]>();

/** Mientras esté, los proveedores no abren conexiones nuevas (esperan a que se cumpla). */
let sinRed: Promise<void> | undefined;

/**
 * Cierra los proveedores abiertos de un editor. Dos proveedores de la misma identidad con el mismo
 * nodo abierto son dos escritores con un identificador: en un navegador hay uno solo.
 */
function cerrarDe(editor: Editor): void {
  for (const p of porEditor.get(editor) ?? []) p.cerrar();
  porEditor.set(editor, []);
}

function proveedor(
  editor: Editor,
  extra: {
    topeCuerpoNodo?: number;
    kb?: string;
    firma?: NonNullable<OpcionesProveedor["firma"]>;
  } = {},
): ProveedorMae {
  const p = new ProveedorMae({
    ...extra,
    kb: extra.kb ?? kb,
    conectar: async () => {
      await sinRed;
      const apuntar = (ws: WebSocket) => {
        sockets.set(editor, [...(sockets.get(editor) ?? []), ws]);
      };
      return conectarPorC({
        puerto: pasarela.puerto,
        fuente: fuenteDe(editor),
        alAbrir: apuntar,
      });
    },
    espera: () => 100,
  });
  proveedores.push(p);
  porEditor.set(editor, [...(porEditor.get(editor) ?? []), p]);
  return p;
}

/** Una pestaña: CodeMirror con collab, contra el nodo del SharedWorker de su navegador. */
class Pestaña {
  estado: EditorState;
  private readonly nodo: NodoCompartido;
  constructor(nodo: NodoCompartido, id: string) {
    this.nodo = nodo;
    this.estado = EditorState.create({
      doc: nodo.autoridad.texto,
      extensions: [
        collab({ startVersion: nodo.autoridad.version, clientID: id }),
        EditorState.lineSeparator.of("\n"),
      ],
    });
  }
  escribir(pos: number, texto: string) {
    const p = Math.min(pos, this.estado.doc.length);
    this.estado = this.estado.update({ changes: { from: p, insert: texto } }).state;
  }
  sincronizar() {
    const enviables = sendableUpdates(this.estado);
    if (enviables.length > 0) this.nodo.empujar(getSyncedVersion(this.estado), enviables);
    this.estado = receiveUpdates(
      this.estado,
      this.nodo.autoridad.desde(getSyncedVersion(this.estado)),
    ).state;
  }
  get texto() {
    return this.estado.doc.sliceString(0, this.estado.doc.length, "\n");
  }
}

async function hasta(cond: () => boolean | Promise<boolean>, ms = 15_000): Promise<void> {
  const fin = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > fin) throw new Error("no llegó a tiempo");
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** Una sesión nueva por /ws, directa (sin proveedor ni pasarela), y su session/hello. */
async function sesionC(editor: Editor): Promise<{ s: SesionWs; hola: Record<string, unknown> }> {
  const r = await pedirHttps("POST", "/ws/ticket", {
    Authorization: `Bearer ${await token(editor, "15m")}`,
    Origin: origenVite(),
  });
  expect(r.estado).toBe(200);
  const ticket = String((JSON.parse(r.cuerpo) as Record<string, unknown>)["ticket"]);
  const a = await abrirWs("/ws", ["mae.v1", `mae.ticket.${ticket}`], { Origin: origenVite() });
  if (!a.abierto) throw new Error(`no abrió: ${String(a.respuesta.estado)}`);
  try {
    return { s: a.sesion, hola: await a.sesion.hasta((v) => v["method"] === "session/hello") };
  } catch (e) {
    a.sesion.cerrar();
    throw e;
  }
}

/** Lo que tiene el demonio, leído por una sesión nueva de editor-a. */
async function enElDemonio(nodo = "n1", deKb = kb): Promise<string> {
  return cuerpoDe(await docEnElDemonio(nodo, deKb));
}

async function docEnElDemonio(nodo: string, deKb = kb): Promise<Y.Doc> {
  const c = await abrirComo("editor-a");
  try {
    const r = (await c.pedir("kb/node_fetch", { kb_id: deKb, node_id: nodo })) as { state: string };
    const doc = new Y.Doc();
    aplicarBase64(doc, r.state);
    return doc;
  } finally {
    c.cerrar();
  }
}

/** El título que tiene el demonio. */
async function tituloEnElDemonio(nodo: string): Promise<string> {
  return leerCampos(await docEnElDemonio(nodo)).titulo;
}

beforeAll(async () => {
  pasarela = await arrancarPasarela({});
  await compartir(kb, [
    { id: "n1", titulo: "Uno", cuerpo: INICIAL, creado: "0" },
    { id: "n2", titulo: "Dos", cuerpo: "dos", creado: "0" },
    { id: "n3", titulo: "Tres", cuerpo: "tres", creado: "0" },
    { id: "n4", titulo: "Cuatro", cuerpo: "cuatro", creado: "0" },
    { id: "n5", titulo: "Cinco", cuerpo: "cinco", creado: "0" },
    { id: "n6", titulo: "Seis", cuerpo: "seis", creado: "0", etiquetas: ["común"] },
    { id: "n7", titulo: "Siete", cuerpo: "siete", creado: "0" },
    { id: "n8", titulo: "Ocho", cuerpo: "ocho", creado: "0" },
  ]);
});

/** Comparte la KB `id` (su dueña, editor-a) con esos nodos, y editor-b de editor. */
async function compartir(id: string, nodos: NodoSemilla[]): Promise<void> {
  const a = await abrirComo("editor-a");
  try {
    const cliente = idClienteKb(huellaEditor("editor-a"), 0n);
    const compartida = await a.pedir("kb/share", {
      kb_id: id,
      name: id,
      creator: "editor-a",
      collection_state: estadoBase64(docColeccion(id, "editor-a", nodos, cliente)),
      nodes: nodos.map((n) => ({ id: n.id, state: estadoBase64(docNodo(n, cliente)) })),
    });
    await comprobarSembrados(
      (m, p) => a.pedir(m, p),
      id,
      nodos.map((n) => n.id),
      compartida,
    );
    await a.pedir("kb/add_member", {
      kb_id: id,
      member: huellaEditor("editor-b"),
      role: "editor",
      label: "editor-b",
    });
  } finally {
    a.cerrar();
  }
}

afterAll(async () => {
  for (const p of proveedores) p.cerrar();
  await pasarela.cerrar();
});

describe("las ediciones firmadas (ADR-0017, enmienda del 2026-11-21), contra el demonio de verdad", () => {
  const WASM = readFileSync(
    new URL("../../vendor/mae-crypto/mae_crypto_wasm.wasm", import.meta.url),
  );
  /** La semilla de la clave de un editor del entorno (Ed25519, PKCS#8: sus 32 últimos bytes). */
  const semillaDe = (editor: Editor) => {
    const der = createPrivateKey(
      readFileSync(join(DIR_IDENTIDADES, `${editor}.key`), "utf8"),
    ).export({ format: "der", type: "pkcs8" });
    return Buffer.from(der.subarray(der.length - 32)).toString("base64");
  };
  const firmanteCon = (semilla: string) => {
    const m = instantiate(WASM);
    const k = m.importSeed(semilla);
    return {
      huella: k.fingerprint,
      firmar: (o: OperacionPorFirmar) =>
        m.signOp({
          key: k.key,
          kb_id: o.kb,
          node_id: o.nodo,
          base_sv: o.baseSv,
          epoch: o.epoca.toString(),
          update: o.update,
        }),
    };
  };
  const kbFirma = `firma-${randomBytes(4).toString("hex")}`;
  const escribirAlFinal = (n: NodoCompartido, texto: string) =>
    n.empujar(n.autoridad.version, [
      {
        changes: ChangeSet.of(
          { from: n.autoridad.longitud, insert: texto },
          n.autoridad.longitud,
          "\n",
        ),
        clientID: "t",
      },
    ]);

  beforeAll(async () => {
    await compartir(kbFirma, [
      { id: "f1", titulo: "Firmado", cuerpo: "uno", creado: "0" },
      { id: "f2", titulo: "Otra clave", cuerpo: "dos", creado: "0" },
    ]);
  });

  it("firmadas con la clave del editor: el demonio las verifica y las acepta", async () => {
    const f = firmanteCon(semillaDe("editor-b"));
    expect(f.huella).toBe(huellaEditor("editor-b"));
    let firmadas = 0;
    const p = proveedor("editor-b", {
      kb: kbFirma,
      firma: {
        debe: () => true,
        firmar: (o) => {
          firmadas++;
          return f.firmar(o);
        },
      },
    });
    const n = await p.abrirNodo("f1");
    escribirAlFinal(n, " firmado");
    await hasta(() => !n.hayPendiente);
    expect(n.bloqueado).toBeUndefined();
    expect(firmadas).toBeGreaterThan(0);
    expect(await enElDemonio("f1", kbFirma)).toBe("uno firmado");
  });

  it("firmadas con otra clave que la de la sesión: el demonio no las acepta, y solo ese nodo se para", async () => {
    const otra = firmanteCon(randomBytes(32).toString("base64"));
    const p = proveedor("editor-b", {
      kb: kbFirma,
      firma: { debe: () => true, firmar: otra.firmar },
    });
    const n = await p.abrirNodo("f2");
    escribirAlFinal(n, " ajeno");
    await hasta(() => n.bloqueado !== undefined);
    expect(await enElDemonio("f2", kbFirma)).toBe("dos");
  });
});

describe("el núcleo del editor contra el demonio de verdad", () => {
  let na: NodoCompartido;
  let nb: NodoCompartido;
  let pestañas: Pestaña[];

  it("cada proveedor abre el nodo con el identificador de su editor (la huella, por C la de session/hello; la época de la KB)", async () => {
    na = await proveedor("editor-a").abrirNodo("n1");
    nb = await proveedor("editor-b").abrirNodo("n1");
    expect(na.idCliente).toBe(idClienteKb(huellaEditor("editor-a"), 0n));
    expect(nb.idCliente).toBe(idClienteKb(huellaEditor("editor-b"), 0n));
    expect(na.autoridad.texto).toBe(INICIAL);
    pestañas = [new Pestaña(na, "a1"), new Pestaña(na, "a2"), new Pestaña(nb, "b1")];
  });

  it("dos editores y tres pestañas escribiendo a la vez convergen, y el demonio tiene ese texto", async () => {
    const trozos = ["x", "\r", "𝄞", "ñ", "\r\n", "- "];
    let semilla = 7;
    const azar = (n: number) => {
      semilla = (semilla * 1103515245 + 12345) % 2 ** 31;
      return semilla % n;
    };
    let escrito = 0;
    for (let ronda = 0; ronda < 30; ronda++) {
      const t = pestañas[azar(3)] as Pestaña;
      // Las posiciones, entre caracteres (como las de CodeMirror): nunca dentro de 𝄞.
      let pos = azar(t.texto.length + 1);
      const c = t.texto.charCodeAt(pos - 1);
      if (c >= 0xd800 && c <= 0xdbff) pos++;
      const trozo = trozos[azar(trozos.length)] ?? "x";
      t.escribir(pos, trozo);
      escrito += trozo.length;
      if (azar(3) === 0) (pestañas[azar(3)] as Pestaña).sincronizar();
      if (azar(5) === 0) await new Promise((r) => setTimeout(r, 10));
    }
    // Las pestañas se ponen al día después de leer el demonio (mientras se lee, puede llegar algo).
    await hasta(async () => {
      const demonio = await enElDemonio();
      for (const t of pestañas) t.sincronizar();
      return (
        na.autoridad.texto === nb.autoridad.texto &&
        !na.hayPendiente &&
        !nb.hayPendiente &&
        demonio === na.autoridad.texto &&
        pestañas.every((t) => t.texto === demonio)
      );
    });
    for (const t of pestañas) expect(t.texto).toBe(na.autoridad.texto);
    // Solo hubo inserciones: tiene que estar todo, ni una unidad de más ni de menos.
    expect(na.autoridad.texto.length).toBe(INICIAL.length + escrito);
    expect(na.bloqueado).toBeUndefined();
    expect(nb.bloqueado).toBeUndefined();
  });

  it("editor-b pierde la conexión, sigue escribiendo, y al volver todo converge", async () => {
    for (const ws of sockets.get("editor-b") ?? []) ws.terminate();
    const [a1, , b1] = pestañas as [Pestaña, Pestaña, Pestaña];
    b1.escribir(0, "[sin red\r] ");
    b1.sincronizar();
    a1.escribir(a1.texto.length, " [mientras]");
    a1.sincronizar();
    await hasta(async () => {
      const demonio = await enElDemonio();
      for (const t of pestañas) t.sincronizar();
      return (
        demonio.includes("[sin red\r] ") &&
        demonio.includes(" [mientras]") &&
        na.autoridad.texto === demonio &&
        nb.autoridad.texto === demonio &&
        pestañas.every((t) => t.texto === demonio)
      );
    });
    for (const t of pestañas) expect(t.texto).toBe(na.autoridad.texto);
    expect((sockets.get("editor-b") ?? []).length).toBeGreaterThan(1);
  });

  it("editor-c, autorizada en el demonio pero no miembro de la KB: abrir rechaza, y no reintenta", async () => {
    const p = proveedor("editor-c");
    await expect(p.abrirNodo("n1")).rejects.toThrow(/no es miembro/);
    expect(p.estado).toBe("bloqueado");
    await new Promise((r) => setTimeout(r, 300));
    expect((sockets.get("editor-c") ?? []).length).toBe(1);
  });

  it("kb/query.graph por la sesión: siempre de la KB de la sesión, nunca de la que pida la pestaña; a quien no es miembro, rechazado", async () => {
    // La lectura del grafo (vista-derecha.ts) pasa por la sesión del SharedWorker (proveedor.leer): el
    // kb_id lo pone el proveedor, el de su sesión. Pedir otra KB da la propia.
    const b = proveedor("editor-b");
    await b.abrirNodo("n1");
    const g = (await b.leer("kb/query.graph", { kb_id: kbTope })) as {
      kb_id: string;
      nodes: string[];
      edges: unknown[];
    };
    expect(g.kb_id).toBe(kb);
    expect(g.nodes).toContain("n1");
    expect(Array.isArray(g.edges)).toBe(true);
    // editor-c no es miembro: ni abre la KB ni lee su grafo.
    const c = proveedor("editor-c");
    await expect(c.abrirNodo("n1")).rejects.toThrow(/no es miembro/);
    await expect(c.leer("kb/query.graph", {})).rejects.toThrow();
  });

  it("kb/query.search por la sesión: solo la KB de la sesión, aunque la pestaña pida otra que también lo tiene; a quien no es miembro, rechazado", async () => {
    // El buscador de la columna izquierda (buscar.ts) lee por la sesión del SharedWorker: el kb_id lo
    // pone el proveedor. Otra KB de editor-b con una página que también coincide no debe salir.
    const kbBusca = `busca-${randomBytes(4).toString("hex")}`;
    await compartir(kbBusca, [
      { id: "x1", titulo: "Seis de la otra", cuerpo: "seis", creado: "0" },
    ]);
    const b = proveedor("editor-b");
    await b.abrirNodo("n1");
    const r = (await b.leer("kb/query.search", { kb_id: kbBusca, query: "seis" })) as {
      kb_id: string;
      results: { id: string; title: string; excerpt: string }[];
    };
    expect(r.kb_id).toBe(kb);
    expect(r.results.map((x) => x.id)).toContain("n6");
    expect(r.results.map((x) => x.id)).not.toContain("x1");
    // editor-c no es miembro: no busca en la KB.
    const c = proveedor("editor-c");
    await expect(c.abrirNodo("n1")).rejects.toThrow(/no es miembro/);
    await expect(c.leer("kb/query.search", { query: "seis" })).rejects.toThrow();
  });

  it("la dueña quita un nodo que editor-b tiene abierto: se para solo ese, con su texto; el otro sigue", async () => {
    cerrarDe("editor-b");
    const b = proveedor("editor-b");
    const n2 = await b.abrirNodo("n2");
    const n3 = await b.abrirNodo("n3");
    const a = await abrirComo("editor-a");
    try {
      await a.pedir("kb/collection_node_remove", { kb_id: kb, node_id: "n2" });
    } finally {
      a.cerrar();
    }
    await hasta(() => n2.bloqueado?.motivo === "retirado");
    expect(n2.autoridad.texto).toBe("dos");
    // El otro nodo sigue escribiendo y llega al demonio.
    const t3 = new Pestaña(n3, "b3");
    t3.escribir(0, "sigue: ");
    t3.sincronizar();
    await hasta(async () => {
      const c = await abrirComo("editor-a");
      try {
        const r = (await c.pedir("kb/node_fetch", { kb_id: kb, node_id: "n3" })) as {
          state: string;
        };
        const doc = new Y.Doc();
        aplicarBase64(doc, r.state);
        return cuerpoDe(doc) === "sigue: tres";
      } finally {
        c.cerrar();
      }
    });
    // El demonio aplica antes de contestar: en línea, cuando llega su respuesta.
    await hasta(() => b.estado === "en-linea");
  });

  it("editor-b pasa a lectora y vuelve a editora: lee mientras tanto, y escribe con la época nueva (la valla la acepta)", async () => {
    cerrarDe("editor-b");
    const b = proveedor("editor-b");
    const n3 = await b.abrirNodo("n3");
    const rol = async (role: string) => {
      const a = await abrirComo("editor-a");
      try {
        await a.pedir("kb/add_member", {
          kb_id: kb,
          member: huellaEditor("editor-b"),
          role,
          label: "editor-b",
        });
      } finally {
        a.cerrar();
      }
    };
    const idAntes = n3.idCliente;
    await rol("viewer");
    await hasta(() => n3.soloLectura);
    await rol("editor");
    await hasta(() => !n3.soloLectura && n3.idCliente !== idAntes);
    const t = new Pestaña(n3, "b3x");
    t.escribir(0, "época nueva: ");
    t.sincronizar();
    await hasta(async () => {
      const c = await abrirComo("editor-a");
      try {
        const r = (await c.pedir("kb/node_fetch", { kb_id: kb, node_id: "n3" })) as {
          state: string;
        };
        const doc = new Y.Doc();
        aplicarBase64(doc, r.state);
        return cuerpoDe(doc).startsWith("época nueva: ");
      } finally {
        c.cerrar();
      }
    });
    expect(n3.bloqueado).toBeUndefined();
    // El demonio aplica antes de contestar: en línea, cuando llega su respuesta.
    await hasta(() => b.estado === "en-linea");
  });

  it("editor-b escribe sin conexión y su rol cambia mientras: al volver, lo no enviado pasa la valla con la época nueva", async () => {
    cerrarDe("editor-b");
    const b = proveedor("editor-b");
    const n3 = await b.abrirNodo("n3");
    const na3 = await proveedor("editor-a").abrirNodo("n3");
    const idAntes = n3.idCliente;
    // Sin red: editor-b no puede volver hasta que se diga.
    let volver: () => void = () => undefined;
    sinRed = new Promise((r) => (volver = r));
    try {
      for (const ws of sockets.get("editor-b") ?? []) ws.terminate();
      await hasta(() => b.estado === "sin-conexion");
      const tb = new Pestaña(n3, "b3e5");
      tb.escribir(tb.texto.length, " [sin red, otra época]");
      tb.sincronizar();
      // Mientras, la dueña cambia su rol (dos épocas nuevas) y escribe en el mismo nodo.
      for (const role of ["viewer", "editor"]) {
        const a = await abrirComo("editor-a");
        try {
          await a.pedir("kb/add_member", {
            kb_id: kb,
            member: huellaEditor("editor-b"),
            role,
            label: "editor-b",
          });
        } finally {
          a.cerrar();
        }
      }
      const ta = new Pestaña(na3, "a3e5");
      ta.escribir(0, "[la dueña] ");
      ta.sincronizar();
      await hasta(async () => (await enElDemonio("n3")).startsWith("[la dueña] "));
    } finally {
      sinRed = undefined;
      volver();
    }
    await hasta(async () => {
      const d = await enElDemonio("n3");
      return (
        d.startsWith("[la dueña] ") &&
        d.endsWith(" [sin red, otra época]") &&
        n3.autoridad.texto === d &&
        na3.autoridad.texto === d
      );
    });
    expect(n3.bloqueado).toBeUndefined();
    expect(n3.idCliente).not.toBe(idAntes);
    // El demonio aplica antes de contestar: sin nada pendiente y en línea, cuando llega su respuesta.
    await hasta(() => !n3.hayPendiente && b.estado === "en-linea");
  });

  it("la presencia va de un editor al otro por el demonio, con la etiqueta de verdad, y sync_update sigue llegando", async () => {
    cerrarDe("editor-a");
    cerrarDe("editor-b");
    const a = proveedor("editor-a");
    const b = proveedor("editor-b");
    const na = await a.abrirNodo("n1");
    const nb = await b.abrirNodo("n1");
    const enA: { nodo: string; p: PresenciaMae }[] = [];
    const enB: unknown[] = [];
    a.alPresencia((nodo, p) => enA.push({ nodo, p }));
    b.alPresencia((nodo, p) => enB.push({ nodo, p }));
    b.enviarPresencia("n1", "me-lo-invento", { fila: 1, columna: 3 }, [
      { fila: 1, columna: 0 },
      { fila: 1, columna: 3 },
    ]);
    await hasta(() => enA.length > 0);
    // La etiqueta de la identidad (la del miembro con el principal que sella MAE), no el nombre que
    // diga el cliente.
    expect(enA[0]).toMatchObject({
      nodo: "n1",
      p: {
        nombre: "editor-b",
        cursor: { fila: 1, columna: 3 },
        seleccion: [
          { fila: 1, columna: 0 },
          { fila: 1, columna: 3 },
        ],
      },
    });
    // Nunca de vuelta a quien la manda.
    expect(enB).toEqual([]);
    // Pedir awareness_update no quitó sync_update: lo que escribe B le llega a A.
    const t = new Pestaña(nb, "b-presencia");
    t.escribir(0, "[con presencia] ");
    t.sincronizar();
    await hasta(() => na.autoridad.texto.startsWith("[con presencia] "));
  });

  it("sin el tope del editor, el del demonio (10 MB) para el nodo con quota_exceeded, y no se reenvía (ADR-109 D6)", async () => {
    cerrarDe("editor-a");
    cerrarDe("editor-b");
    await compartir(kbTope, [{ id: "n1", titulo: "Uno", cuerpo: INICIAL, creado: "0" }]);
    const b = proveedor("editor-b", { topeCuerpoNodo: 0, kb: kbTope });
    const nodo = await b.abrirNodo("n1");
    // Tres trozos de 3,6 MB (cada uno cabe en un cambio de MAE): el tercero pasaría de 10 MB.
    const trozo = "x".repeat(3_600_000);
    for (let i = 0; i < 3; i++) {
      const largo = nodo.autoridad.longitud;
      nodo.empujar(nodo.autoridad.version, [
        { changes: ChangeSet.of({ from: largo, insert: trozo }, largo, "\n"), clientID: "tope" },
      ]);
    }
    await hasta(() => nodo.bloqueado !== undefined, 60_000);
    expect(nodo.bloqueado?.motivo).toBe("rechazado");
    expect(nodo.bloqueado?.message).toMatch(/tope de 10485760 bytes/);
    const enMae = await enElDemonio("n1", kbTope);
    expect(enMae.length).toBeGreaterThanOrEqual(7_200_000);
    expect(new TextEncoder().encode(enMae).length).toBeLessThanOrEqual(10_485_760);
    cerrarDe("editor-b");
  });

  // Los cambios van en partes que caben en una trama y el nodo llega casi a los 10 MB: en base64, la
  // respuesta de kb/join pasa de 10 MiB. En el tope de salida de mae-daemon (el limits.max_outbound_bytes de
  // session/hello) cabe un nodo en el de MAE, en base64 y con su sobre.
  it("kb/join de una KB con un nodo en su tope (el de la prueba anterior) contesta por C: su id, un resultado con el nodo entero y ningún error, en una respuesta de más de 10 MiB", async () => {
    const { s } = await sesionC("editor-a");
    try {
      s.enviar({ jsonrpc: "2.0", id: 1, method: "kb/join", params: { kb_id: kbTope } });
      const r = await s.hasta((v) => v["id"] === 1, 30_000);
      expect(r["error"]).toBeUndefined();
      expect(new TextEncoder().encode(JSON.stringify(r)).length).toBeGreaterThan(10 * 1024 * 1024);
      const nodos = (r["result"] as { nodes?: { id: string; state: string }[] }).nodes ?? [];
      const n1 = nodos.find((n) => n.id === "n1");
      if (!n1) throw new Error("kb/join sin el nodo n1");
      const doc = new Y.Doc();
      aplicarBase64(doc, n1.state);
      expect(cuerpoDe(doc)).toBe(await enElDemonio("n1", kbTope));
    } finally {
      s.cerrar();
    }
  });

  // El tope de salida es del WebSocket de MAE (session/hello, limits.max_outbound_bytes). kb/join
  // lleva el estado de cada nodo en base64 (×4/3): con dos nodos de CUERPO bytes, la respuesta pasa de
  // 2 × 4/3 × CUERPO. Con 7 MB por nodo son unos 18,7 MB, más que los 15 029 592 bytes del
  // tope de omisión (un nodo en los 10 MB de MAE, en base64, y 1 MiB de sobre), y aun así cada nodo,
  // solo, cabe en una respuesta y en el tope de un nodo. Cada nodo se escribe en dos cambios de 3,5 MB
  // (como en la prueba del tope, cada uno cabe en un cambio de MAE). Sin pedir páginas (un cliente de
  // antes, ADR-022 de MAE, enmienda 1), todo va en una respuesta, que no cabe.
  it("kb/join sin páginas de una KB cuyos nodos suman más que max_outbound_bytes cierra el WebSocket con 1011 y response_too_large, y sin respuesta", async () => {
    const CUERPO = 7_000_000;
    await compartir(kbSuma, [
      { id: "n1", titulo: "Uno", cuerpo: "", creado: "0" },
      { id: "n2", titulo: "Dos", cuerpo: "", creado: "0" },
    ]);
    const b = proveedor("editor-b", { topeCuerpoNodo: 0, kb: kbSuma });
    const nodos = [await b.abrirNodo("n1"), await b.abrirNodo("n2")];
    const trozo = "x".repeat(CUERPO / 2);
    for (const nodo of nodos) {
      for (let i = 0; i < 2; i++) {
        const largo = nodo.autoridad.longitud;
        nodo.empujar(nodo.autoridad.version, [
          {
            changes: ChangeSet.of({ from: largo, insert: trozo }, largo, "\n"),
            clientID: "suma",
          },
        ]);
      }
    }
    await hasta(() => nodos.every((n) => !n.hayPendiente || n.bloqueado !== undefined), 120_000);
    for (const n of nodos) expect(n.bloqueado).toBeUndefined();
    cerrarDe("editor-b");
    for (const n of ["n1", "n2"]) expect((await enElDemonio(n, kbSuma)).length).toBe(CUERPO);

    const { s, hola } = await sesionC("editor-a");
    try {
      const tope = (hola["params"] as { limits: { max_outbound_bytes: number } }).limits
        .max_outbound_bytes;
      // Que los tamaños sigan diciendo lo de arriba si MAE cambia su tope.
      expect(2 * Math.ceil(CUERPO / 3) * 4).toBeGreaterThan(tope);
      expect(Math.ceil(CUERPO / 3) * 4 + 1024 * 1024).toBeLessThanOrEqual(tope);
      s.enviar({ jsonrpc: "2.0", id: 1, method: "kb/join", params: { kb_id: kbSuma } });
      expect(await s.cierre(60_000)).toEqual({ codigo: 1011, motivo: "response_too_large" });
      expect(s.tomar((v) => v["id"] === 1)).toBeUndefined();
    } finally {
      s.cerrar();
    }
  }, 180_000);

  // La misma KB, por páginas (ADR-022 de MAE, enmienda 1): el demonio llena cada respuesta hasta
  // su tope de salida, con al menos un nodo, y pone next_after (el último nodo servido) si quedan. Con
  // dos nodos de 7 MB (unos 9,3 MB cada uno en base64) caben de uno en uno: dos páginas, ninguna por
  // encima del tope, sin cierre, y next_after solo en la primera.
  it("kb/join por páginas de esa KB contesta por C: varias respuestas, cada una dentro de max_outbound_bytes, con todos los nodos una vez y next_after en todas menos la última", async () => {
    const { s, hola } = await sesionC("editor-a");
    try {
      const tope = (hola["params"] as { limits: { max_outbound_bytes: number } }).limits
        .max_outbound_bytes;
      const servidos: string[] = [];
      const siguientes: (string | undefined)[] = [];
      let after: string | undefined;
      for (let id = 1; id <= 10; id++) {
        s.enviar({
          jsonrpc: "2.0",
          id,
          method: "kb/join",
          params: { kb_id: kbSuma, paged: true, ...(after === undefined ? {} : { after }) },
        });
        const r = await s.hasta((v) => v["id"] === id, 60_000);
        expect(r["error"]).toBeUndefined();
        expect(new TextEncoder().encode(JSON.stringify(r)).length).toBeLessThanOrEqual(tope);
        const res = r["result"] as { nodes: { id: string }[]; next_after?: unknown };
        servidos.push(...res.nodes.map((n) => n.id));
        after = typeof res.next_after === "string" ? res.next_after : undefined;
        siguientes.push(after);
        if (after === undefined) break;
      }
      expect(servidos).toEqual(["n1", "n2"]);
      expect(siguientes).toEqual(["n1", undefined]);
    } finally {
      s.cerrar();
    }
  }, 120_000);

  // Lo que hace el editor con esa KB (la de las pruebas anteriores): la une por páginas, por una sola
  // conexión, y abre sus nodos de 7 MB; el proveedor de otra KB de la misma identidad, abierto antes y
  // durante, no se entera, y sigue escribiendo.
  it("el proveedor de una KB más grande que max_outbound_bytes la une por páginas y abre sus nodos, sin volver a conectar; el de otra KB sigue en línea y escribe", async () => {
    cerrarDe("editor-a");
    cerrarDe("editor-b");
    // La otra KB, suya: lo que escribe no toca los nodos de las demás pruebas.
    const kbOtra = `junto-${randomBytes(4).toString("hex")}`;
    await compartir(kbOtra, [{ id: "n1", titulo: "Uno", cuerpo: "uno", creado: "0" }]);
    const otra = proveedor("editor-a", { kb: kbOtra });
    const nOtra = await otra.abrirNodo("n1");
    expect(otra.estado).toBe("en-linea");
    // Desde aquí, todo lo que le pase (el oyente recibe ya el estado de ahora).
    const estadosOtra: string[] = [];
    otra.alCambiarEstado((e) => estadosOtra.push(e));

    let conexiones = 0;
    const grande = new ProveedorMae({
      kb: kbSuma,
      conectar: () => {
        conexiones++;
        return conectarPorC({ puerto: pasarela.puerto, fuente: fuenteDe("editor-a") });
      },
      espera: () => 100,
      // Cada página, unos 9,3 MB por el WebSocket: más plazo que el de omisión, por si la máquina va
      // cargada.
      plazoMs: 60_000,
    });
    proveedores.push(grande);
    const estados: string[] = [];
    grande.alCambiarEstado((e) => estados.push(e));
    const n1 = await grande.abrirNodo("n1");
    const n2 = await grande.abrirNodo("n2");
    expect(grande.estado).toBe("en-linea");
    expect(n1.autoridad.longitud).toBe(7_000_000);
    expect(n2.autoridad.longitud).toBe(7_000_000);
    expect(n1.bloqueado).toBeUndefined();
    // Con 100 ms de espera, un bucle habría vuelto a conectar (y a unirse) varias veces en 3 s.
    await new Promise((r) => setTimeout(r, 3000));
    expect(conexiones).toBe(1);
    expect(estados).not.toContain("sin-conexion");
    expect(estados).not.toContain("bloqueado");

    // La otra KB: ni un corte en todo esto, y lo que escribe llega.
    const t = new Pestaña(nOtra, "otra-kb");
    t.escribir(0, "[otra KB] ");
    t.sincronizar();
    await hasta(async () => (await enElDemonio("n1", kbOtra)) === "[otra KB] uno");
    // El texto llega al demonio un poco antes que su acuse al cliente: se espera a «en-linea» en vez
    // de exigirlo en el acto (lo que importa es que no haya habido ningún corte, abajo).
    await hasta(() => otra.estado === "en-linea");
    // (Escribir pasa por «sincronizando»: es la misma conexión.)
    expect(estadosOtra.filter((e) => e !== "en-linea" && e !== "sincronizando")).toEqual([]);
    expect(nOtra.bloqueado).toBeUndefined();
    grande.cerrar();
  }, 180_000);

  it("dos editores cambian el título a la vez: el demonio lo acepta (ningún invalid_field), convergen y el cuerpo no cambia", async () => {
    cerrarDe("editor-a");
    cerrarDe("editor-b");
    const pa = proveedor("editor-a");
    const pb = proveedor("editor-b");
    const a4 = await pa.abrirNodo("n4");
    const b4 = await pb.abrirNodo("n4");
    a4.ponerTitulo("Cuatro", "Cuatro y medio");
    b4.ponerTitulo("Cuatro", "El cuatro");
    await hasta(async () => {
      const t = await tituloEnElDemonio("n4");
      return (
        a4.campos.titulo === t && b4.campos.titulo === t && !a4.hayPendiente && !b4.hayPendiente
      );
    });
    const t = await tituloEnElDemonio("n4");
    // Letra a letra: lo de los dos queda.
    expect(t).toContain(" y medio");
    expect(t.startsWith("El ")).toBe(true);
    // Un rechazo del demonio (invalid_field) pararía el nodo.
    expect(a4.bloqueado).toBeUndefined();
    expect(b4.bloqueado).toBeUndefined();
    expect(await enElDemonio("n4")).toBe("cuatro");
    // Y el demonio da ese título en kb/query.list (lo que lee el índice).
    const c = await abrirComo("editor-b");
    try {
      const l = (await c.pedir("kb/query.list", { kb_id: kb, limit: 100 })) as {
        nodes: { id: string; title?: string }[];
      };
      expect(l.nodes.find((n) => n.id === "n4")?.title).toBe(t);
    } finally {
      c.cerrar();
    }
  });

  it("editor-b cambia el título sin conexión y su rol cambia mientras: al volver, pasa la valla con la época nueva, sin pisar el de la dueña", async () => {
    cerrarDe("editor-a");
    cerrarDe("editor-b");
    const b = proveedor("editor-b");
    const n5 = await b.abrirNodo("n5");
    const na5 = await proveedor("editor-a").abrirNodo("n5");
    const idAntes = n5.idCliente;
    let volver: () => void = () => undefined;
    sinRed = new Promise((r) => (volver = r));
    try {
      for (const ws of sockets.get("editor-b") ?? []) ws.terminate();
      await hasta(() => b.estado === "sin-conexion");
      n5.ponerTitulo("Cinco", "Cinco [sin red]");
      for (const role of ["viewer", "editor"]) {
        const a = await abrirComo("editor-a");
        try {
          await a.pedir("kb/add_member", {
            kb_id: kb,
            member: huellaEditor("editor-b"),
            role,
            label: "editor-b",
          });
        } finally {
          a.cerrar();
        }
      }
      na5.ponerTitulo("Cinco", "[dueña] Cinco");
      await hasta(async () => (await tituloEnElDemonio("n5")) === "[dueña] Cinco");
    } finally {
      sinRed = undefined;
      volver();
    }
    await hasta(async () => {
      const t = await tituloEnElDemonio("n5");
      return t === "[dueña] Cinco [sin red]" && n5.campos.titulo === t && na5.campos.titulo === t;
    });
    expect(n5.bloqueado).toBeUndefined();
    expect(n5.idCliente).not.toBe(idAntes);
    await hasta(() => !n5.hayPendiente && b.estado === "en-linea");
  });

  it("dos editores ponen y quitan etiquetas y alias a la vez: el demonio lo acepta (ningún invalid_field) y convergen como conjuntos", async () => {
    cerrarDe("editor-a");
    cerrarDe("editor-b");
    const a6 = await proveedor("editor-a").abrirNodo("n6");
    const b6 = await proveedor("editor-b").abrirNodo("n6");
    a6.cambiarConjunto("etiquetas", "poner", "de-a");
    a6.cambiarConjunto("etiquetas", "poner", "las-dos");
    b6.cambiarConjunto("etiquetas", "poner", "las-dos");
    b6.cambiarConjunto("etiquetas", "quitar", "común");
    b6.cambiarConjunto("alias", "poner", "El seis");
    await hasta(async () => {
      const c = leerCampos(await docEnElDemonio("n6"));
      return (
        JSON.stringify(a6.campos) === JSON.stringify(c) &&
        JSON.stringify(b6.campos) === JSON.stringify(c) &&
        !a6.hayPendiente &&
        !b6.hayPendiente
      );
    });
    const c = leerCampos(await docEnElDemonio("n6"));
    expect([...c.etiquetas].sort()).toEqual(["de-a", "las-dos"]);
    expect(c.alias).toEqual(["El seis"]);
    expect(a6.bloqueado).toBeUndefined();
    expect(b6.bloqueado).toBeUndefined();
    expect(await enElDemonio("n6")).toBe("seis");
  });

  it("dos editores ponen, cambian y quitan propiedades: el demonio lo acepta (ningún invalid_field), las claves en minúsculas, quitar borra la clave, y convergen", async () => {
    cerrarDe("editor-a");
    cerrarDe("editor-b");
    const a8 = await proveedor("editor-a").abrirNodo("n8");
    const b8 = await proveedor("editor-b").abrirNodo("n8");
    const props = async () =>
      ((await docEnElDemonio("n8")).getMap("node").get("props") as Y.Map<unknown>).toJSON();
    a8.ponerPropiedad("Color", " rojo ");
    a8.ponerPropiedad("CUSTOM_ID", "ocho");
    b8.ponerPropiedad("color", "azul");
    await hasta(async () => {
      const p = await props();
      return (
        p["custom_id"] === "ocho" &&
        typeof p["color"] === "string" &&
        JSON.stringify(a8.campos.propiedades) === JSON.stringify(b8.campos.propiedades) &&
        !a8.hayPendiente &&
        !b8.hayPendiente
      );
    });
    expect(["rojo", "azul"]).toContain((await props())["color"]);
    b8.ponerPropiedad("custom_id", null);
    await hasta(async () => {
      const p = await props();
      return !("custom_id" in p) && a8.campos.propiedades.length === 1 && !b8.hayPendiente;
    });
    expect(Object.keys(await props())).toEqual(["color"]);
    expect(() => {
      a8.ponerPropiedad("ID", "otro");
    }).toThrow(CampoInvalido);
    expect(a8.bloqueado).toBeUndefined();
    expect(b8.bloqueado).toBeUndefined();
    expect(await enElDemonio("n8")).toBe("ocho");
  });

  it("dos editores ponen y quitan el TODO y la prioridad: el demonio lo acepta (ningún invalid_field), quitar borra la clave, y convergen", async () => {
    cerrarDe("editor-a");
    cerrarDe("editor-b");
    const a7 = await proveedor("editor-a").abrirNodo("n7");
    const b7 = await proveedor("editor-b").abrirNodo("n7");
    a7.ponerMarca("todo", "TODO");
    a7.ponerMarca("prioridad", "A");
    b7.ponerMarca("todo", "DONE");
    await hasta(async () => {
      const d = await docEnElDemonio("n7");
      const c = leerCampos(d);
      return (
        c.prioridad === "A" &&
        c.todo !== null &&
        // Que b7 vea la prioridad antes de quitarla (si su DONE gana, el TODO convergería sin ella, y
        // quitar lo que no ve no escribe nada).
        a7.campos.prioridad === "A" &&
        b7.campos.prioridad === "A" &&
        a7.campos.todo === c.todo &&
        b7.campos.todo === c.todo &&
        !a7.hayPendiente &&
        !b7.hayPendiente
      );
    });
    b7.ponerMarca("prioridad", null);
    await hasta(async () => {
      const d = await docEnElDemonio("n7");
      return !d.getMap("node").has("prio") && a7.campos.prioridad === null && !b7.hayPendiente;
    });
    expect(a7.bloqueado).toBeUndefined();
    expect(b7.bloqueado).toBeUndefined();
    expect(await enElDemonio("n7")).toBe("siete");
  });
});
