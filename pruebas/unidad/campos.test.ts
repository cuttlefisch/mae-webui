// SPDX-License-Identifier: GPL-3.0-or-later
// Los campos tipados (ADR-0016): src/editor/campos.ts, el título en el nodo compartido
// (NodoCompartido.ponerTitulo, la reautorización) y la cabecera de la página (src/editor/cabecera.ts).
// Con varias pestañas y el demonio de mentira: pruebas/unidad/pestanas.test.ts; contra el demonio de
// verdad: pruebas/entorno/editor.test.ts.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { aBase64 } from "../../src/comun/base64.ts";
import { docNodo, estadoBase64, idClienteKb } from "../../src/demonio/kb.ts";
import { montarCabecera, type CampoTexto } from "../../src/editor/cabecera.ts";
import {
  aplicarACadena,
  CampoInvalido,
  cambioSobre,
  diferencia,
  igualarCampos,
  marcarLineaDeTitulo,
  MAX_COMPARAR,
  validarTitulo,
} from "../../src/editor/campos.ts";
import {
  NodoBloqueado,
  NodoCompartido,
  NodoSoloLectura,
  TOPE_CUERPO_NODO,
} from "../../src/editor/nodo.ts";
import type { NodoEnPestana } from "../../src/editor/pestana.ts";

const ID_A = idClienteKb("SHA256:huella-de-a", 0n);

const titulo = (doc: Y.Doc) => (doc.getMap("node").get("title") as Y.Text).toJSON();
const cuerpo = (doc: Y.Doc) => (doc.getMap("node").get("body") as Y.Text).toJSON();

/** Un nodo con su título; con `cabecera`, de una KB org-literal-v1 (con =org_header=). */
function docCon(t: string, cabecera?: { has_title_line: boolean }): Y.Doc {
  const doc = docNodo({ id: "n", titulo: t, cuerpo: "cuerpo", creado: "0" }, 1);
  if (cabecera) {
    doc.transact(() => {
      const h = new Y.Map<unknown>();
      doc.getMap("node").set("org_header", h);
      h.set("property_order", Y.Array.from(["ID"]));
      h.set("has_title_line", cabecera.has_title_line);
      h.set("has_filetags_line", false);
    });
  }
  return doc;
}

const nodoDe = (doc: Y.Doc, tope = TOPE_CUERPO_NODO) =>
  new NodoCompartido(estadoBase64(doc), ID_A, tope);

/** Lo que pasa a MAE de un cambio: cuántos caracteres inserta y si borra algo. */
function opsDe(u: Uint8Array | undefined) {
  const d = Y.decodeUpdate(u ?? new Uint8Array());
  let insertados = 0;
  for (const st of d.structs) insertados += st.length;
  let borrados = 0;
  for (const tramos of d.ds.clients.values()) for (const t of tramos) borrados += t.len;
  return { insertados, borrados };
}

/** Un texto con caracteres de una y de dos unidades UTF-16 (pares sustitutos). */
const texto = fc
  .array(fc.constantFrom("a", "b", "ñ", " ", "𝄞", "😀", "🙂", "𝘀"), { maxLength: 40 })
  .map((xs) => xs.join(""));

const partePar = (s: string, i: number) => {
  const alta = s.charCodeAt(i - 1);
  const baja = s.charCodeAt(i);
  return alta >= 0xd800 && alta <= 0xdbff && baja >= 0xdc00 && baja <= 0xdfff;
};

/** El largo de la subsecuencia común más larga (programación dinámica, para comparar). */
function lcs(a: readonly string[], b: readonly string[]): number {
  const fila = new Array<number>(b.length + 1).fill(0);
  for (const x of a) {
    let diagonal = 0;
    for (let j = 1; j <= b.length; j++) {
      const arriba = fila[j] ?? 0;
      fila[j] = x === b[j - 1] ? diagonal + 1 : Math.max(arriba, fila[j - 1] ?? 0);
      diagonal = arriba;
    }
  }
  return fila[b.length] ?? 0;
}

