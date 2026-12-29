// SPDX-License-Identifier: GPL-3.0-or-later
// Siembra la KB nativa de prueba: editor-a la comparte con nodos sintéticos, hace editor a
// editor-b y lector (viewer) al principal del almacén de lectura. Si la KB ya existe no la vuelve a compartir, pero sí vuelve a dar el rol (por si una
// siembra anterior se cortó entre las dos cosas). Los documentos se escriben con el identificador de
// cliente de editor-a (época 0): son de editor-a, como si los hubiera escrito ella.
import { documentoSintetico } from "../pruebas/comun/sinteticos.ts";
import { ErrorDemonio } from "../src/demonio/conexion.ts";
import {
  comprobarSembrados,
  docColeccion,
  docNodo,
  estadoBase64,
  idClienteKb,
} from "../src/demonio/kb.ts";
import { abrirComo, huellaEditor, KB_DEMO } from "./entorno.ts";

const NODOS = 12;

const a = await abrirComo("editor-a");
try {
  try {
    await a.pedir("kb/join", { kb_id: KB_DEMO });
    console.log(`la KB ${KB_DEMO} ya existe: no se siembra`);
  } catch (e) {
    // Una KB que no existe: «not found», o la misma negativa que a quien no es miembro (not_member), que no dice si
    // existe. Si existiera y editor-a no fuera miembro, kb/share lo dice abajo.
    const noExiste =
      e instanceof ErrorDemonio && (/not found/.test(e.message) || e.tipo === "not_member");
    if (!noExiste) throw e;
    const id = idClienteKb(huellaEditor("editor-a"), 0n);
    const nodos = Array.from({ length: NODOS }, (_, i) => ({
      id: `n${String(i + 1).padStart(2, "0")}`,
      titulo: `Documento ${String(i + 1)}`,
      // Sin sustitutos sueltos: en UTF-8 no existen, y Yjs los guardaría como U+FFFD.
      cuerpo: documentoSintetico(i + 1).texto.toWellFormed(),
      creado: "0",
    }));
    const coleccion = docColeccion(
      "Demo",
      "editor-a",
      nodos.map((n) => ({ id: n.id, titulo: n.titulo })),
      id,
    );
    const estados = nodos.map((n) => {
      const doc = docNodo(n, id);
      return { id: n.id, state: estadoBase64(doc) };
    });
    const compartida = await a.pedir("kb/share", {
      kb_id: KB_DEMO,
      name: "Demo",
      creator: "editor-a",
      collection_state: estadoBase64(coleccion),
      nodes: estados,
    });
    await comprobarSembrados(
      (m, p) => a.pedir(m, p),
      KB_DEMO,
      nodos.map((n) => n.id),
      compartida,
    );
    console.log(`KB ${KB_DEMO} sembrada: ${String(NODOS)} nodos`);
  }
  // Mismo rol otra vez: la época no cambia (MAE solo la cambia al cambiar el rol).
  await a.pedir("kb/add_member", {
    kb_id: KB_DEMO,
    member: huellaEditor("editor-b"),
    role: "editor",
    label: "editor-b",
  });
  console.log("editor-b es editor");
  // El lector del almacén de lectura: solo lee.
  await a.pedir("kb/add_member", {
    kb_id: KB_DEMO,
    member: huellaEditor("lector"),
    role: "viewer",
    label: "lector",
  });
  console.log("lector es lector (viewer)");
} finally {
  a.cerrar();
}
