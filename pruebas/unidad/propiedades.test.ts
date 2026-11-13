// SPDX-License-Identifier: GPL-3.0-or-later
// Las propiedades (ADR-0016, enmienda 2, con las reglas de MAE del 2026-11-13): =props=, un
// Y.Map de textos; en una KB org-literal-v1, su orden es =org_header.property_order= y ID, KIND y
// ROAM_ALIASES son de MAE; en una nativa, ID, KIND y ALIASES no pueden ser propiedades y las claves se
// guardan en minúsculas. Con varias pestañas: pruebas/unidad/pestanas.test.ts; contra el demonio de
// verdad: pruebas/entorno/editor.test.ts y la siembra (pruebas/entorno/siembra-org.test.ts).
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { aBase64 } from "../../src/comun/base64.ts";
import { docNodo, estadoBase64, idClienteKb } from "../../src/demonio/kb.ts";
import {
  CampoInvalido,
  comprobarPropiedad,
  leerCampos,
  ponerPropiedad,
} from "../../src/editor/campos.ts";
import { NodoBloqueado, NodoCompartido, NodoSoloLectura } from "../../src/editor/nodo.ts";

const ID_A = idClienteKb("SHA256:huella-de-a", 0n);

/** Un nodo con `props`; con `orden`, de una KB org-literal-v1 con ese property_order. */
function docCon(props: Record<string, unknown> = {}, orden?: string[]): Y.Doc {
  const doc = docNodo({ id: "n", titulo: "t", cuerpo: "cuerpo", creado: "0" }, 1);
  doc.transact(() => {
    const nodo = doc.getMap("node");
    const p = nodo.get("props") as Y.Map<unknown>;
    for (const [k, v] of Object.entries(props)) p.set(k, v);
    if (orden) {
      const h = new Y.Map<unknown>();
      nodo.set("org_header", h);
      h.set("property_order", Y.Array.from(orden));
      h.set("has_title_line", true);
      h.set("has_filetags_line", false);
    }
  });
  return doc;
}

const nodoDe = (doc: Y.Doc) => new NodoCompartido(estadoBase64(doc), ID_A, 0);
const props = (d: Y.Doc) => (d.getMap("node").get("props") as Y.Map<unknown>).toJSON();
const orden = (d: Y.Doc) =>
  (
    (d.getMap("node").get("org_header") as Y.Map<unknown>).get("property_order") as Y.Array<string>
  ).toArray();
const rechaza = (org: boolean, claves: string[], clave: string, valor: string | null) => () => {
  comprobarPropiedad(org, claves, clave, valor);
};