describe("la diferencia mínima", () => {
  it("lleva de un texto al otro, sin partir nunca un par sustituto, con el mínimo de cambios", () => {
    fc.assert(
      fc.property(texto, texto, (a, b) => {
        const c = diferencia(a, b);
        expect(aplicarACadena(a, c)).toBe(b);
        const tramos: [number, number, number, number][] = [];
        c.iterChanges((da, ha, db, hb) => tramos.push([da, ha, db, hb]));
        // Mínimo: lo que conserva es una subsecuencia común más larga (por caracteres).
        let conservado = 0;
        let ultimo = 0;
        for (const [da, ha] of tramos) {
          conservado += Array.from(a.slice(ultimo, da)).length;
          ultimo = ha;
        }
        conservado += Array.from(a.slice(ultimo)).length;
        expect(conservado).toBe(lcs(Array.from(a), Array.from(b)));
        for (const [da, ha, db, hb] of tramos) {
          for (const i of [da, ha]) expect(partePar(a, i)).toBe(false);
          for (const i of [db, hb]) expect(partePar(b, i)).toBe(false);
        }
      }),
    );
  });

  it("solo toca lo que cambia: lo común al principio y al final se conserva", () => {
    const tramos: unknown[] = [];
    diferencia("Receta de pan", "Receta de masa de pan").iterChanges(
      (da, ha, _db, _hb, ins) => tramos.push([da, ha, ins.toString()]),
    );
    expect(tramos).toEqual([[10, 10, "masa de "]]);
    expect(diferencia("igual", "igual").empty).toBe(true);
  });

  it("con cambios en dos sitios, dos tramos; lo de en medio pasado de MAX_COMPARAR, uno", () => {
    const tramos = (a: string, b: string) => {
      const t: unknown[] = [];
      diferencia(a, b).iterChanges((da, ha, _db, _hb, ins) => t.push([da, ha, ins.toString()]));
      return t;
    };
    expect(tramos("uno dos", "¡uno dos!")).toEqual([
      [0, 0, "¡"],
      [7, 7, "!"],
    ]);
    // En el tope, aún carácter a carácter (lo de en medio: "x" + relleno + "y" contra "X" + ... ).
    const relleno = "a".repeat(MAX_COMPARAR / 2 - 2);
    expect(tramos(`x${relleno}y`, `X${relleno}Y`)).toHaveLength(2);
    // Uno más, un solo tramo.
    expect(tramos(`x${relleno}ay`, `X${relleno}aY`)).toEqual([
      [0, relleno.length + 3, `X${relleno}aY`],
    ]);
  });

  it("con dos caracteres de dos unidades que comparten la mitad baja, cambia el par entero", () => {
    // 😀 es D83D DE00 y 𝘀 es D835 DE00: comparten la mitad baja.
    const tramos: unknown[] = [];
    diferencia("x😀y", "x𝘀y").iterChanges((da, ha, _db, _hb, ins) =>
      tramos.push([da, ha, ins.toString()]),
    );
    expect(tramos).toEqual([[1, 3, "𝘀"]]);
  });

  it("con dos caracteres de dos unidades que comparten la mitad alta, cambia el par entero", () => {
    // 😀 es D83D DE00 y 🙂 es D83D DE42: comparten la mitad alta.
    const tramos: unknown[] = [];
    diferencia("x😀y", "x🙂y").iterChanges((da, ha, _db, _hb, ins) =>
      tramos.push([da, ha, ins.toString()]),
    );
    expect(tramos).toEqual([[1, 3, "🙂"]]);
  });
});

describe("un cambio sobre lo que escribieron otros", () => {
  it("si no se tocan, quedan los dos", () => {
    const c = cambioSobre("uno dos", "uno y dos", "uno dos tres");
    expect(aplicarACadena("uno dos tres", c)).toBe("uno y dos tres");
  });

  it("lo borrado por otro no vuelve; lo que se escribe dentro, sí queda", () => {
    const c = cambioSobre("uno dos tres", "uno dXos tres", "uno tres");
    expect(aplicarACadena("uno tres", c)).toBe("uno Xtres");
  });

  it("sin nada de otros, es la diferencia de la pestaña", () => {
    const c = cambioSobre("abc", "aXbc", "abc");
    expect(aplicarACadena("abc", c)).toBe("aXbc");
  });
});

