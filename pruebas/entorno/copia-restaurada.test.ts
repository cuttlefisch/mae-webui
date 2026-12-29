// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que hace mae-web con una página abierta que tiene algo que el demonio ya no tiene: se para, con su
// texto, y no manda nada más (src/editor/confirmed-state.ts); abrirla otra vez sigue desde lo que el
// demonio tiene. La prueba lo provoca con las copias de mae-daemon, con el demonio parado: la de una KB
// (`checkpoint` y `restore`) y la de todo el demonio (`backup`).
//
// Los datos del demonio, en un volumen (desarrollo/compose.siembra.yml): con `npm run test:copia`.
import { collab, getSyncedVersion, receiveUpdates, sendableUpdates } from "@codemirror/collab";
import { EditorState } from "@codemirror/state";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { abrirComo, huellaEditor, type Editor } from "../../desarrollo/entorno.ts";
import { arrancarPasarela } from "../../desarrollo/pasarela-c.ts";
import { esperarWs } from "../../desarrollo/ws.ts";
import {
  aplicarBase64,
  cuerpoDe,
  docColeccion,
  docNodo,
  estadoBase64,
  idClienteKb,
  comprobarSembrados,
} from "../../src/demonio/kb.ts";
import { NodoBloqueado, type NodoCompartido } from "../../src/editor/nodo.ts";
import { ProveedorMae } from "../../src/editor/proveedor.ts";
import { conectarPorC, fuenteDe } from "../comun/c-node.ts";

const run = promisify(execFile);
const contenedor = process.env["MAE_WEB_CONTENEDOR_DEMONIO"] ?? "";

async function docker(...a: string[]): Promise<string> {
  const { stdout, stderr } = await run("docker", a, { timeout: 60_000 });
  return (stdout + stderr).trim();
}
async function parar(): Promise<void> {
  await docker("stop", contenedor);
}
async function arrancar(): Promise<void> {
  await docker("start", contenedor);
  await esperarWs();
}
/** mae-daemon con los datos del demonio parado, como lo hace quien lo opera. */
async function aparte(...orden: string[]): Promise<string> {
  const imagen = await docker("inspect", "--format", "{{.Config.Image}}", contenedor);
  return docker(
    ...["run", "--rm", "--network", "none", "--volumes-from", contenedor],
    ...["--entrypoint", "mae-daemon", imagen],
    ...["--config", "/etc/mae-web/daemon.toml", "--data-dir", "/datos/kb", ...orden],
  );
}

let pasarela: Awaited<ReturnType<typeof arrancarPasarela>>;
const proveedores: ProveedorMae[] = [];
/** `dormida`: no vuelve a conectar hasta que se cumpla (un portátil cerrado). */
function proveedor(editor: Editor, kb: string, dormida?: () => Promise<void>): ProveedorMae {
  const p = new ProveedorMae({
    kb,
    conectar: async () => {
      await dormida?.();
      return conectarPorC({ puerto: pasarela.puerto, fuente: fuenteDe(editor) });
    },
    espera: () => 200,
  });
  proveedores.push(p);
  return p;
}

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
  /** Escribe al final y sincroniza. */
  añadir(texto: string): void {
    this.sincronizar();
    this.estado = this.estado.update({
      changes: { from: this.estado.doc.length, insert: texto },
    }).state;
    this.sincronizar();
  }
  borrarPrimeros(n: number): void {
    this.sincronizar();
    this.estado = this.estado.update({ changes: { from: 0, to: n } }).state;
    this.sincronizar();
  }
  sincronizar(): void {
    const e = sendableUpdates(this.estado);
    if (e.length > 0) this.nodo.empujar(getSyncedVersion(this.estado), e);
    this.estado = receiveUpdates(
      this.estado,
      this.nodo.autoridad.desde(getSyncedVersion(this.estado)),
    ).state;
  }
}

async function hasta(cond: () => boolean | Promise<boolean>, ms = 20_000): Promise<boolean> {
  const fin = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > fin) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
  return true;
}

async function demonio(kb: string, id = "n"): Promise<{ texto: string; retenido: boolean }> {
  const c = await abrirComo("editor-a");
  try {
    const r = (await c.pedir("kb/node_fetch", { kb_id: kb, node_id: id })) as { state: string };
    const doc = new Y.Doc();
    aplicarBase64(doc, r.state);
    return { texto: cuerpoDe(doc), retenido: doc.store.pendingStructs !== null };
  } finally {
    c.cerrar();
  }
}

