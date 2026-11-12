// SPDX-License-Identifier: GPL-3.0-or-later
// Las etiquetas y los alias (ADR-0016 y su enmienda 1): conjuntos sobre un Y.Array en una
// KB nativa; en una KB org-literal-v1, las etiquetas también, y los alias en la propiedad
// =ROAM_ALIASES= con el formato de org-roam (MAE). Con varias pestañas:
// pruebas/unidad/pestanas.test.ts; contra el demonio de verdad: pruebas/entorno/.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { aBase64 } from "../../src/comun/base64.ts";
import { docNodo, estadoBase64, idClienteKb } from "../../src/demonio/kb.ts";
import {
  aliasLegibles,
  CampoInvalido,
  cambiarConjunto,
  escribirAlias,
  leerAlias,
  leerCampos,
  validarConjunto,
} from "../../src/editor/campos.ts";
import {
  NodoBloqueado,
  NodoCompartido,
  NodoSoloLectura,
  TOPE_CUERPO_NODO,
} from "../../src/editor/nodo.ts";

const ID_A = idClienteKb("SHA256:huella-de-a", 0n);

/**
 * Un nodo con etiquetas. Con `org`, de una KB org-literal-v1 (=org_header=, sin Y.Array de alias,
 * como lo deja la siembra de MAE) y con `alias` como el texto de =ROAM_ALIASES= (undefined: sin la
 * propiedad).
 */
function docCon(etiquetas: string[], org?: { alias?: string; has_filetags_line?: boolean }): Y.Doc {
  const doc = docNodo({ id: "n", titulo: "t", cuerpo: "cuerpo", creado: "0", etiquetas }, 1);
  if (org) {
    doc.transact(() => {
      const nodo = doc.getMap("node");
      nodo.delete("aliases");
      const h = new Y.Map<unknown>();
      nodo.set("org_header", h);
      const orden = ["ID"];
      const props = nodo.get("props") as Y.Map<unknown>;
      props.set("ID", "n");
      if (org.alias !== undefined) {
        props.set("ROAM_ALIASES", org.alias);
        orden.push("ROAM_ALIASES");
      }
      h.set("property_order", Y.Array.from(orden));
      h.set("has_title_line", true);
      h.set("has_filetags_line", org.has_filetags_line ?? etiquetas.length > 0);
    });
  }
  return doc;
}

const nodoDe = (doc: Y.Doc, tope = TOPE_CUERPO_NODO) =>
  new NodoCompartido(estadoBase64(doc), ID_A, tope);

const tags = (d: Y.Doc) => (d.getMap("node").get("tags") as Y.Array<string>).toArray();
const props = (d: Y.Doc) => (d.getMap("node").get("props") as Y.Map<unknown>).toJSON();
const cabecera = (d: Y.Doc) => (d.getMap("node").get("org_header") as Y.Map<unknown>).toJSON();

/** Otro escribe en `doc` (como otro editor) y devuelve el cambio. */
function deOtro(doc: Y.Doc, f: (d: Y.Doc) => void): string {
  const otro = new Y.Doc();
  Y.applyUpdate(otro, Y.encodeStateAsUpdate(doc));
  otro.clientID = 31;
  const antes = Y.encodeStateVector(otro);
  otro.transact(() => {
    f(otro);
  });
  return aBase64(Y.encodeStateAsUpdate(otro, antes));
}

/** Lo que pasa a MAE de un cambio: cuántos elementos inserta y cuántos borra. */
function opsDe(u: Uint8Array | undefined) {
  const d = Y.decodeUpdate(u ?? new Uint8Array());
  let insertados = 0;
  for (const st of d.structs) insertados += st.length;
  let borrados = 0;
  for (const tramos of d.ds.clients.values()) for (const t of tramos) borrados += t.len;
  return { insertados, borrados };
}