describe("las propiedades en el Y.Doc", () => {
  it("se leen: en una KB nativa por orden alfabético; en una org-literal-v1, por property_order y luego las demás; las de MAE, marcadas; lo que no es texto no cuenta", () => {
    const nativa = leerCampos(docCon({ zeta: "z", alfa: "a", raro: 3, roam_aliases: "r" }));
    // En una nativa ninguna es de MAE (ROAM_ALIASES es una propiedad más).
    expect(nativa.propiedades).toEqual([
      { clave: "alfa", valor: "a", deMae: false },
      { clave: "roam_aliases", valor: "r", deMae: false },
      { clave: "zeta", valor: "z", deMae: false },
    ]);
    const org = leerCampos(
      docCon({ ID: "n", Zeta: "z", KIND: "nota", ROAM_ALIASES: "x", Beta: "b", Alfa: "a" }, [
        "ID",
        "Zeta",
        "FALTA",
        "KIND",
        "ROAM_ALIASES",
        "Zeta",
      ]),
    );
    expect(org.propiedades.map((p) => [p.clave, p.deMae])).toEqual([
      ["ID", true],
      ["Zeta", false],
      ["KIND", true],
      ["ROAM_ALIASES", true],
      ["Alfa", false],
      ["Beta", false],
    ]);
  });

  it("qué se acepta: la clave sin espacios ni «:», sin «+» al final, ni END ni PROPERTIES; el valor de una línea", () => {
    expect(rechaza(false, [], "color", "rojo")).not.toThrow();
    expect(rechaza(false, [], "", "x")).toThrow(CampoInvalido);
    expect(rechaza(false, [], "dos palabras", "x")).toThrow(/espacios/);
    expect(rechaza(false, [], "a:b", "x")).toThrow(CampoInvalido);
    // Blancos de Emacs que \s no cubre, y caracteres de control (MAE).
    for (const c of ["\u200b", "\u0085", "\0", "\u001b", "\u007f", "\u2028", "\u3000"])
      expect(rechaza(false, [], `a${c}b`, "x"), JSON.stringify(c)).toThrow(CampoInvalido);
    expect(rechaza(false, [], "a\u2060b", "x")).not.toThrow();
    expect(rechaza(false, [], "a b", "x")).toThrow(CampoInvalido);
    expect(rechaza(false, [], "suma+", "x")).toThrow(/«\+»/);
    expect(rechaza(true, ["ID"], "end", "x")).toThrow(/cajón/);
    expect(rechaza(true, ["ID"], "Properties", "x")).toThrow(/cajón/);
    expect(rechaza(false, [], "color", "a\nb")).toThrow(/una sola línea/);
    expect(rechaza(false, [], "color", "a\rb")).toThrow(/una sola línea/);
    // Los espacios y tabuladores de los lados se quitan; otro espacio en un borde, no.
    expect(rechaza(false, [], "color", " \trojo\t ")).not.toThrow();
    expect(rechaza(false, [], "color", "\u0085rojo")).toThrow(/otro tipo/);
    expect(rechaza(true, ["ID"], "Color", "ro\0jo")).toThrow(/nulo/);
    // Dentro del valor, lo demás pasa (MAE no lo parte).
    expect(rechaza(false, [], "color", "ro\u0085jo\u2028x")).not.toThrow();
    expect(rechaza(false, [], "color", " rojo")).toThrow(/otro tipo/);
    expect(rechaza(false, [], "color", "rojo ")).toThrow(/otro tipo/);
  });

  it("las de MAE no se cambian: en una KB org-literal-v1, ID, KIND y ROAM_ALIASES; en una nativa, ID, KIND y ALIASES no son propiedades", () => {
    for (const c of ["ID", "kind", "Roam_Aliases"]) {
      expect(rechaza(true, ["ID"], c, "x")).toThrow(CampoInvalido);
      expect(rechaza(true, ["ID"], c, null)).toThrow(CampoInvalido);
    }
    expect(rechaza(true, ["ID"], "ROAM_ALIASES", "x")).toThrow(/alias/);
    for (const c of ["id", "KIND", "Aliases"]) {
      expect(rechaza(false, [], c, "x")).toThrow(/campo del nodo/);
    }
    // En una nativa, ALIASES sí es de MAE; ROAM_ALIASES, una más. En una org-literal-v1, al revés.
    expect(rechaza(false, [], "roam_aliases", "x")).not.toThrow();
    expect(rechaza(true, ["ID"], "ALIASES", "x")).not.toThrow();
    expect(rechaza(true, ["ID"], "CUSTOM_ID", "x")).not.toThrow();
    expect(rechaza(false, [], "created", "x")).not.toThrow();
  });

  it("las claves no distinguen mayúsculas: una nueva que solo se diferencia en eso no se acepta; en una nativa se guarda en minúsculas", () => {
    expect(rechaza(true, ["ID", "Color"], "COLOR", "x")).toThrow(/ya hay una propiedad Color/);
    expect(rechaza(true, ["ID", "Color"], "Color", "x")).not.toThrow();
    // En una nativa «COLOR» se guarda «color»: es la misma, no otra.
    expect(rechaza(false, ["color"], "COLOR", "x")).not.toThrow();
    expect(rechaza(false, ["Color"], "color", "x")).toThrow(/ya hay/);
  });

  it("una clave que ya está se usa tal cual: en una nativa con una que MAE tuviera con mayúsculas, se cambia y se quita esa (no otra en minúsculas)", () => {
    expect(rechaza(false, ["Foo"], "Foo", "x")).not.toThrow();
    expect(rechaza(false, ["Foo"], "Foo", null)).not.toThrow();
    expect(rechaza(false, ["Foo"], "foo", "x")).toThrow(/ya hay una propiedad Foo/);
    const nodo = nodoDe(docCon({ Foo: "a" }));
    nodo.ponerPropiedad("Foo", "b");
    expect(props(nodo.doc)).toEqual({ Foo: "b" });
    nodo.ponerPropiedad("Foo", null);
    expect(props(nodo.doc)).toEqual({});
  });

  it("un valor vacío: vale en una KB org-literal-v1 (=:CLAVE:=), no en una nativa (MAE no lo vuelve a leer)", () => {
    expect(rechaza(true, ["ID"], "Nota", "")).not.toThrow();
    expect(rechaza(true, ["ID"], "Nota", "  ")).not.toThrow();
    expect(rechaza(false, [], "nota", "")).toThrow(/vacío/);
    expect(rechaza(false, [], "nota", " \t")).toThrow(/vacío/);
  });

  it("poner escribe el valor; quitar borra la clave; lo que ya está así no escribe nada", () => {
    const doc = docCon();
    expect(ponerPropiedad(doc, "color", "rojo")).toBe(true);
    expect(props(doc)).toEqual({ color: "rojo" });
    expect(ponerPropiedad(doc, "color", "rojo")).toBe(false);
    expect(ponerPropiedad(doc, "color", "azul")).toBe(true);
    expect(ponerPropiedad(doc, "color", null)).toBe(true);
    expect(props(doc)).toEqual({});
    expect(ponerPropiedad(doc, "color", null)).toBe(false);
  });

  it("en una KB org-literal-v1: una clave nueva va al final de property_order; cambiar el valor no lo toca; quitar la quita de ahí (todas las veces)", () => {
    const doc = docCon({ ID: "n", Color: "rojo" }, ["ID", "Color"]);
    expect(ponerPropiedad(doc, "Nota", "")).toBe(true);
    expect(orden(doc)).toEqual(["ID", "Color", "Nota"]);
    expect(ponerPropiedad(doc, "Color", "azul")).toBe(true);
    expect(orden(doc)).toEqual(["ID", "Color", "Nota"]);
    // Una clave que estaba en el cajón pero no en el orden: cambiar su valor no la añade.
    const suelta = docCon({ ID: "n", Suelta: "1" }, ["ID"]);
    expect(ponerPropiedad(suelta, "Suelta", "2")).toBe(true);
    expect(orden(suelta)).toEqual(["ID"]);
    const repe = docCon({ ID: "n", Color: "rojo" }, ["Color", "ID", "Color"]);
    expect(ponerPropiedad(repe, "Color", null)).toBe(true);
    expect(orden(repe)).toEqual(["ID"]);
    expect(props(repe)).toEqual({ ID: "n" });
    // Solo en el orden (sin estar en el cajón): quitarla lo limpia.
    const huerfana = docCon({ ID: "n" }, ["ID", "Vieja"]);
    expect(ponerPropiedad(huerfana, "Vieja", null)).toBe(true);
    expect(orden(huerfana)).toEqual(["ID"]);
  });

  it("dos que ponen la misma a la vez: gana uno, el mismo en los dos", () => {
    const base = docCon({ color: "rojo" });
    const uno = new Y.Doc();
    const dos = new Y.Doc();
    Y.applyUpdate(uno, Y.encodeStateAsUpdate(base));
    Y.applyUpdate(dos, Y.encodeStateAsUpdate(base));
    ponerPropiedad(uno, "color", "azul");
    ponerPropiedad(dos, "color", "verde");
    Y.applyUpdate(uno, Y.encodeStateAsUpdate(dos));
    Y.applyUpdate(dos, Y.encodeStateAsUpdate(uno));
    expect(props(uno)).toEqual(props(dos));
  });
});