async function compartir(kb: string): Promise<void> {
  const a = await abrirComo("editor-a");
  try {
    const cliente = idClienteKb(huellaEditor("editor-a"), 0n);
    const nodo = { id: "n", titulo: "Página", cuerpo: "base.", creado: "0" };
    const compartida = await a.pedir("kb/share", {
      kb_id: kb,
      name: kb,
      creator: "editor-a",
      collection_state: estadoBase64(docColeccion(kb, "editor-a", [nodo], cliente)),
      nodes: [{ id: "n", state: estadoBase64(docNodo(nodo, cliente)) }],
    });
    await comprobarSembrados((m, p) => a.pedir(m, p), kb, ["n"], compartida);
    await a.pedir("kb/add_member", {
      kb_id: kb,
      member: huellaEditor("editor-b"),
      role: "editor",
      label: "editor-b",
    });
  } finally {
    a.cerrar();
  }
}

const sufijo = randomBytes(4).toString("hex");
const CASOS = ["escrito", "borrado", "nueva", "dormida", "control", "entera"] as const;
const kbDe = (caso: (typeof CASOS)[number]) => `${caso}-${sufijo}`;
const copiaDe = (caso: (typeof CASOS)[number]) => `/datos/${kbDe(caso)}.copia`;

/** Espera a que MAE tenga `texto` en la página, y a que el editor lo sepa. */
async function guardado(
  caso: (typeof CASOS)[number],
  texto: string,
  nodo: NodoCompartido,
  id = "n",
): Promise<void> {
  expect(await hasta(async () => (await demonio(kbDe(caso), id)).texto === texto)).toBe(true);
  expect(await hasta(() => !nodo.hayPendiente)).toBe(true);
}
const conectado = (p: ProveedorMae) => hasta(() => p.estado === "en-linea");

beforeAll(async () => {
  pasarela = await arrancarPasarela({});
});
afterAll(async () => {
  for (const p of proveedores) p.cerrar();
  await pasarela.cerrar();
});