describe("los conjuntos sobre un Y.Array", () => {
  it("se leen sin repetidos, en el orden en que aparecen; un repetido que ya estaba no se toca", () => {
    const doc = docCon(["a", "b", "a", "c"]);
    expect(leerCampos(doc).etiquetas).toEqual(["a", "b", "c"]);
    // Poner lo que ya está no escribe nada.
    expect(cambiarConjunto(doc, "etiquetas", "poner", "a")).toBe(false);
    // Quitar otro valor deja el repetido como estaba (el fichero lo lleva así).
    expect(cambiarConjunto(doc, "etiquetas", "quitar", "b")).toBe(true);
    expect(tags(doc)).toEqual(["a", "a", "c"]);
    // Quitar un valor lo quita en todas sus apariciones.
    expect(cambiarConjunto(doc, "etiquetas", "quitar", "a")).toBe(true);
    expect(tags(doc)).toEqual(["c"]);
    expect(cambiarConjunto(doc, "etiquetas", "quitar", "x")).toBe(false);
  });

  it("dos que ponen el mismo valor a la vez lo dejan una vez al leer; uno que quita y otro que pone, los dos cuentan", () => {
    const base = docCon(["a"]);
    const uno = new Y.Doc();
    const dos = new Y.Doc();
    Y.applyUpdate(uno, Y.encodeStateAsUpdate(base));
    Y.applyUpdate(dos, Y.encodeStateAsUpdate(base));
    uno.clientID = 11;
    dos.clientID = 12;
    cambiarConjunto(uno, "etiquetas", "poner", "x");
    cambiarConjunto(dos, "etiquetas", "poner", "x");
    cambiarConjunto(uno, "etiquetas", "quitar", "a");
    cambiarConjunto(dos, "etiquetas", "poner", "y");
    Y.applyUpdate(uno, Y.encodeStateAsUpdate(dos));
    Y.applyUpdate(dos, Y.encodeStateAsUpdate(uno));
    expect(leerCampos(uno).etiquetas.sort()).toEqual(["x", "y"]);
    expect(leerCampos(dos).etiquetas.sort()).toEqual(["x", "y"]);
  });

  it("qué se valida: una etiqueta sin espacios ni «:» ni vacía; un alias sin tabuladores ni saltos ni vacío", () => {
    for (const malo of ["", "a b", "a:b", "a\tb", "a\nb"])
      expect(() => {
        validarConjunto("etiquetas", malo);
      }, malo).toThrow(CampoInvalido);
    validarConjunto("etiquetas", "año-2026_ñ");
    for (const malo of ["", "a\tb", "a\nb", "a\rb"])
      expect(() => {
        validarConjunto("alias", malo);
      }, malo).toThrow(CampoInvalido);
    validarConjunto("alias", 'Con espacios y "comillas" \\ barra');
  });
});

describe("los alias en el formato de org-roam (ROAM_ALIASES)", () => {
  it("se leen como org-roam: separados por espacios, entre comillas con «\\» delante de comillas y barras", () => {
    const valores = (t: string) => leerAlias(t).map((a) => a.valor);
    expect(valores('"Foo Bar" baz')).toEqual(["Foo Bar", "baz"]);
    expect(valores('  uno   "dos tres"  ')).toEqual(["uno", "dos tres"]);
    expect(valores('"a \\"q\\" b" "c\\\\d"')).toEqual(['a "q" b', "c\\d"]);
    expect(valores("")).toEqual([]);
  });

  it("lo que se escribe se vuelve a leer igual, con cualquier alias válido", () => {
    const alias = fc
      .array(fc.constantFrom("a", "Ñ", " ", '"', "\\", "x", "𝄞", "\u00a0", "\u3000"), {
        minLength: 1,
        maxLength: 8,
      })
      .map((xs) => xs.join(""));
    fc.assert(
      fc.property(fc.array(alias, { maxLength: 5 }), (lista) => {
        const texto = lista.map(escribirAlias).join(" ");
        expect(leerAlias(texto).map((a) => a.valor)).toEqual(lista);
      }),
    );
    // Sin nada que lo pida, sin comillas (como org-roam).
    expect(escribirAlias("simple")).toBe("simple");
    expect(escribirAlias("dos palabras")).toBe('"dos palabras"');
  });
});

