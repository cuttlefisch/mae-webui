// SPDX-License-Identifier: GPL-3.0-or-later
// El TODO y la prioridad (ADR-0016): textos del nodo (=todo= y =prio=), gana la última
// escritura; sin poner, la clave no está (quitar la borra; nunca se escribe la prioridad por
// defecto); una KB org-literal-v1 no puede llevarlos (MAE). Con varias pestañas:
// pruebas/unidad/pestanas.test.ts; contra el demonio de verdad: pruebas/entorno/editor.test.ts.
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { aBase64 } from "../../src/comun/base64.ts";
import { docNodo, estadoBase64, idClienteKb } from "../../src/demonio/kb.ts";
import {
  CampoInvalido,
  leerCampos,
  ponerMarca,
  VALORES_MARCA,
  validarMarca,
} from "../../src/editor/campos.ts";
import { NodoBloqueado, NodoCompartido, NodoSoloLectura } from "../../src/editor/nodo.ts";

const ID_A = idClienteKb("SHA256:huella-de-a", 0n);

/** Un nodo con `marcas` en su mapa; con `org`, de una KB org-literal-v1. */
function docCon(marcas: Record<string, string> = {}, org = false): Y.Doc {
  const doc = docNodo({ id: "n", titulo: "t", cuerpo: "cuerpo", creado: "0" }, 1);
  doc.transact(() => {
    const nodo = doc.getMap("node");
    for (const [k, v] of Object.entries(marcas)) nodo.set(k, v);
    if (org) {
      const h = new Y.Map<unknown>();
      nodo.set("org_header", h);
      h.set("property_order", Y.Array.from(["ID"]));
      h.set("has_title_line", true);
      h.set("has_filetags_line", false);
    }
  });
  return doc;
}

const nodoDe = (doc: Y.Doc) => new NodoCompartido(estadoBase64(doc), ID_A, 0);
const claves = (d: Y.Doc) => [...d.getMap("node").keys()];

describe("las marcas en el Y.Doc", () => {
  it("se leen como texto, o null sin poner (un texto vacío cuenta como sin poner, como en MAE)", () => {
    expect(leerCampos(docCon()).todo).toBeNull();
    expect(leerCampos(docCon({ todo: "" })).todo).toBeNull();
    expect(leerCampos(docCon({ todo: "TODO", prio: "A" }))).toMatchObject({
      todo: "TODO",
      prioridad: "A",
      orgLiteral: false,
    });
    expect(leerCampos(docCon({}, true)).orgLiteral).toBe(true);
  });

  it("poner escribe el valor; quitar borra la clave; lo que ya está así no escribe nada", () => {
    const doc = docCon();
    expect(ponerMarca(doc, "todo", "TODO")).toBe(true);
    expect(doc.getMap("node").get("todo")).toBe("TODO");
    expect(ponerMarca(doc, "todo", "TODO")).toBe(false);
    expect(ponerMarca(doc, "todo", null)).toBe(true);
    expect(claves(doc)).not.toContain("todo");
    expect(ponerMarca(doc, "todo", null)).toBe(false);
    // Un texto vacío que trajera el nodo se quita también (una sola forma: sin la clave).
    const vacio = docCon({ prio: "" });
    expect(ponerMarca(vacio, "prioridad", null)).toBe(true);
    expect(claves(vacio)).not.toContain("prio");
  });

  it("qué se valida: uno de los valores de org (o quitarla); en una KB org-literal-v1, nada", () => {
    expect(VALORES_MARCA).toEqual({ todo: ["TODO", "DONE"], prioridad: ["A", "B", "C"] });
    const doc = docCon();
    for (const [m, malo] of [
      ["todo", "todo"],
      ["todo", "HECHO"],
      ["prioridad", "D"],
      ["prioridad", "a"],
      ["prioridad", "AB"],
    ] as const)
      expect(() => {
        validarMarca(doc, m, malo);
      }, `${m} ${malo}`).toThrow(CampoInvalido);
    validarMarca(doc, "todo", "DONE");
    validarMarca(doc, "prioridad", null);
    const org = docCon({}, true);
    expect(() => {
      validarMarca(org, "todo", "TODO");
    }).toThrow(/org-literal-v1/);
    expect(() => {
      validarMarca(org, "prioridad", null);
    }).toThrow(CampoInvalido);
  });

  it("dos que ponen a la vez: gana uno, el mismo en los dos", () => {
    const base = docCon();
    const uno = new Y.Doc();
    const dos = new Y.Doc();
    Y.applyUpdate(uno, Y.encodeStateAsUpdate(base));
    Y.applyUpdate(dos, Y.encodeStateAsUpdate(base));
    uno.clientID = 11;
    dos.clientID = 12;
    ponerMarca(uno, "todo", "TODO");
    ponerMarca(dos, "todo", "DONE");
    Y.applyUpdate(uno, Y.encodeStateAsUpdate(dos));
    Y.applyUpdate(dos, Y.encodeStateAsUpdate(uno));
    expect(leerCampos(uno).todo).toBe(leerCampos(dos).todo);
  });
});