describe.skipIf(!process.env["MAE_WEB_SIEMBRA_DIR"])("una copia anterior", () => {
  it(
    "la copia de una KB: la página que tenía algo más se para con su texto, no manda nada, y abrirla otra vez sigue desde la copia; las demás, como siempre",
    { timeout: 240_000 },
    async () => {
      for (const caso of CASOS) await compartir(kbDe(caso));
      await parar();
      for (const caso of CASOS)
        if (caso !== "control" && caso !== "entera")
          await aparte("checkpoint", kbDe(caso), copiaDe(caso));
      await arrancar();

      // Dos personas, con lo mismo en pantalla; lo escribió una.
      const pEscrito = proveedor("editor-b", kbDe("escrito"));
      const nEscrito = await pEscrito.abrirNodo("n");
      const tEscrito = new Pestaña(nEscrito, "b-escrito");
      tEscrito.añadir(" CONFIRMADO.");
      await guardado("escrito", "base. CONFIRMADO.", nEscrito);
      const pOtra = proveedor("editor-a", kbDe("escrito"));
      const nOtra = await pOtra.abrirNodo("n");
      expect(nOtra.autoridad.texto).toBe("base. CONFIRMADO.");

      const pBorrado = proveedor("editor-b", kbDe("borrado"));
      const nBorrado = await pBorrado.abrirNodo("n");
      new Pestaña(nBorrado, "b-borrado").borrarPrimeros(3);
      await guardado("borrado", "e.", nBorrado);

      // Una página creada después de la copia, abierta por quien la creó y por otra persona, que la ve
      // aparecer en su lista.
      const pNueva = proveedor("editor-b", kbDe("nueva"));
      await pNueva.abrirNodo("n");
      const pTestigo = proveedor("editor-a", kbDe("nueva"));
      await pTestigo.abrirNodo("n");
      const idNueva = await pNueva.crearPagina("Nueva");
      const nNueva = await pNueva.abrirNodo(idNueva);
      let enLaLista: readonly string[] = [];
      pTestigo.alCambiarNodos((l) => (enLaLista = l.map((x) => x.id)));
      expect(await hasta(() => enLaLista.includes(idNueva))).toBe(true);
      const nTestigo = await pTestigo.abrirNodo(idNueva);

      // Quien lo lee en un portátil que no vuelve a conectar hasta que se diga.
      const pAutora = proveedor("editor-b", kbDe("dormida"));
      const nAutora = await pAutora.abrirNodo("n");
      new Pestaña(nAutora, "b-dormida").añadir(" AAAA");
      await guardado("dormida", "base. AAAA", nAutora);
      let despertar: () => void = () => undefined;
      const sueño = new Promise<void>((r) => (despertar = r));
      let dormida = false;
      const pDormida = proveedor("editor-a", kbDe("dormida"), async () => {
        if (dormida) await sueño;
      });
      const nDormida = await pDormida.abrirNodo("n");
      expect(nDormida.autoridad.texto).toBe("base. AAAA");

      const pControl = proveedor("editor-b", kbDe("control"));
      const nControl = await pControl.abrirNodo("n");
      const tControl = new Pestaña(nControl, "b-control");
      tControl.añadir(" CONFIRMADO.");
      await guardado("control", "base. CONFIRMADO.", nControl);

      dormida = true;
      await parar();
      expect(await hasta(() => proveedores.every((p) => p.estado === "sin-conexion"))).toBe(true);
      tEscrito.añadir(" SIN MANDAR.");
      tControl.añadir(" SIN MANDAR.");
      await aparte("checkpoint", kbDe("control"), copiaDe("control"));
      for (const caso of CASOS) if (caso !== "entera") await aparte("restore", copiaDe(caso));
      await arrancar();
      for (const p of proveedores) if (p !== pDormida) expect(await conectado(p)).toBe(true);

      // El control: la copia lo tenía todo, y todo sigue.
      tControl.añadir(" DESPUÉS.");
      await guardado("control", "base. CONFIRMADO. SIN MANDAR. DESPUÉS.", nControl);
      expect(nControl.bloqueado).toBeUndefined();

      // Se paran, cada una con su texto. Lo que se escriba ya no entra, y MAE no recibe nada.
      expect(nEscrito.bloqueado?.motivo).toBe("restaurado");
      expect(nEscrito.autoridad.texto).toBe("base. CONFIRMADO. SIN MANDAR.");
      expect(() => {
        tEscrito.añadir(" DESPUÉS.");
      }).toThrow(NodoBloqueado);
      expect(nOtra.bloqueado?.motivo).toBe("restaurado");
      expect(nOtra.autoridad.texto).toBe("base. CONFIRMADO.");
      expect(await demonio(kbDe("escrito"))).toEqual({ texto: "base.", retenido: false });
      expect(nBorrado.bloqueado?.motivo).toBe("restaurado");
      expect(nBorrado.autoridad.texto).toBe("e.");
      expect((await demonio(kbDe("borrado"))).texto).toBe("base.");
      expect(nNueva.bloqueado?.motivo).toBe("retirado");
      expect(nTestigo.bloqueado?.motivo).toBe("retirado");
      expect(await hasta(() => !enLaLista.includes(idNueva))).toBe(true);

      // Abrirla otra vez: desde la copia, y lo de una llega a la otra.
      const otraVez = await pEscrito.abrirNodo("n");
      const laOtra = await pOtra.abrirNodo("n");
      expect([otraVez.autoridad.texto, laOtra.autoridad.texto]).toEqual(["base.", "base."]);
      new Pestaña(otraVez, "b2-escrito").añadir(" DESPUÉS.");
      await guardado("escrito", "base. DESPUÉS.", otraVez);
      expect(await hasta(() => laOtra.autoridad.texto === "base. DESPUÉS.")).toBe(true);
      expect(await demonio(kbDe("escrito"))).toEqual({ texto: "base. DESPUÉS.", retenido: false });

      // La autora sigue desde la copia con otro texto que mide lo mismo, y entonces vuelve el portátil.
      const nAutora2 = await pAutora.abrirNodo("n");
      new Pestaña(nAutora2, "b2-dormida").añadir(" BBBB");
      await guardado("dormida", "base. BBBB", nAutora2);
      expect(nDormida.bloqueado).toBeUndefined();
      despertar();
      expect(await conectado(pDormida)).toBe(true);
      expect(nDormida.bloqueado?.motivo).toBe("restaurado");
      expect(nDormida.autoridad.texto).toBe("base. AAAA");
    },
  );

  it("la copia de todo el demonio: igual", { timeout: 240_000 }, async () => {
    const p = proveedor("editor-b", kbDe("entera"));
    const n = await p.abrirNodo("n");
    await parar();
    await aparte("backup", "create", "--unencrypted", "/datos/todo.tar");
    await arrancar();
    expect(await conectado(p)).toBe(true);
    new Pestaña(n, "b-entera").añadir(" CONFIRMADO.");
    await guardado("entera", "base. CONFIRMADO.", n);
    await parar();
    await aparte("backup", "restore", "/datos/todo.tar", "/datos/vuelta");
    await aparte("backup", "install", "/datos/vuelta", "--replace");
    await arrancar();
    expect(await conectado(p)).toBe(true);
    expect(n.bloqueado?.motivo).toBe("restaurado");
    expect(n.autoridad.texto).toBe("base. CONFIRMADO.");
    const otraVez = await p.abrirNodo("n");
    new Pestaña(otraVez, "b2-entera").añadir(" DESPUÉS.");
    await guardado("entera", "base. DESPUÉS.", otraVez);
    expect(await demonio(kbDe("entera"))).toEqual({ texto: "base. DESPUÉS.", retenido: false });
  });
});