describe("org-literal-v1: lo que pide la exportación de MAE", () => {
  it("una etiqueta en un nodo sin línea #+filetags: la pone; quitar la última la deja", () => {
    const doc = docCon([], { has_filetags_line: false });
    const nodo = nodoDe(doc);
    nodo.cambiarConjunto("etiquetas", "poner", "nueva");
    expect(cabecera(nodo.doc)["has_filetags_line"]).toBe(true);
    nodo.cambiarConjunto("etiquetas", "quitar", "nueva");
    expect(leerCampos(nodo.doc).etiquetas).toEqual([]);
    expect(cabecera(nodo.doc)["has_filetags_line"]).toBe(true);
  });

  it("un alias va a ROAM_ALIASES (nunca al Y.Array), y la clave nueva, al final de property_order", () => {
    const doc = docCon([], {});
    const nodo = nodoDe(doc);
    nodo.cambiarConjunto("alias", "poner", "Año pasado");
    expect(props(nodo.doc)["ROAM_ALIASES"]).toBe('"Año pasado"');
    expect(cabecera(nodo.doc)["property_order"]).toEqual(["ID", "ROAM_ALIASES"]);
    expect(nodo.doc.getMap("node").has("aliases")).toBe(false);
    expect(nodo.campos.alias).toEqual(["Año pasado"]);
    // Otra vez, la clave no se repite.
    nodo.cambiarConjunto("alias", "poner", "otro");
    expect(cabecera(nodo.doc)["property_order"]).toEqual(["ID", "ROAM_ALIASES"]);
    expect(props(nodo.doc)["ROAM_ALIASES"]).toBe('"Año pasado" otro');
  });

  it("poner añade al final sin tocar lo que había; quitar corta solo ese alias", () => {
    const doc = docCon([], { alias: 'uno  "dos tres"   "cuatro"' });
    const nodo = nodoDe(doc);
    expect(nodo.campos.alias).toEqual(["uno", "dos tres", "cuatro"]);
    nodo.cambiarConjunto("alias", "poner", "cinco");
    expect(props(nodo.doc)["ROAM_ALIASES"]).toBe('uno  "dos tres"   "cuatro" cinco');
    nodo.cambiarConjunto("alias", "quitar", "dos tres");
    expect(props(nodo.doc)["ROAM_ALIASES"]).toBe('uno   "cuatro" cinco');
    nodo.cambiarConjunto("alias", "quitar", "uno");
    expect(props(nodo.doc)["ROAM_ALIASES"]).toBe('"cuatro" cinco');
    nodo.cambiarConjunto("alias", "quitar", "cinco");
    nodo.cambiarConjunto("alias", "quitar", "cuatro");
    // Quitar el último deja la propiedad vacía (el cambio más pequeño en el fichero).
    expect(props(nodo.doc)["ROAM_ALIASES"]).toBe("");
    expect(cabecera(nodo.doc)["property_order"]).toEqual(["ID", "ROAM_ALIASES"]);
  });

  it("en una KB nativa, los alias van al Y.Array y no tocan props", () => {
    const nodo = nodoDe(docCon([]));
    nodo.cambiarConjunto("alias", "poner", "uno");
    expect((nodo.doc.getMap("node").get("aliases") as Y.Array<string>).toArray()).toEqual(["uno"]);
    expect(props(nodo.doc)).toEqual({});
  });
});