describe("NodoCompartido: las propiedades", () => {
  it("pone y avisa, con la clave y el valor como se guardan aunque la pestaña no los diera así", () => {
    const nodo = nodoDe(docCon());
    let avisos = 0;
    nodo.alCambiarCampos(() => avisos++);
    nodo.ponerPropiedad("Color", "  rojo\t");
    expect(avisos).toBe(1);
    expect(props(nodo.doc)).toEqual({ color: "rojo" });
    nodo.ponerPropiedad("color", "rojo");
    expect(avisos).toBe(1);
    nodo.ponerPropiedad("COLOR", null);
    expect(props(nodo.doc)).toEqual({});
    // En una org-literal-v1, la clave como se escribe.
    const org = nodoDe(docCon({ ID: "n" }, ["ID"]));
    org.ponerPropiedad("Color", " rojo ");
    expect(props(org.doc)).toEqual({ ID: "n", Color: "rojo" });
    expect(orden(org.doc)).toEqual(["ID", "Color"]);
  });

  it("de solo lectura, parado, de MAE, que no se puede llevar o que pasa del tope: nada, y el nodo sigue", () => {
    const nodo = nodoDe(docCon());
    nodo.ponerSoloLectura(true);
    expect(() => {
      nodo.ponerPropiedad("color", "rojo");
    }).toThrow(NodoSoloLectura);
    nodo.ponerSoloLectura(false);
    expect(() => {
      nodo.ponerPropiedad("id", "otro");
    }).toThrow(CampoInvalido);
    expect(() => {
      nodo.ponerPropiedad("color", "");
    }).toThrow(CampoInvalido);
    const org = nodoDe(docCon({ ID: "n" }, ["ID"]));
    expect(() => {
      org.ponerPropiedad("ID", null);
    }).toThrow(CampoInvalido);
    expect(props(org.doc)).toEqual({ ID: "n" });
    const corto = new NodoCompartido(estadoBase64(docCon()), ID_A, 8);
    expect(() => {
      corto.ponerPropiedad("color", "ñññññ");
    }).toThrow(CampoInvalido);
    for (const n of [nodo, org, corto]) {
      expect(n.pendiente()).toBeUndefined();
      expect(n.bloqueado).toBeUndefined();
    }
    nodo.detener("detenido", "prueba");
    expect(() => {
      nodo.ponerPropiedad("color", "rojo");
    }).toThrow(NodoBloqueado);
  });

  it("al reautorizar: lo no enviado (poner, cambiar y quitar) se escribe con el identificador nuevo, con su sitio en property_order", () => {
    const doc = docCon({ ID: "n", Vieja: "v", Color: "rojo" }, ["ID", "Vieja", "Color"]);
    const nodo = nodoDe(doc);
    nodo.ponerPropiedad("Nota", "hola");
    nodo.ponerPropiedad("Color", "azul");
    nodo.ponerPropiedad("Vieja", null);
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
    expect(props(mae)).toEqual({ ID: "n", Color: "azul", Nota: "hola" });
    expect(orden(mae)).toEqual(["ID", "Color", "Nota"]);
    expect(leerCampos(mae).titulo).toBe("¡t");
  });
});
