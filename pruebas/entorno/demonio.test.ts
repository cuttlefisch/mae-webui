// SPDX-License-Identifier: GPL-3.0-or-later
// Pruebas contra el entorno de desarrollo en marcha (scripts/entorno.sh arrancar): el demonio de
// verdad, en el commit fijado, en modo key con mTLS. Se corren con `npm run test:entorno`. Cada
// ejecución crea su propia KB, de editor-a, con editor-b de editor.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  ConexionDemonio,
  ErrorDemonio,
  HuellaDemonioDistinta,
} from "../../src/demonio/conexion.ts";
import { crearIdentidad } from "../../src/demonio/identidad.ts";
import {
  aplicarBase64,
  cuerpoDe,
  docColeccion,
  docNodo,
  estadoBase64,
  idClienteKb,
} from "../../src/demonio/kb.ts";
import {
  abrirComo,
  EDITORES,
  huellaDemonio,
  huellaEditor,
  puertoDemonio,
} from "../../desarrollo/entorno.ts";

const kb = `prueba-${randomBytes(4).toString("hex")}`;
const abiertas: ConexionDemonio[] = [];
async function como(editor: (typeof EDITORES)[number]): Promise<ConexionDemonio> {
  const c = await abrirComo(editor);
  abiertas.push(c);
  return c;
}
afterAll(() => {
  for (const c of abiertas) c.cerrar();
});

/**
 * Una réplica local de un nodo, que edita con el identificador que MAE exige al editor. El
 * identificador se pone *después* de cargar el estado: si el estado trae operaciones de ese mismo
 * identificador (las de antes del editor), Yjs cree que otro cliente lo usa y lo cambia por uno
 * al azar, que la valla de época rechaza.
 */
async function replica(c: ConexionDemonio, editor: (typeof EDITORES)[number], nodo: string) {
  const r = (await c.pedir("kb/node_fetch", { kb_id: kb, node_id: nodo })) as { state: string };
  const doc = new Y.Doc();
  aplicarBase64(doc, r.state);
  doc.clientID = idClienteKb(huellaEditor(editor), 0n);
  return doc;
}

/** Inserta en el cuerpo y devuelve el cambio (v1, base64). */
function insertar(doc: Y.Doc, pos: number, texto: string): string {
  const antes = Y.encodeStateVector(doc);
  (doc.getMap("node").get("body") as Y.Text).insert(pos, texto);
  return Buffer.from(Y.encodeStateAsUpdate(doc, antes)).toString("base64");
}

/** Aplica a `doc` cada actualización que llegue de otros para `nodo`. */
function escuchar(c: ConexionDemonio, nodo: string, doc: Y.Doc): void {
  c.alRecibir((m) => {
    type Params = { event?: { type?: string; data?: Record<string, unknown> } } | undefined;
    const datos = (m["params"] as Params)?.event;
    if (datos?.type !== "sync_update") return;
    if (datos.data?.["buffer_name"] !== `kbn:${kb}:${nodo}`) return;
    aplicarBase64(doc, String(datos.data["update_base64"]));
  });
}

async function hasta(cond: () => boolean, ms = 3000): Promise<void> {
  const fin = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > fin) throw new Error("no llegó a tiempo");
    await new Promise((r) => setTimeout(r, 20));
  }
}

beforeAll(async () => {
  const a = await como("editor-a");
  const id = idClienteKb(huellaEditor("editor-a"), 0n);
  const nodos = [
    { id: "n1", titulo: "Uno", cuerpo: "* Uno\nTexto 𝄞 ñ\n", creado: "0" },
    { id: "n2", titulo: "Dos", cuerpo: "Dos\r\n", creado: "0" },
  ];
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
});