describe("los alias de org-roam: lo que encontró la revisión", () => {
  it("un espacio duro (U+00A0) o U+3000 no separa alias, como en org-roam (\\s- de Emacs)", () => {
    expect(leerAlias("a\u00a0b c\u3000d").map((a) => a.valor)).toEqual(["a\u00a0b", "c\u3000d"]);
    const nodo = nodoDe(docCon([], {}));
    nodo.cambiarConjunto("alias", "poner", "a\u00a0b");
    expect(nodo.campos.alias).toEqual(["a\u00a0b"]);
    // Otra vez, no se repite.
    nodo.cambiarConjunto("alias", "poner", "a\u00a0b");
    expect(props(nodo.doc)["ROAM_ALIASES"]).toBe("a\u00a0b");
  });

  it("quitar uno no deja pegados a los de los lados (serían otro alias)", () => {
    const nodo = nodoDe(docCon([], { alias: 'x "a b"c' }));
    expect(nodo.campos.alias).toEqual(["x", "a b", "c"]);
    nodo.cambiarConjunto("alias", "quitar", "a b");
    expect(props(nodo.doc)["ROAM_ALIASES"]).toBe("x c");
    expect(nodo.campos.alias).toEqual(["x", "c"]);
    // Un espacio duro no separa: tampoco cuenta como espacio al quitar.
    const duro = nodoDe(docCon([], { alias: 'x "a b"\u00a0c' }));
    duro.cambiarConjunto("alias", "quitar", "a b");
    expect(duro.campos.alias).toEqual(["x", "\u00a0c"]);
  });

  it("una propiedad que org-roam no lee igual (comilla sin cerrar, otro escape) no se cambia, y el nodo sigue", () => {
    for (const malo of ['uno "dos', '"a\\nb" c']) {
      const nodo = nodoDe(docCon([], { alias: malo }));
      expect(() => {
        nodo.cambiarConjunto("alias", "poner", "nuevo");
      }, malo).toThrow(CampoInvalido);
      expect(props(nodo.doc)["ROAM_ALIASES"]).toBe(malo);
      expect(nodo.pendiente()).toBeUndefined();
      expect(nodo.bloqueado).toBeUndefined();
    }
    expect(aliasLegibles('uno "dos tres" "a \\" b \\\\"')).toBe(true);
  });

  it("la propiedad entera no puede pasar del tope del nodo (crece con cada alias)", () => {
    const nodo = nodoDe(docCon([], { alias: "abcdefgh" }), 10);
    expect(() => {
      nodo.cambiarConjunto("alias", "poner", "ij");
    }).toThrow(CampoInvalido);
    expect(props(nodo.doc)["ROAM_ALIASES"]).toBe("abcdefgh");
    expect(nodo.bloqueado).toBeUndefined();
    nodo.cambiarConjunto("alias", "poner", "i");
    expect(props(nodo.doc)["ROAM_ALIASES"]).toBe("abcdefgh i");
  });
});

describe("NodoCompartido: etiquetas y alias", () => {
  it("poner escribe solo el valor, con el identificador del nodo, y avisa; lo que ya está, nada", () => {
    const nodo = nodoDe(docCon(["a"]));
    let avisos = 0;
    nodo.alCambiarCampos(() => avisos++);
    nodo.cambiarConjunto("etiquetas", "poner", "a");
    expect(nodo.pendiente()).toBeUndefined();
    expect(avisos).toBe(0);
    nodo.cambiarConjunto("etiquetas", "poner", "b");
    expect(avisos).toBe(1);
    const p = nodo.pendiente()?.update;
    expect(opsDe(p)).toEqual({ insertados: 1, borrados: 0 });
    expect(new Set(Y.decodeUpdate(p ?? new Uint8Array()).structs.map((s) => s.id.client))).toEqual(
      new Set([ID_A]),
    );
    expect(nodo.campos.etiquetas).toEqual(["a", "b"]);
  });

  it("un cambio remoto de las etiquetas avisa a los campos", () => {
    const doc = docCon(["a"]);
    const nodo = nodoDe(doc);
    const vistos: string[][] = [];
    nodo.alCambiarCampos(() => vistos.push(nodo.campos.etiquetas));
    nodo.aplicarRemoto(
      deOtro(doc, (d) => {
        cambiarConjunto(d, "etiquetas", "poner", "r");
      }),
    );
    expect(vistos).toEqual([["a", "r"]]);
  });

  it("de solo lectura, parado, sin dónde escribir o con lo que no se puede llevar: no se escribe nada", () => {
    const nodo = nodoDe(docCon([]));
    nodo.ponerSoloLectura(true);
    expect(() => {
      nodo.cambiarConjunto("etiquetas", "poner", "a");
    }).toThrow(NodoSoloLectura);
    nodo.ponerSoloLectura(false);
    expect(() => {
      nodo.cambiarConjunto("etiquetas", "poner", "a b");
    }).toThrow(CampoInvalido);
    expect(nodo.pendiente()).toBeUndefined();
    const sinArray = docCon([]);
    sinArray.getMap("node").delete("tags");
    expect(() => {
      nodoDe(sinArray).cambiarConjunto("etiquetas", "poner", "a");
    }).toThrow(CampoInvalido);
    nodo.detener("detenido", "prueba");
    expect(() => {
      nodo.cambiarConjunto("etiquetas", "poner", "a");
    }).toThrow(NodoBloqueado);
  });

  it("un valor que pasaría del tope del nodo no se escribe, y el nodo sigue", () => {
    const nodo = nodoDe(docCon([]), 4);
    expect(() => {
      nodo.cambiarConjunto("alias", "poner", "12345");
    }).toThrow(CampoInvalido);
    expect(nodo.bloqueado).toBeUndefined();
    nodo.cambiarConjunto("alias", "poner", "1234");
    expect(nodo.campos.alias).toEqual(["1234"]);
  });
});

