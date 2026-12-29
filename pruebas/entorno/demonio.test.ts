// SPDX-License-Identifier: GPL-3.0-or-later
// Pruebas contra el demonio de verdad, en el commit fijado, en modo key con mTLS: el de usar y tirar
// de `npm run test:entorno` (scripts/entorno.sh pruebas). Cada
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
import { listarKb } from "../../src/demonio/lista-kb.ts";
import {
  aplicarBase64,
  cuerpoDe,
  docColeccion,
  docNodo,
  estadoBase64,
  idClienteKb,
  comprobarSembrados,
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
  const compartida1 = await a.pedir("kb/share", {
    kb_id: kb,
    name: kb,
    creator: "editor-a",
    collection_state: estadoBase64(docColeccion(kb, "editor-a", nodos, id)),
    nodes: nodos.map((n) => ({ id: n.id, state: estadoBase64(docNodo(n, id)) })),
  });
  await comprobarSembrados(
    (m, p) => a.pedir(m, p),
    kb,
    nodos.map((n) => n.id),
    compartida1,
  );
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

  it("kb/query.list da el título del documento del nodo, no el de la colección; renombrar el nodo lo cambia (MAE)", async () => {
    const a = await como("editor-a");
    const kbt = `${kb}-titulos`;
    const id = idClienteKb(huellaEditor("editor-a"), 0n);
    const nodos = [{ id: "n1", titulo: "Del nodo", cuerpo: "uno\n", creado: "0" }];
    const compartida2 = await a.pedir("kb/share", {
      kb_id: kbt,
      name: kbt,
      creator: "editor-a",
      // En la colección, otro título: el que vale es el del documento.
      collection_state: estadoBase64(
        docColeccion(
          kbt,
          "editor-a",
          [{ ...nodos[0], titulo: "De la colección" }] as typeof nodos,
          id,
        ),
      ),
      nodes: nodos.map((n) => ({ id: n.id, state: estadoBase64(docNodo(n, id)) })),
    });
    await comprobarSembrados(
      (m, p) => a.pedir(m, p),
      kbt,
      nodos.map((n) => n.id),
      compartida2,
    );
    const titulo = async () =>
      ((await a.pedir("kb/query.list", { kb_id: kbt })) as { nodes: { title: string }[] }).nodes[0]
        ?.title;
    expect(await titulo()).toBe("Del nodo");
    // Se renombra el nodo (su documento; la colección no se toca).
    const r = (await a.pedir("kb/node_fetch", { kb_id: kbt, node_id: "n1" })) as { state: string };
    const doc = new Y.Doc();
    aplicarBase64(doc, r.state);
    doc.clientID = id;
    const antes = Y.encodeStateVector(doc);
    const t = doc.getMap("node").get("title") as Y.Text;
    doc.transact(() => {
      t.delete(0, t.length);
      t.insert(0, "Renombrado");
    });
    const update = Buffer.from(Y.encodeStateAsUpdate(doc, antes)).toString("base64");
    await a.pedir("kb/node_update", { kb_id: kbt, node_id: "n1", update });
    expect(await titulo()).toBe("Renombrado");
  });

  it("kb/query.list da los alias y las etiquetas de cada nodo, listas de textos, y lista-kb los lee (el buscador del enlace)", async () => {
    const a = await como("editor-a");
    const kbq = `${kb}-alias`;
    const id = idClienteKb(huellaEditor("editor-a"), 0n);
    const nodos = [
      {
        id: "n1",
        titulo: "Camión",
        cuerpo: "",
        creado: "0",
        alias: ["Furgoneta"],
        etiquetas: ["flota"],
      },
      { id: "n2", titulo: "Sin nada", cuerpo: "", creado: "0" },
    ];
    const compartida3 = await a.pedir("kb/share", {
      kb_id: kbq,
      name: kbq,
      creator: "editor-a",
      collection_state: estadoBase64(docColeccion(kbq, "editor-a", nodos, id)),
      nodes: nodos.map((n) => ({ id: n.id, state: estadoBase64(docNodo(n, id)) })),
    });
    await comprobarSembrados(
      (m, p) => a.pedir(m, p),
      kbq,
      nodos.map((n) => n.id),
      compartida3,
    );
    const r = (await a.pedir("kb/query.list", { kb_id: kbq })) as { nodes: unknown[] };
    expect(r.nodes[0]).toMatchObject({ id: "n1", aliases: ["Furgoneta"], tags: ["flota"] });
    expect(r.nodes[1]).toMatchObject({ id: "n2", aliases: [], tags: [] });
    const lista = await listarKb((m, p) => a.pedir(m, p), kbq);
    expect(lista.map((n) => [n.id, n.aliases, n.tags])).toEqual([
      ["n1", ["Furgoneta"], ["flota"]],
      ["n2", [], []],
    ]);
  });

  it("kb/query.list da la versión de cada nodo, por páginas; cambia solo la del que cambió, también al borrar, y vuelve si vuelve el texto (MAE #869, para el almacén de lectura)", async () => {
    // En su propia KB: las demás pruebas escriben en la del entorno.
    const a = await como("editor-a");
    const kbq = `${kb}-lista`;
    const id = idClienteKb(huellaEditor("editor-a"), 0n);
    const nodos = ["n1", "n2", "n3"].map((n) => ({
      id: n,
      titulo: `Título ${n}`,
      cuerpo: `* ${n}\n`,
      creado: "0",
    }));
    const compartida4 = await a.pedir("kb/share", {
      kb_id: kbq,
      name: kbq,
      creator: "editor-a",
      collection_state: estadoBase64(docColeccion(kbq, "editor-a", nodos, id)),
      nodes: nodos.map((n) => ({ id: n.id, state: estadoBase64(docNodo(n, id)) })),
    });
    await comprobarSembrados(
      (m, p) => a.pedir(m, p),
      kbq,
      nodos.map((n) => n.id),
      compartida4,
    );
    type Pagina = {
      nodes: { id: string; version: string; title: string }[];
      next_after: string | null;
    };
    const versiones = async (): Promise<Record<string, string>> => {
      const p1 = (await a.pedir("kb/query.list", { kb_id: kbq, limit: 2 })) as Pagina;
      expect(p1.nodes.map((n) => n.id)).toEqual(["n1", "n2"]);
      expect(p1.next_after).toBe("n2");
      const p2 = (await a.pedir("kb/query.list", {
        kb_id: kbq,
        limit: 2,
        after: p1.next_after,
      })) as Pagina;
      expect(p2.nodes.map((n) => n.id)).toEqual(["n3"]);
      expect(p2.next_after).toBeNull();
      expect(p1.nodes[0]?.title).toBe("Título n1");
      return Object.fromEntries([...p1.nodes, ...p2.nodes].map((n) => [n.id, n.version]));
    };
    const antes = await versiones();
    expect(new Set(Object.values(antes)).size).toBe(3);
    // get da la misma versión que list.
    const get = (await a.pedir("kb/query.get", { kb_id: kbq, node_id: "n2" })) as {
      version: string;
    };
    expect(get.version).toBe(antes["n2"]);
    // Se escribe en n2: cambia su versión y solo la suya.
    const r = (await a.pedir("kb/node_fetch", { kb_id: kbq, node_id: "n2" })) as { state: string };
    const doc = new Y.Doc();
    aplicarBase64(doc, r.state);
    doc.clientID = id;
    await a.pedir("kb/node_update", { kb_id: kbq, node_id: "n2", update: insertar(doc, 0, "x") });
    const tras = await versiones();
    expect(tras["n2"]).not.toBe(antes["n2"]);
    expect(tras["n1"]).toBe(antes["n1"]);
    expect(tras["n3"]).toBe(antes["n3"]);
    // Y se borra lo escrito: un borrado mueve la versión (el vector de estado no se mueve con él), y
    // con el mismo texto que al principio, la versión es la de entonces.
    const previo = Y.encodeStateVector(doc);
    (doc.getMap("node").get("body") as Y.Text).delete(0, 1);
    const borrado = Buffer.from(Y.encodeStateAsUpdate(doc, previo)).toString("base64");
    await a.pedir("kb/node_update", { kb_id: kbq, node_id: "n2", update: borrado });
    const despues = await versiones();
    expect(despues["n2"]).not.toBe(tras["n2"]);
    expect(despues["n2"]).toBe(antes["n2"]);
    // No solo el cuerpo: todo lo que ve un lector (aquí, una propiedad) mueve la versión. Si no, el
    // índice del almacén de lectura se quedaría con lo viejo.
    const previoProp = Y.encodeStateVector(doc);
    (doc.getMap("node").get("props") as Y.Map<string>).set("ESTADO", "revisado");
    const prop = Buffer.from(Y.encodeStateAsUpdate(doc, previoProp)).toString("base64");
    await a.pedir("kb/node_update", { kb_id: kbq, node_id: "n2", update: prop });
    const conProp = await versiones();
    expect(conProp["n2"]).not.toBe(despues["n2"]);
    expect(conProp["n1"]).toBe(antes["n1"]);
    // Quien no es miembro no lista.
    const c = await como("editor-c");
    await expect(c.pedir("kb/query.list", { kb_id: kbq })).rejects.toThrow(/not a member/);
  });

  it("un parámetro mal formado de kb/query.* es -32602 con data.kind invalid_params y el parámetro, nunca se lee como ausente (MAE #871, 0.14.141)", async () => {
    const a = await como("editor-a");
    const casos: [string, Record<string, unknown>, string][] = [
      ["kb/query.list", { kb_id: kb, after: 5 }, "after"],
      ["kb/query.list", { kb_id: kb, limit: 0 }, "limit"],
      ["kb/query.list", { kb_id: kb, limit: "10" }, "limit"],
      ["kb/query.list", {}, "kb_id"],
      ["kb/query.get", { kb_id: kb, node_id: 1 }, "node_id"],
    ];
    for (const [metodo, params, param] of casos) {
      const e = await a.pedir(metodo, params).catch((x: unknown) => x);
      expect(e, `${metodo} ${JSON.stringify(params)}`).toBeInstanceOf(ErrorDemonio);
      const d = e as ErrorDemonio;
      expect([d.codigo, d.tipo, d.datos?.["param"]], metodo).toEqual([
        -32602,
        "invalid_params",
        param,
      ]);
    }
  });

  it("un nodo de la colección sin documento sale en kb/query.list como exactamente {id, unavailable: true} (contrato de MAE; ya era así en 0.14.139: lo que 0.14.141 cambia, un documento que existe y no se puede leer, no se puede provocar desde fuera)", async () => {
    const a = await como("editor-a");
    const kbu = `${kb}-sin-documento`;
    const id = idClienteKb(huellaEditor("editor-a"), 0n);
    const n1 = { id: "n1", titulo: "Uno", cuerpo: "uno\n", creado: "0" };
    const n2 = { id: "n2", titulo: "Dos", cuerpo: "dos\n", creado: "0" };
    const compartida5 = await a.pedir("kb/share", {
      kb_id: kbu,
      name: kbu,
      creator: "editor-a",
      // n2 está en la colección, pero su documento no se manda.
      collection_state: estadoBase64(docColeccion(kbu, "editor-a", [n1, n2], id)),
      nodes: [{ id: n1.id, state: estadoBase64(docNodo(n1, id)) }],
    });
    await comprobarSembrados((m, p) => a.pedir(m, p), kbu, [n1.id], compartida5);
    const r = (await a.pedir("kb/query.list", { kb_id: kbu })) as { nodes: unknown[] };
    expect(r.nodes).toHaveLength(2);
    expect(r.nodes[0]).toMatchObject({ id: "n1", title: "Uno" });
    expect(r.nodes[1]).toStrictEqual({ id: "n2", unavailable: true });
  });

  it("una actualización que deja mal tipado un campo conocido del nodo se rechaza, por kb/node_update y por sync/update, con -32602, invalid_field y el campo, y no se aplica nada (MAE #889, 0.14.150)", async () => {
    const a = await como("editor-a");
    const kbt = `${kb}-tipos`;
    const id = idClienteKb(huellaEditor("editor-a"), 0n);
    const n1 = { id: "n1", titulo: "Uno", cuerpo: "uno\n", creado: "0", etiquetas: ["a"] };
    const compartida6 = await a.pedir("kb/share", {
      kb_id: kbt,
      name: kbt,
      creator: "editor-a",
      collection_state: estadoBase64(docColeccion(kbt, "editor-a", [n1], id)),
      nodes: [{ id: n1.id, state: estadoBase64(docNodo(n1, id)) }],
    });
    await comprobarSembrados((m, p) => a.pedir(m, p), kbt, [n1.id], compartida6);
    const estado = async () =>
      ((await a.pedir("kb/node_fetch", { kb_id: kbt, node_id: "n1" })) as { state: string }).state;
    // Un cambio sobre el nodo tal como está en el demonio: solo lo que hace `cambiar`.
    const cambio = async (cambiar: (nodo: Y.Map<unknown>) => void) => {
      const doc = new Y.Doc();
      aplicarBase64(doc, await estado());
      doc.clientID = id;
      const previo = Y.encodeStateVector(doc);
      cambiar(doc.getMap("node"));
      return Buffer.from(Y.encodeStateAsUpdate(doc, previo)).toString("base64");
    };
    const rutas: [string, (update: string) => Record<string, unknown>][] = [
      ["kb/node_update", (update) => ({ kb_id: kbt, node_id: "n1", update })],
      ["sync/update", (update) => ({ doc: `kbn:${kbt}:n1`, kb_id: kbt, update })],
    ];
    // Los tipos del esquema del nodo: un caso por clase de campo.
    const casos: [string, (nodo: Y.Map<unknown>) => void][] = [
      ["title", (n) => n.set("title", "texto plano, no Y.Text")],
      [
        "tags",
        (n) => {
          (n.get("tags") as Y.Array<unknown>).push([7]);
        },
      ],
      ["props", (n) => (n.get("props") as Y.Map<unknown>).set("ESTADO", true)],
      ["todo", (n) => n.set("todo", 3)],
      [
        "org_header",
        (n) => {
          const cabecera = new Y.Map<unknown>();
          n.set("org_header", cabecera);
          cabecera.set("has_title_line", "sí");
        },
      ],
    ];
    const antes = await estado();
    for (const [metodo, params] of rutas) {
      for (const [campo, cambiar] of casos) {
        const e = await a.pedir(metodo, params(await cambio(cambiar))).catch((x: unknown) => x);
        expect(e, `${metodo} ${campo}`).toBeInstanceOf(ErrorDemonio);
        const d = e as ErrorDemonio;
        expect([d.codigo, d.tipo, d.datos?.["field"]], `${metodo} ${campo}`).toEqual([
          -32602,
          "invalid_field",
          campo,
        ]);
        expect(await estado(), `${metodo} ${campo}: no se aplicó nada`).toBe(antes);
      }
    }
    // Y por las dos rutas, el mismo cambio bien tipado sí se aplica: el rechazo es por el tipo.
    for (const [metodo, params] of rutas) {
      const previo = await estado();
      await a.pedir(metodo, params(await cambio((n) => n.set("todo", "TODO"))));
      expect(await estado(), metodo).not.toBe(previo);
    }
  });

  it("un error del demonio llega como ErrorDemonio con su código", async () => {
    const a = await como("editor-a");
    const e = await a.pedir("kb/join", { kb_id: "no-existe-nunca" }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErrorDemonio);
    // Su código de JSON-RPC y su texto, tal cual. Lo que dice de una KB que no existe («not found», o la negativa
    // de quien no es miembro, que no dice si existe) no es lo que se prueba aquí.
    const err = e as ErrorDemonio;
    expect(Number.isInteger(err.codigo), "con su código").toBe(true);
    expect(err.message).toMatch(/not found|not a member/);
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

  it("tras kb/join, un notifications/subscribe sin sync_update ya no lo quita (MAE #867)", async () => {
    // Hasta MAE 0.14.137, notifications/subscribe sustituía la lista de tipos y sync_update se
    // perdía; desde #867 añade. Un miembro unido recibe los cambios de los nodos de la KB.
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
    expect(recibidos).toContain("sync_update");
  });
});