describe("el demonio del entorno (key + mTLS)", () => {
  it("cada editor autorizado entra; una clave no autorizada, no", async () => {
    for (const e of EDITORES) await expect((await como(e)).pedir("$/ping")).resolves.toBe("pong");
    const intruso = crearIdentidad("intruso");
    const c = await ConexionDemonio.abrir({
      host: "127.0.0.1",
      puerto: puertoDemonio(),
      clave: intruso.clave,
      certificado: intruso.certificado,
      huellaDemonio: huellaDemonio(),
    }).catch((e: unknown) => e);
    // El saludo TLS 1.3 puede darse por bueno antes de que el demonio rechace el certificado: el
    // rechazo llega con la primera petición. En los dos casos tiene que ser una alerta TLS del
    // demonio, no un fallo local (un certificado mal hecho, el puerto cerrado).
    const error =
      c instanceof ConexionDemonio ? await c.pedir("$/ping").catch((e: unknown) => e) : c;
    expect((error as NodeJS.ErrnoException).code).toMatch(/^ERR_SSL_TLSV1_ALERT_/);
  });

  it("con otra huella fijada para el demonio, no se conecta (aunque la clave del editor valga)", async () => {
    const propia = await como("editor-a");
    propia.cerrar();
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { DIR_IDENTIDADES } = await import("../../desarrollo/entorno.ts");
    await expect(
      ConexionDemonio.abrir({
        host: "127.0.0.1",
        puerto: puertoDemonio(),
        clave: readFileSync(join(DIR_IDENTIDADES, "editor-a.key"), "utf8"),
        certificado: readFileSync(join(DIR_IDENTIDADES, "editor-a.crt"), "utf8"),
        huellaDemonio: crearIdentidad("otro").huella,
      }),
    ).rejects.toBeInstanceOf(HuellaDemonioDistinta);
  });

  it("Yjs cambia el identificador si carga operaciones suyas después de fijarlo", async () => {
    const a = await como("editor-a");
    const r = (await a.pedir("kb/node_fetch", { kb_id: kb, node_id: "n1" })) as { state: string };
    const id = idClienteKb(huellaEditor("editor-a"), 0n);
    const antes = new Y.Doc();
    antes.clientID = id;
    aplicarBase64(antes, r.state);
    expect(antes.clientID).not.toBe(id);
    const despues = new Y.Doc();
    aplicarBase64(despues, r.state);
    despues.clientID = id;
    insertar(despues, 0, "z");
    expect(despues.clientID).toBe(id);
  });

  it("la KB es de editor-a, por su huella, y editor-b es editor en la época 0", async () => {
    const b = await como("editor-b");
    const r = (await b.pedir("kb/join", { kb_id: kb })) as {
      nodes: { id: string }[];
      collection_state: string;
    };
    expect(r.nodes.map((n) => n.id).sort()).toEqual(["n1", "n2"]);
    const col = new Y.Doc();
    aplicarBase64(col, r.collection_state);
    const raiz = col.getMap("collection");
    expect(raiz.get("owner")).toBe(huellaEditor("editor-a"));
    const roles = (raiz.get("member_roles") as Y.Map<unknown>).toJSON() as Record<
      string,
      { role: string; epoch: string }
    >;
    expect(roles[huellaEditor("editor-b")]).toMatchObject({ role: "editor", epoch: "0" });
    expect(roles[huellaEditor("editor-a")]).toMatchObject({ role: "owner", epoch: "0" });
  });

  it("editor-c, autorizado pero no miembro, ni lee ni escribe", async () => {
    const c = await como("editor-c");
    await expect(c.pedir("kb/node_fetch", { kb_id: kb, node_id: "n1" })).rejects.toThrow(
      /not a member/,
    );
    const doc = docNodo({ id: "n1", titulo: "", cuerpo: "", creado: "0" });
    await expect(
      c.pedir("kb/node_update", { kb_id: kb, node_id: "n1", update: estadoBase64(doc) }),
    ).rejects.toThrow(/not a member/);
  });

  it("una edición con otro identificador de cliente no pasa la valla de época", async () => {
    const a = await como("editor-a");
    const doc = await replica(a, "editor-a", "n1");
    doc.clientID = idClienteKb(huellaEditor("editor-a"), 1n);
    await expect(
      a.pedir("kb/node_update", { kb_id: kb, node_id: "n1", update: insertar(doc, 0, "X") }),
    ).rejects.toThrow(/rebase required/);
  });

  it("dos editores a la vez en el mismo nodo convergen, y el demonio tiene ese texto", async () => {
    const a = await como("editor-a");
    const b = await como("editor-b");
    // Como un cliente de verdad: kb/join suscribe la sesión a los cambios de la KB (sync_update).
    await a.pedir("kb/join", { kb_id: kb });
    await b.pedir("kb/join", { kb_id: kb });
    const da = await replica(a, "editor-a", "n2");
    const db = await replica(b, "editor-b", "n2");
    escuchar(a, "n2", da);
    escuchar(b, "n2", db);
    // Cada uno escribe sobre el mismo estado, sin ver al otro, y los dos envían a la vez.
    const [ua, ub] = [insertar(da, 0, "a𝄞 "), insertar(db, 3, " ñb")];
    await Promise.all([
      a.pedir("kb/node_update", { kb_id: kb, node_id: "n2", update: ua }),
      b.pedir("kb/node_update", { kb_id: kb, node_id: "n2", update: ub }),
    ]);
    await hasta(() => cuerpoDe(da) === cuerpoDe(db));
    const servidor = await replica(await como("editor-a"), "editor-a", "n2");
    expect(cuerpoDe(servidor)).toBe(cuerpoDe(da));
    for (const t of ["a𝄞 ", " ñb", "\r\n"]) expect(cuerpoDe(servidor)).toContain(t);
  });

  it("un error del demonio llega como ErrorDemonio con su código", async () => {
    const a = await como("editor-a");
    const e = await a.pedir("kb/join", { kb_id: "no-existe-nunca" }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErrorDemonio);
    expect((e as ErrorDemonio).message).toMatch(/not found/);
  });

  it("kb/node_fetch suscribe al nodo, pero sin el tipo sync_update no llega nada", async () => {
    const a = await como("editor-a");
    const b = await como("editor-b");
    await a.pedir("kb/join", { kb_id: kb });
    const recibidos: string[] = [];
    b.alRecibir((m) => {
      const ev = (m["params"] as { event?: { type?: string } } | undefined)?.event;
      if (ev?.type) recibidos.push(ev.type);
    });
    const escribir = async (texto: string) => {
      const da = await replica(a, "editor-a", "n1");
      await a.pedir("kb/node_update", { kb_id: kb, node_id: "n1", update: insertar(da, 0, texto) });
      await new Promise((r) => setTimeout(r, 300));
    };
    await b.pedir("kb/node_fetch", { kb_id: kb, node_id: "n1" });
    await escribir("1");
    expect(recibidos).not.toContain("sync_update");
    // Con notifications/subscribe y sync_update, llega.
    await b.pedir("notifications/subscribe", { types: ["sync_update"] });
    await escribir("2");
    expect(recibidos).toContain("sync_update");
  });

  it("tras kb/join, un notifications/subscribe sin sync_update lo quita", async () => {
    // kb/join añade sync_update solo en el difusor, no en los tipos de la sesión; el siguiente
    // notifications/subscribe pone en el difusor los tipos de la sesión y sync_update se pierde.
    const a = await como("editor-a");
    const b = await como("editor-b");
    await a.pedir("kb/join", { kb_id: kb });
    await b.pedir("kb/join", { kb_id: kb });
    const recibidos: string[] = [];
    b.alRecibir((m) => {
      const ev = (m["params"] as { event?: { type?: string } } | undefined)?.event;
      if (ev?.type) recibidos.push(ev.type);
    });
    const escribir = async (texto: string) => {
      const da = await replica(a, "editor-a", "n1");
      await a.pedir("kb/node_update", { kb_id: kb, node_id: "n1", update: insertar(da, 0, texto) });
      await new Promise((r) => setTimeout(r, 300));
    };
    await escribir("4");
    expect(recibidos).toContain("sync_update");
    recibidos.length = 0;
    await b.pedir("notifications/subscribe", { types: ["awareness_update"] });
    await escribir("5");
    expect(recibidos).not.toContain("sync_update");
  });
});