describe("NodoCompartido: los conjuntos al reautorizar", () => {
  it("lo no enviado se reautoriza con el identificador nuevo, sin pisar lo que pusieron otros", () => {
    const doc = docCon(["a", "b"], { alias: "uno", has_filetags_line: true });
    const nodo = nodoDe(doc);
    nodo.cambiarConjunto("etiquetas", "poner", "mía");
    nodo.cambiarConjunto("etiquetas", "quitar", "a");
    nodo.cambiarConjunto("alias", "poner", "dos");
    const ID_NUEVO = idClienteKb("SHA256:huella-de-a", 5n);
    nodo.cambiarIdCliente(ID_NUEVO);
    // Mientras, en MAE, otro puso una etiqueta.
    const mae = new Y.Doc();
    Y.applyUpdate(mae, Y.encodeStateAsUpdate(doc));
    mae.clientID = 77;
    cambiarConjunto(mae, "etiquetas", "poner", "suya");
    nodo.reautorizar(aBase64(Y.encodeStateAsUpdate(mae)), nodo.epocaPorReautorizar);
    expect(nodo.bloqueado).toBeUndefined();
    const p = nodo.pendiente()?.update;
    expect(new Set(Y.decodeUpdate(p ?? new Uint8Array()).structs.map((s) => s.id.client))).toEqual(
      new Set([ID_NUEVO]),
    );
    Y.applyUpdate(mae, p ?? new Uint8Array());
    expect(leerCampos(mae).etiquetas.sort()).toEqual(["b", "mía", "suya"]);
    expect(leerCampos(mae).alias).toEqual(["uno", "dos"]);
    expect(props(mae)["ROAM_ALIASES"]).toBe("uno dos");
  });

  it("la línea de las etiquetas también se reautoriza", () => {
    const doc = docCon([], { has_filetags_line: false });
    const nodo = nodoDe(doc);
    nodo.cambiarConjunto("etiquetas", "poner", "x");
    nodo.cambiarIdCliente(idClienteKb("SHA256:huella-de-a", 6n));
    nodo.reautorizar(estadoBase64(doc), nodo.epocaPorReautorizar);
    const mae = new Y.Doc();
    Y.applyUpdate(mae, Y.encodeStateAsUpdate(doc));
    Y.applyUpdate(mae, nodo.pendiente()?.update ?? new Uint8Array());
    expect(leerCampos(mae).etiquetas).toEqual(["x"]);
    expect(cabecera(mae)["has_filetags_line"]).toBe(true);
  });

  it("lo que MAE ya tenía (se perdió la respuesta) no se duplica, y un repetido de antes sigue", () => {
    const doc = docCon(["a", "a"]);
    const nodo = nodoDe(doc);
    nodo.cambiarConjunto("etiquetas", "poner", "b");
    const mae = new Y.Doc();
    Y.applyUpdate(mae, Y.encodeStateAsUpdate(doc));
    Y.applyUpdate(mae, nodo.pendiente()?.update ?? new Uint8Array());
    nodo.cambiarIdCliente(idClienteKb("SHA256:huella-de-a", 7n));
    nodo.reautorizar(aBase64(Y.encodeStateAsUpdate(mae)), nodo.epocaPorReautorizar);
    expect(nodo.pendiente()).toBeUndefined();
    expect(tags(nodo.doc)).toEqual(["a", "a", "b"]);
  });
});