describe("NodoCompartido: el TODO y la prioridad", () => {
  it("poner escribe y avisa; nunca pone una prioridad que no se pidió", () => {
    const nodo = nodoDe(docCon());
    let avisos = 0;
    nodo.alCambiarCampos(() => avisos++);
    nodo.ponerMarca("todo", "TODO");
    expect(avisos).toBe(1);
    expect(nodo.campos.todo).toBe("TODO");
    // El TODO no trae una prioridad «por defecto».
    expect(claves(nodo.doc)).not.toContain("prio");
    nodo.ponerMarca("todo", "TODO");
    expect(avisos).toBe(1);
    nodo.ponerMarca("todo", null);
    expect(claves(nodo.doc)).not.toContain("todo");
  });

  it("de solo lectura, parado, en una KB org-literal-v1 o con un valor que no es: nada, y el nodo sigue", () => {
    const nodo = nodoDe(docCon());
    nodo.ponerSoloLectura(true);
    expect(() => {
      nodo.ponerMarca("todo", "TODO");
    }).toThrow(NodoSoloLectura);
    nodo.ponerSoloLectura(false);
    expect(() => {
      nodo.ponerMarca("prioridad", "Z");
    }).toThrow(CampoInvalido);
    const org = nodoDe(docCon({}, true));
    expect(() => {
      org.ponerMarca("todo", "TODO");
    }).toThrow(CampoInvalido);
    expect(org.pendiente()).toBeUndefined();
    expect(org.bloqueado).toBeUndefined();
    expect(nodo.pendiente()).toBeUndefined();
    nodo.detener("detenido", "prueba");
    expect(() => {
      nodo.ponerMarca("todo", "TODO");
    }).toThrow(NodoBloqueado);
  });

  it("al reautorizar: lo no enviado (poner y quitar) se escribe con el identificador nuevo", () => {
    const doc = docCon({ prio: "C" });
    const nodo = nodoDe(doc);
    nodo.ponerMarca("todo", "DONE");
    nodo.ponerMarca("prioridad", null);
    const ID_NUEVO = idClienteKb("SHA256:huella-de-a", 5n);
    nodo.cambiarIdCliente(ID_NUEVO);
    // Mientras, en MAE, otro cambió el título.
    const mae = new Y.Doc();
    Y.applyUpdate(mae, Y.encodeStateAsUpdate(doc));
    mae.clientID = 77;
    (mae.getMap("node").get("title") as Y.Text).insert(0, "¡");
    nodo.reautorizar(aBase64(Y.encodeStateAsUpdate(mae)), nodo.epocaPorReautorizar);
    expect(nodo.bloqueado).toBeUndefined();
    const p = nodo.pendiente()?.update;
    expect(new Set(Y.decodeUpdate(p ?? new Uint8Array()).structs.map((s) => s.id.client))).toEqual(
      new Set([ID_NUEVO]),
    );
    Y.applyUpdate(mae, p ?? new Uint8Array());
    expect(leerCampos(mae)).toMatchObject({ titulo: "¡t", todo: "DONE", prioridad: null });
    expect(claves(mae)).not.toContain("prio");
  });
});
