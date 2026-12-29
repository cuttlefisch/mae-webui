// SPDX-License-Identifier: GPL-3.0-or-later
// El almacén de lectura contra el demonio de verdad: el lector (solo lee) lo deja al día con
// kb/query.list y kb/query.get, cada página es lo que compone mae-org con el texto del demonio y su
// mapa de enlaces, un cambio recompone solo ese nodo, y el lector no puede escribir.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { abrirComo, huellaEditor, RAIZ } from "../../desarrollo/entorno.ts";
import type { ConexionDemonio } from "../../src/demonio/conexion.ts";
import {
  aplicarBase64,
  docColeccion,
  docNodo,
  estadoBase64,
  idClienteKb,
  comprobarSembrados,
} from "../../src/demonio/kb.ts";
import { componer } from "../../src/mae-org/componer.ts";
import { mapaDeEnlaces } from "../../src/mae-org/enlaces.ts";
import { Almacen } from "../../src/lector/almacen.ts";
import { DestinoFicheros, ficheroDePagina } from "../../src/lector/destino-ficheros.ts";
import { FuenteMae } from "../../src/lector/fuente-mae.ts";
import { maeOrg } from "../unidad/maeorg.ts";

const kb = `lector-${randomBytes(4).toString("hex")}`;
const NODOS = [
  { id: "n1", titulo: "Uno", cuerpo: "* Uno\nVer [[id:n2]] y [[id:n3]].\n", creado: "0" },
  { id: "n2", titulo: "Dos", cuerpo: "* Dos\nCon *negrita*.\n", creado: "0" },
  // Fin de línea \r\n y un \r suelto: el almacén compone ese texto, tal cual.
  { id: "n3", titulo: "  Tres  ", cuerpo: "* Tres\r\nUno \r dos 𝄞\r\n", creado: "0" },
];
const abiertas: ConexionDemonio[] = [];
const como = async (q: Parameters<typeof abrirComo>[0]) => {
  const c = await abrirComo(q);
  abiertas.push(c);
  return c;
};
// Su base puede no existir aún (un árbol recién sacado, sin .cache): mkdtemp no la crea.
mkdirSync(join(RAIZ, ".cache"), { recursive: true });
const dir = mkdtempSync(join(RAIZ, ".cache", "lector-prueba-"));

beforeAll(async () => {
  const a = await como("editor-a");
  const id = idClienteKb(huellaEditor("editor-a"), 0n);
  // La colección con otros títulos que los nodos: el que vale es el del documento del nodo (MAE,
  // 2026-11-09); el de la colección es solo una pista de cuando se creó. El almacén usa el del nodo.
  const enLaColeccion = NODOS.map((n) => ({ ...n, titulo: `Colección ${n.id}` }));
  const compartida = await a.pedir("kb/share", {
    kb_id: kb,
    name: kb,
    creator: "editor-a",
    collection_state: estadoBase64(docColeccion(kb, "editor-a", enLaColeccion, id)),
    nodes: NODOS.map((n) => ({ id: n.id, state: estadoBase64(docNodo(n, id)) })),
  });
  await comprobarSembrados(
    (m, p) => a.pedir(m, p),
    kb,
    NODOS.map((n) => n.id),
    compartida,
  );
  await a.pedir("kb/add_member", {
    kb_id: kb,
    member: huellaEditor("lector"),
    role: "viewer",
    label: "lector",
  });
});

afterAll(() => {
  for (const c of abiertas) c.cerrar();
  rmSync(dir, { recursive: true, force: true });
});

const almacenDe = (c: ConexionDemonio) =>
  new Almacen({
    fuente: new FuenteMae(c, kb),
    destino: new DestinoFicheros(dir),
    componer: (e) => componer(maeOrg, e),
    compositor: "prueba",
  });
const pagina = (id: string) => readFileSync(join(dir, "paginas", ficheroDePagina(id)), "utf8");

/** Lo que compondría la vista previa: el texto que da el demonio y el mapa de su lista. */
async function esperado(c: ConexionDemonio, id: string): Promise<string> {
  const lista = (await c.pedir("kb/query.list", { kb_id: kb })) as {
    nodes: { id: string; title: string }[];
  };
  const enlaces = mapaDeEnlaces(
    lista.nodes.map((n) => ({ id: n.id, titulo: n.title.trim() === "" ? n.id : n.title.trim() })),
  );
  const nodo = (await c.pedir("kb/query.get", { kb_id: kb, node_id: id })) as { body: string };
  return componer(maeOrg, { texto: nodo.body, enlaces }).html;
}