describe("qué se valida", () => {
  it("un salto de línea no (sería otra línea del fichero); el tope del nodo tampoco", () => {
    expect(() => {
      validarTitulo("a\nb", 0);
    }).toThrow(CampoInvalido);
    expect(() => {
      validarTitulo("a\rb", 0);
    }).toThrow(CampoInvalido);
    expect(() => {
      validarTitulo("ñ".repeat(3), 5);
    }).toThrow(CampoInvalido);
    validarTitulo("ñ".repeat(2), 4);
    validarTitulo("x".repeat(100), 0);
  });
});

describe("org-literal-v1: la línea del título (ADR-093, enmienda 1)", () => {
  it("un título en un nodo sin línea la pone; vacío, no; sin org_header, no se crea", () => {
    const sin = docCon("", { has_title_line: false });
    marcarLineaDeTitulo(sin, "");
    expect((sin.getMap("node").get("org_header") as Y.Map<unknown>).get("has_title_line")).toBe(
      false,
    );
    marcarLineaDeTitulo(sin, "Nuevo");
    expect((sin.getMap("node").get("org_header") as Y.Map<unknown>).get("has_title_line")).toBe(
      true,
    );
    const otra = docCon("t");
    marcarLineaDeTitulo(otra, "Nuevo");
    expect(otra.getMap("node").has("org_header")).toBe(false);
  });

  it("igualar los campos lleva el título y la línea, sin crear org_header", () => {
    const desde = docCon("Título nuevo", { has_title_line: true });
    const hacia = new Y.Doc();
    Y.applyUpdate(hacia, Y.encodeStateAsUpdate(docCon("Título", { has_title_line: false })));
    hacia.transact(() => {
      igualarCampos(desde, hacia);
    });
    expect(titulo(hacia)).toBe("Título nuevo");
    expect((hacia.getMap("node").get("org_header") as Y.Map<unknown>).get("has_title_line")).toBe(
      true,
    );
    const sinCabecera = new Y.Doc();
    Y.applyUpdate(sinCabecera, Y.encodeStateAsUpdate(docCon("Título")));
    sinCabecera.transact(() => {
      igualarCampos(desde, sinCabecera);
    });
    expect(sinCabecera.getMap("node").has("org_header")).toBe(false);
  });
});

describe("NodoCompartido: el título", () => {
  it("se escribe como la diferencia mínima, con el identificador del nodo, y queda pendiente", () => {
    const nodo = nodoDe(docCon("Receta de pan"));
    const vistos: string[] = [];
    nodo.alCambiarCampos(() => vistos.push(nodo.campos.titulo));
    nodo.ponerTitulo("Receta de pan", "Receta de masa de pan");
    expect(nodo.campos.titulo).toBe("Receta de masa de pan");
    expect(vistos).toEqual(["Receta de masa de pan"]);
    const p = nodo.pendiente()?.update;
    // Solo lo insertado: nada se borra y se vuelve a escribir.
    expect(opsDe(p)).toEqual({ insertados: "masa de ".length, borrados: 0 });
    expect(new Set(Y.decodeUpdate(p ?? new Uint8Array()).structs.map((s) => s.id.client))).toEqual(
      new Set([ID_A]),
    );
    // El cuerpo no se toca.
    expect(nodo.autoridad.texto).toBe("cuerpo");
  });

  it("con una base atrasada no pisa lo que escribió otro entretanto", () => {
    const doc = docCon("uno dos");
    const nodo = nodoDe(doc);
    // Otro escribe al final.
    const otro = new Y.Doc();
    Y.applyUpdate(otro, Y.encodeStateAsUpdate(doc));
    otro.clientID = 31;
    const antes = Y.encodeStateVector(otro);
    (otro.getMap("node").get("title") as Y.Text).insert(7, " tres");
    const vistos: string[] = [];
    nodo.alCambiarCampos(() => vistos.push(nodo.campos.titulo));
    nodo.aplicarRemoto(aBase64(Y.encodeStateAsUpdate(otro, antes)));
    expect(vistos).toEqual(["uno dos tres"]);
    // La pestaña aún tenía "uno dos".
    nodo.ponerTitulo("uno dos", "uno y dos");
    expect(nodo.campos.titulo).toBe("uno y dos tres");
  });

  it("un cambio remoto del cuerpo no avisa a los campos", () => {
    const doc = docCon("t");
    const nodo = nodoDe(doc);
    let avisos = 0;
    nodo.alCambiarCampos(() => avisos++);
    const otro = new Y.Doc();
    Y.applyUpdate(otro, Y.encodeStateAsUpdate(doc));
    otro.clientID = 31;
    const antes = Y.encodeStateVector(otro);
    (otro.getMap("node").get("body") as Y.Text).insert(0, "x");
    nodo.aplicarRemoto(aBase64(Y.encodeStateAsUpdate(otro, antes)));
    expect(nodo.autoridad.texto).toBe("xcuerpo");
    expect(avisos).toBe(0);
  });

  it("de solo lectura, parado o con lo que un fichero org no puede llevar: no se escribe nada", () => {
    const nodo = nodoDe(docCon("t"));
    nodo.ponerSoloLectura(true);
    expect(() => {
      nodo.ponerTitulo("t", "u");
    }).toThrow(NodoSoloLectura);
    nodo.ponerSoloLectura(false);
    expect(() => {
      nodo.ponerTitulo("t", "a\nb");
    }).toThrow(CampoInvalido);
    expect(nodo.pendiente()).toBeUndefined();
    expect(nodo.bloqueado).toBeUndefined();
    nodo.detener("detenido", "prueba");
    expect(() => {
      nodo.ponerTitulo("t", "u");
    }).toThrow(NodoBloqueado);
    expect(nodo.campos.titulo).toBe("t");
  });

  it("un nodo sin título de texto se lee vacío, y escribirlo se rechaza sin parar el nodo", () => {
    const doc = docCon("t");
    doc.getMap("node").delete("title");
    const nodo = nodoDe(doc);
    expect(nodo.campos.titulo).toBe("");
    expect(() => {
      nodo.ponerTitulo("", "x");
    }).toThrow(CampoInvalido);
    expect(nodo.bloqueado).toBeUndefined();
  });

  it("un título que pasaría del tope del nodo no se escribe, y el nodo sigue", () => {
    const nodo = nodoDe(docCon("t"), 8);
    expect(() => {
      nodo.ponerTitulo("t", "123456789");
    }).toThrow(CampoInvalido);
    expect(nodo.pendiente()).toBeUndefined();
    expect(nodo.bloqueado).toBeUndefined();
    nodo.ponerTitulo("t", "12345678");
    expect(nodo.campos.titulo).toBe("12345678");
  });

  it("en una KB org-literal-v1, poner título a un nodo sin línea la pone en el mismo cambio", () => {
    const doc = docCon("", { has_title_line: false });
    const nodo = nodoDe(doc);
    nodo.ponerTitulo("", "Nuevo");
    const mae = new Y.Doc();
    Y.applyUpdate(mae, Y.encodeStateAsUpdate(doc));
    Y.applyUpdate(mae, nodo.pendiente()?.update ?? new Uint8Array());
    expect(titulo(mae)).toBe("Nuevo");
    expect((mae.getMap("node").get("org_header") as Y.Map<unknown>).get("has_title_line")).toBe(
      true,
    );
  });
});