describe("el almacén de lectura contra el demonio", () => {
  it("el lector lo deja al día, y cada página es lo que compone mae-org con el texto del demonio y su mapa", async () => {
    const lector = await como("lector");
    expect(await almacenDe(lector).sincronizar()).toEqual({
      compuestos: 3,
      borrados: 0,
      errores: 0,
    });
    // La referencia la saca otro (la dueña), aparte: no es el mismo camino que el almacén.
    const a = await como("editor-a");
    for (const n of NODOS) expect(pagina(n.id)).toBe(await esperado(a, n.id));
    // Los enlaces dicen el título del nodo, no el de la colección.
    expect(pagina("n1")).toContain(">Dos</a>");
    expect(pagina("n1")).not.toContain("Colección");
    const indice = JSON.parse(readFileSync(join(dir, "indice.json"), "utf8")) as {
      titulo: string;
    }[];
    expect(indice.map((e) => e.titulo)).toEqual(["Uno", "Dos", "Tres"]);
    // El \r suelto y el \r\n llegaron a la composición tal cual.
    const get = (await a.pedir("kb/query.get", { kb_id: kb, node_id: "n3" })) as { body: string };
    expect(get.body).toBe(NODOS[2]?.cuerpo);
    // Otra pasada, nada.
    expect(await almacenDe(lector).sincronizar()).toEqual({
      compuestos: 0,
      borrados: 0,
      errores: 0,
    });
  });

  it("una edición recompone solo ese nodo", async () => {
    const lector = await como("lector");
    await almacenDe(lector).sincronizar();
    const a = await como("editor-a");
    const r = (await a.pedir("kb/node_fetch", { kb_id: kb, node_id: "n2" })) as { state: string };
    const doc = new Y.Doc();
    aplicarBase64(doc, r.state);
    doc.clientID = idClienteKb(huellaEditor("editor-a"), 0n);
    const antes = Y.encodeStateVector(doc);
    (doc.getMap("node").get("body") as Y.Text).insert(0, "Nuevo. ");
    const update = Buffer.from(Y.encodeStateAsUpdate(doc, antes)).toString("base64");
    await a.pedir("kb/node_update", { kb_id: kb, node_id: "n2", update });
    expect(await almacenDe(lector).sincronizar()).toEqual({
      compuestos: 1,
      borrados: 0,
      errores: 0,
    });
    expect(pagina("n2")).toContain("Nuevo.");
    expect(pagina("n2")).toBe(await esperado(a, "n2"));
  });

  it("el lector no escribe (lo para su rol, no otra cosa), y no lee una KB de la que no es miembro", async () => {
    const lector = await como("lector");
    const doc = new Y.Doc();
    const r = (await lector.pedir("kb/node_fetch", { kb_id: kb, node_id: "n1" })) as {
      state: string;
    };
    aplicarBase64(doc, r.state);
    // Con su propio identificador de cliente (el de su época), para que lo que lo pare sea el rol y
    // no la valla de época: con uno cualquiera, la valla lo rechazaría aunque fuera editor.
    doc.clientID = idClienteKb(huellaEditor("lector"), 0n);
    const antes = Y.encodeStateVector(doc);
    (doc.getMap("node").get("body") as Y.Text).insert(0, "intruso ");
    const update = Buffer.from(Y.encodeStateAsUpdate(doc, antes)).toString("base64");
    await expect(
      lector.pedir("kb/node_update", { kb_id: kb, node_id: "n1", update }),
    ).rejects.toThrow(/role 'viewer' may not Edit/);
    const a = await como("editor-a");
    const n1 = (await a.pedir("kb/query.get", { kb_id: kb, node_id: "n1" })) as { body: string };
    expect(n1.body).not.toContain("intruso");
    await expect(lector.pedir("kb/query.list", { kb_id: `${kb}-otra` })).rejects.toThrow(
      /not found|not a member/,
    );
  });

  it("el guion del entorno, una vez: deja el almacén de la KB sembrada, dice cuándo acabó y sale con 0", () => {
    // En un directorio suyo: ni toca el del entorno ni choca con otra ejecución a la vez.
    const base = mkdtempSync(join(RAIZ, ".cache", "lector-guion-"));
    try {
      const r = spawnSync(process.execPath, ["desarrollo/lector.ts", "--una-vez"], {
        cwd: RAIZ,
        encoding: "utf8",
        env: { ...process.env, MAE_WEB_DIR_LECTOR: base },
        timeout: 60_000,
      });
      expect(r.status, r.stderr).toBe(0);
      const indice = JSON.parse(readFileSync(join(base, "indice.json"), "utf8")) as {
        estado: string;
      }[];
      expect(indice).toHaveLength(12);
      expect(indice.every((e) => e.estado === "al-dia")).toBe(true);
      const estado = JSON.parse(readFileSync(join(base, "estado.json"), "utf8")) as {
        nodos: number;
        ultimaPasada: string;
      };
      expect(estado.nodos).toBe(12);
      expect(Date.now() - Date.parse(estado.ultimaPasada)).toBeLessThan(60_000);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 90_000);

  it("el guion rechaza una espera entre pasadas que no es un entero de 100 ms o más", () => {
    for (const malo of ["abc", "0", "50", "1.5"]) {
      const r = spawnSync(process.execPath, ["desarrollo/lector.ts", "--una-vez"], {
        cwd: RAIZ,
        encoding: "utf8",
        env: { ...process.env, MAE_WEB_SONDEO_MS: malo, MAE_WEB_DIR_LECTOR: dir },
        timeout: 60_000,
      });
      expect(r.status, malo).toBe(2);
      expect(r.stderr).toMatch(/MAE_WEB_SONDEO_MS/);
    }
  }, 90_000);
});