describe("NodoCompartido: el título al reautorizar", () => {
  it("un título sin mandar se reautoriza con el identificador nuevo, sin pisar lo de otros", () => {
    const doc = docCon("uno dos", { has_title_line: false });
    const nodo = nodoDe(doc);
    nodo.ponerTitulo("uno dos", "uno y dos");
    const ID_NUEVO = idClienteKb("SHA256:huella-de-a", 5n);
    nodo.cambiarIdCliente(ID_NUEVO);
    expect(nodo.porReautorizar).toBe(true);
    // Mientras, en MAE, otro escribió en el título.
    const mae = new Y.Doc();
    Y.applyUpdate(mae, Y.encodeStateAsUpdate(doc));
    mae.clientID = 77;
    (mae.getMap("node").get("title") as Y.Text).insert(7, " tres");
    nodo.reautorizar(aBase64(Y.encodeStateAsUpdate(mae)), nodo.epocaPorReautorizar);
    expect(nodo.bloqueado).toBeUndefined();
    expect(nodo.campos.titulo).toBe("uno y dos tres");
    const p = nodo.pendiente()?.update;
    expect(new Set(Y.decodeUpdate(p ?? new Uint8Array()).structs.map((s) => s.id.client))).toEqual(
      new Set([ID_NUEVO]),
    );
    Y.applyUpdate(mae, p ?? new Uint8Array());
    expect(titulo(mae)).toBe("uno y dos tres");
    // La línea del título también se reautoriza.
    expect((mae.getMap("node").get("org_header") as Y.Map<unknown>).get("has_title_line")).toBe(
      true,
    );
    expect(cuerpo(mae)).toBe("cuerpo");
  });

  it("con el cuerpo y el título sin mandar, se reautorizan los dos", () => {
    const doc = docCon("t");
    const nodo = nodoDe(doc);
    nodo.ponerTitulo("t", "tt");
    nodo.empujar(nodo.autoridad.version, [
      {
        changes: diferencia("cuerpo", "cuerpo!"),
        clientID: "p",
      },
    ]);
    nodo.cambiarIdCliente(idClienteKb("SHA256:huella-de-a", 6n));
    nodo.reautorizar(estadoBase64(doc), nodo.epocaPorReautorizar);
    const mae = new Y.Doc();
    Y.applyUpdate(mae, Y.encodeStateAsUpdate(doc));
    Y.applyUpdate(mae, nodo.pendiente()?.update ?? new Uint8Array());
    expect([titulo(mae), cuerpo(mae)]).toEqual(["tt", "cuerpo!"]);
  });

  it("un título que MAE ya tenía (se perdió la respuesta) no se duplica", () => {
    const doc = docCon("t");
    const nodo = nodoDe(doc);
    nodo.ponerTitulo("t", "tx");
    const mae = new Y.Doc();
    Y.applyUpdate(mae, Y.encodeStateAsUpdate(doc));
    Y.applyUpdate(mae, nodo.pendiente()?.update ?? new Uint8Array());
    nodo.cambiarIdCliente(idClienteKb("SHA256:huella-de-a", 7n));
    nodo.reautorizar(aBase64(Y.encodeStateAsUpdate(mae)), nodo.epocaPorReautorizar);
    expect(nodo.campos.titulo).toBe("tx");
    expect(nodo.bloqueado).toBeUndefined();
    // Nada que mandar: MAE ya lo tiene.
    expect(nodo.pendiente()).toBeUndefined();
    expect(titulo(mae)).toBe("tx");
  });
});

/** Un <input> de mentira: valor, selección y oyentes. */
class CampoDeMentira implements CampoTexto {
  value = "";
  readOnly = false;
  selectionStart: number | null = 0;
  selectionEnd: number | null = 0;
  readonly atributos = new Map<string, string>();
  private readonly oyentes = new Map<string, (() => void)[]>();
  setSelectionRange(desde: number, hasta: number): void {
    this.selectionStart = desde;
    this.selectionEnd = hasta;
  }
  addEventListener(tipo: string, f: () => void): void {
    this.oyentes.set(tipo, [...(this.oyentes.get(tipo) ?? []), f]);
  }
  setAttribute(nombre: string, valor: string): void {
    this.atributos.set(nombre, valor);
  }
  /** Quien escribe: el valor nuevo con el cursor al final de lo escrito, y el evento. */
  escribir(pos: number, s: string): void {
    this.value = this.value.slice(0, pos) + s + this.value.slice(pos);
    this.selectionStart = this.selectionEnd = pos + s.length;
    this.lanzar("input");
  }
  lanzar(tipo: string): void {
    for (const f of this.oyentes.get(tipo) ?? []) f();
  }
}

/** Un controlador de pestaña de mentira: el título y lo que se le pide. */
function pestanaDeMentira(inicial: string) {
  const pedidos: [string, string][] = [];
  const n = {
    titulo: inicial,
    modo: { soloLectura: false } as NodoEnPestana["modo"],
    alCambiarTitulo: () => undefined,
    editarTitulo(antes: string, despues: string) {
      pedidos.push([antes, despues]);
      n.titulo = aplicarACadena(n.titulo, cambioSobre(antes, despues, n.titulo));
    },
  };
  return { n, pedidos, nodo: n as unknown as NodoEnPestana };
}

describe("la cabecera de la página", () => {
  it("lo que llega de otro se pinta sin mover el cursor de quien escribe", () => {
    const { n, nodo } = pestanaDeMentira("uno dos");
    const campo = new CampoDeMentira();
    montarCabecera(campo, nodo, () => true);
    expect(campo.value).toBe("uno dos");
    campo.setSelectionRange(4, 4);
    n.titulo = "¡uno dos!";
    n.alCambiarTitulo();
    expect(campo.value).toBe("¡uno dos!");
    expect([campo.selectionStart, campo.selectionEnd]).toEqual([5, 5]);
  });

  it("mientras se compone un carácter no se toca el campo, y lo que llegó no se deshace después", () => {
    const { n, nodo, pedidos } = pestanaDeMentira("uno");
    const campo = new CampoDeMentira();
    montarCabecera(campo, nodo, () => true);
    campo.lanzar("compositionstart");
    campo.escribir(3, "ñ");
    // Llega lo de otro mientras se compone: el campo sigue con lo que enseña quien escribe.
    n.titulo = "¡" + n.titulo;
    n.alCambiarTitulo();
    expect(campo.value).toBe("unoñ");
    campo.escribir(4, "a");
    campo.lanzar("compositionend");
    // Lo de otro sigue, y lo escrito también; cada cambio, sobre lo que el campo enseñaba.
    expect(n.titulo).toBe("¡unoña");
    expect(campo.value).toBe("¡unoña");
    expect(pedidos).toEqual([
      ["uno", "unoñ"],
      ["unoñ", "unoña"],
    ]);
  });

  it("si el último «input» llega después de «compositionend», lo compuesto no se pierde", () => {
    const { n, nodo } = pestanaDeMentira("Uno m");
    const campo = new CampoDeMentira();
    montarCabecera(campo, nodo, () => true);
    campo.lanzar("compositionstart");
    // El navegador cambia el valor y cierra la composición antes de dar el «input».
    campo.value = "Uno má";
    campo.lanzar("compositionend");
    campo.lanzar("input");
    expect(n.titulo).toBe("Uno má");
    expect(campo.value).toBe("Uno má");
  });

  it("perder el foco a media composición (sin «compositionend») no deja el campo sin pintar", () => {
    const { n, nodo } = pestanaDeMentira("uno");
    const campo = new CampoDeMentira();
    montarCabecera(campo, nodo, () => true);
    campo.lanzar("compositionstart");
    campo.escribir(3, "ñ");
    campo.lanzar("blur");
    n.titulo = "¡" + n.titulo;
    n.alCambiarTitulo();
    expect(campo.value).toBe("¡unoñ");
  });

  it("de solo lectura o parado, el campo no se puede escribir", () => {
    const { n, nodo } = pestanaDeMentira("t");
    const campo = new CampoDeMentira();
    const cabecera = montarCabecera(campo, nodo, () => false);
    expect(campo.readOnly).toBe(false);
    n.modo = { soloLectura: true };
    cabecera.pintar();
    expect(campo.readOnly).toBe(true);
    expect(campo.atributos.get("aria-readonly")).toBe("true");
    n.modo = { soloLectura: false, parado: { motivo: "retirado", mensaje: "x" } };
    cabecera.pintar();
    expect(campo.readOnly).toBe(true);
  });
});
