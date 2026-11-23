// SPDX-License-Identifier: GPL-3.0-or-later
// La autoridad de las pestañas (src/editor/autoridad.ts) y el paso entre Y.Text y CodeMirror
// (src/editor/yjs.ts). Con pruebas de propiedades: cualquier intercalado de ediciones de varias
// pestañas (que empujan con versiones viejas) y de cambios de fuera acaba con todas las pestañas en el
// texto de la autoridad, y ni un "\r" ni un carácter astral cambian por el camino.
import { collab, getSyncedVersion, receiveUpdates, sendableUpdates } from "@codemirror/collab";
import { ChangeSet, EditorState } from "@codemirror/state";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  Autoridad,
  bytesUtf8,
  ID_EXTERNO,
  parteUnCaracter,
  textoDe,
  TopeDelNodo,
} from "../../src/editor/autoridad.ts";
import { aplicarAYText, aplicarAYTextPorPartes, deltaAChangeSet } from "../../src/editor/yjs.ts";
import { docNodo, estadoBase64 } from "../../src/demonio/kb.ts";
import { NodoCompartido, TOPE_CUERPO_NODO } from "../../src/editor/nodo.ts";
import { veces } from "../comun/casos.ts";

const TROZOS = ["a", "ñ", "𝄞", "\r\n", "\n", "\r", "* ", "xyz", "é"];
const trozo = fc.constantFrom(...TROZOS);
const textoAlAzar = fc.array(trozo).map((t) => t.join(""));

function pestaña(texto: string, version: number, id: string): EditorState {
  return EditorState.create({
    doc: texto,
    extensions: [
      collab({ startVersion: version, clientID: id }),
      EditorState.lineSeparator.of("\n"),
    ],
  });
}

const cadena = (s: EditorState) => s.doc.sliceString(0, s.doc.length, "\n");
const cambio = (spec: { from: number; to?: number; insert?: string }, longitud: number) =>
  ChangeSet.of(spec, longitud, "\n");

/** Una edición en una posición relativa (0..1): borrar unas unidades e insertar algo. */
interface Edicion {
  pos: number;
  borrar: number;
  insertar: string;
}
const edicion = fc.record({
  pos: fc.double({ min: 0, max: 1, noNaN: true }),
  borrar: fc.integer({ min: 0, max: 3 }),
  insertar: fc.array(trozo, { maxLength: 3 }).map((t) => t.join("")),
});

/** Una posición que no parte un par sustituto (como las de los comandos de CodeMirror). */
function aLimite(texto: string, pos: number): number {
  const c = texto.charCodeAt(pos - 1);
  return pos > 0 && pos < texto.length && c >= 0xd800 && c <= 0xdbff ? pos + 1 : pos;
}

function rango(texto: string, e: Edicion): { from: number; to: number } {
  const from = aLimite(texto, Math.min(texto.length, Math.floor(e.pos * (texto.length + 1))));
  return { from, to: aLimite(texto, Math.min(texto.length, from + e.borrar)) };
}

describe("Autoridad", () => {
  it("cualquier intercalado de pestañas y cambios de fuera converge", () => {
    const paso = fc.oneof(
      fc.record({ tipo: fc.constant("editar" as const), quien: fc.nat(2), e: edicion }),
      fc.record({ tipo: fc.constant("empujar" as const), quien: fc.nat(2) }),
      fc.record({ tipo: fc.constant("traer" as const), quien: fc.nat(2) }),
      fc.record({ tipo: fc.constant("externo" as const), e: edicion }),
    );
    fc.assert(
      fc.property(textoAlAzar, fc.array(paso, { maxLength: 40 }), (inicial, pasos) => {
        const a = new Autoridad(inicial);
        const tabs = [0, 1, 2].map((i) => pestaña(inicial, 0, `t${String(i)}`));
        const empujar = (i: number) => {
          const s = tabs[i] as EditorState;
          const enviables = sendableUpdates(s);
          if (enviables.length > 0) a.empujar(getSyncedVersion(s), enviables);
        };
        const traer = (i: number) => {
          const s = tabs[i] as EditorState;
          tabs[i] = receiveUpdates(s, a.desde(getSyncedVersion(s))).state;
        };
        for (const p of pasos) {
          if (p.tipo === "editar") {
            const s = tabs[p.quien] as EditorState;
            const { from, to } = rango(cadena(s), p.e);
            tabs[p.quien] = s.update({ changes: { from, to, insert: p.e.insertar } }).state;
          } else if (p.tipo === "empujar") empujar(p.quien);
          else if (p.tipo === "traer") traer(p.quien);
          else {
            const { from, to } = rango(a.texto, p.e);
            a.externo(cambio({ from, to, insert: p.e.insertar }, a.longitud));
          }
        }
        for (let ronda = 0; ronda < 3; ronda++) {
          for (let i = 0; i < 3; i++) {
            empujar(i);
            traer(i);
          }
        }
        for (const s of tabs) expect(cadena(s)).toBe(a.texto);
        for (const s of tabs) expect(sendableUpdates(s)).toHaveLength(0);
        return true;
      }),
      { numRuns: veces(300) },
    );
  });

  it("lo que tres pestañas escriben a la vez en el mismo sitio llega entero, y una vieja se rebasa", () => {
    const a = new Autoridad("ab");
    const tabs = ["x", "y", "z"].map((id) => pestaña("ab", 0, id));
    const escrito = ["𝄞1", "\r\n2", "ñ3"];
    const editadas = tabs.map(
      (s, i) => s.update({ changes: { from: 1, insert: escrito[i] ?? "" } }).state,
    );
    // Las tres empujan sobre la versión 0: la segunda y la tercera llegan tarde y se rebasan.
    for (const s of editadas) a.empujar(0, sendableUpdates(s));
    for (const t of escrito) expect(a.texto).toContain(t);
    expect(a.texto.length).toBe(2 + escrito.join("").length);
    const finales = editadas.map((s) => receiveUpdates(s, a.desde(0)).state);
    for (const s of finales) expect(cadena(s)).toBe(a.texto);
  });

  it("los cambios aceptados, repetidos en orden sobre el texto inicial, dan el texto", () => {
    const a = new Autoridad("hola\r\nmundo");
    const t = pestaña("hola\r\nmundo", 0, "t").update({ changes: { from: 4, insert: "𝄞\r" } });
    a.empujar(0, sendableUpdates(t.state));
    a.externo(cambio({ from: 0, to: 1, insert: "H" }, a.longitud));
    let texto = textoDe("hola\r\nmundo");
    for (const c of a.desde(0)) texto = c.changes.apply(texto);
    expect(texto.sliceString(0, texto.length, "\n")).toBe(a.texto);
    expect(a.texto).toBe("Hola𝄞\r\r\nmundo");
    expect(a.desde(1).map((c) => c.clientID)).toEqual([ID_EXTERNO]);
  });

  it("rechaza versiones fuera de rango y cambios para otra longitud, sin aceptar nada", () => {
    const a = new Autoridad("abc");
    expect(() => a.empujar(1, [])).toThrow(RangeError);
    expect(() => a.empujar(-1, [])).toThrow(RangeError);
    expect(() => a.desde(2)).toThrow(RangeError);
    expect(() => {
      a.externo(cambio({ from: 0, insert: "x" }, 5));
    }).toThrow(RangeError);
    expect(() =>
      a.empujar(0, [{ changes: cambio({ from: 0, insert: "x" }, 7), clientID: "t" }]),
    ).toThrow(RangeError);
    expect(a.texto).toBe("abc");
    expect(a.version).toBe(0);
  });

  it("rechaza partir un par sustituto o insertar una mitad suelta, y es todo o nada", () => {
    const a = new Autoridad("a𝄞b");
    expect(parteUnCaracter(textoDe("a𝄞b"), cambio({ from: 2, to: 3 }, 4))).toBe(true);
    expect(parteUnCaracter(textoDe("a𝄞b"), cambio({ from: 1, to: 3 }, 4))).toBe(false);
    expect(parteUnCaracter(textoDe("ab"), cambio({ from: 1, insert: "\ud834" }, 2))).toBe(true);
    expect(() => {
      a.externo(cambio({ from: 0, to: 2 }, 4));
    }).toThrow(/par sustituto/);
    // Dos cambios de una pestaña: el primero vale, el segundo parte el carácter. No entra ninguno.
    const t = pestaña("a𝄞b", 0, "t");
    const t1 = t.update({ changes: { from: 0, insert: "x" } }).state;
    const t2 = t1.update({ changes: { from: 3, insert: "y" } }).state;
    expect(() => a.empujar(0, sendableUpdates(t2))).toThrow(/par sustituto/);
    expect(a.texto).toBe("a𝄞b");
    expect(a.version).toBe(0);
  });
});

describe("Autoridad: recorte e identificadores", () => {
  it("recortar olvida los cambios viejos: una pestaña al día sigue; una más vieja tiene que recargar", () => {
    const a = new Autoridad("ab");
    const vieja = pestaña("ab", 0, "v");
    const t1 = pestaña("ab", 0, "t").update({ changes: { from: 2, insert: "c" } }).state;
    a.empujar(0, sendableUpdates(t1));
    a.externo(cambio({ from: 0, insert: "z" }, a.longitud));
    // La pestaña se pone al día (versión 2) y la autoridad recorta hasta ahí.
    const t2 = receiveUpdates(t1, a.desde(getSyncedVersion(t1))).state;
    expect(getSyncedVersion(t2)).toBe(2);
    a.recortar(2);
    expect(a.versionMinima).toBe(2);
    expect(a.desde(2)).toEqual([]);
    // La que sigue en la versión 0 ya no puede traer ni empujar cambio a cambio.
    expect(() => a.desde(getSyncedVersion(vieja))).toThrow(RangeError);
    const vieja2 = vieja.update({ changes: { from: 0, insert: "q" } }).state;
    expect(() => a.empujar(0, sendableUpdates(vieja2))).toThrow(RangeError);
    // La de la versión 2, sí.
    const t3 = t2.update({ changes: { from: 0, insert: "y" } }).state;
    a.empujar(getSyncedVersion(t3), sendableUpdates(t3));
    expect(a.texto).toBe("yzabc");
    expect(cadena(receiveUpdates(t3, a.desde(getSyncedVersion(t3))).state)).toBe("yzabc");
    expect(() => {
      a.recortar(1);
    }).toThrow(RangeError);
    expect(() => {
      a.recortar(a.version + 1);
    }).toThrow(RangeError);
  });

  it("tras recortar, lo nuevo se cuenta desde la base: se trae y se rebasa bien", () => {
    const a = new Autoridad("ab");
    a.externo(cambio({ from: 0, insert: "1" }, a.longitud));
    a.externo(cambio({ from: 0, insert: "2" }, a.longitud));
    const t = pestaña("21ab", 2, "t");
    a.recortar(2);
    a.externo(cambio({ from: 4, insert: "3" }, a.longitud));
    expect(a.desde(2)).toHaveLength(1);
    expect(a.desde(3)).toHaveLength(0);
    // La pestaña, en la versión 2, empuja sin haber visto el "3": se rebasa sobre él.
    const t2 = t.update({ changes: { from: 0, insert: "x" } }).state;
    a.empujar(2, sendableUpdates(t2));
    expect(a.texto).toBe("x21ab3");
    expect(cadena(receiveUpdates(t2, a.desde(getSyncedVersion(t2))).state)).toBe("x21ab3");
  });

  it("una pestaña no puede usar el identificador de los cambios de MAE", () => {
    const a = new Autoridad("ab");
    const t = pestaña("ab", 0, ID_EXTERNO).update({ changes: { from: 0, insert: "x" } }).state;
    expect(() => a.empujar(0, sendableUpdates(t))).toThrow(/identificador/);
    expect(a.version).toBe(0);
  });
});

describe("Y.Text y CodeMirror", () => {
  it("el delta de un cambio remoto, como ChangeSet, da el mismo texto", () => {
    fc.assert(
      fc.property(textoAlAzar, fc.array(edicion, { maxLength: 6 }), (inicial, eds) => {
        const otro = new Y.Doc();
        otro.getText("t").insert(0, inicial);
        const local = new Y.Doc();
        Y.applyUpdate(local, Y.encodeStateAsUpdate(otro));
        const ytLocal = local.getText("t");
        let antes = ytLocal.toJSON();
        const vistos: ChangeSet[] = [];
        ytLocal.observe((e) => {
          vistos.push(deltaAChangeSet(e.delta, antes.length));
        });
        for (const e of eds) {
          const ytOtro = otro.getText("t");
          const { from, to } = rango(ytOtro.toJSON(), e);
          const vector = Y.encodeStateVector(local);
          otro.transact(() => {
            if (to > from) ytOtro.delete(from, to - from);
            if (e.insertar) ytOtro.insert(from, e.insertar);
          });
          vistos.length = 0;
          Y.applyUpdate(local, Y.encodeStateAsUpdate(otro, vector));
          const despues = ytLocal.toJSON();
          // Un cambio que deja el mismo texto (borrar y volver a escribir lo mismo) también avisa.
          expect(vistos.length).toBeLessThanOrEqual(1);
          if (despues !== antes) expect(vistos.length).toBe(1);
          const visto = vistos[0];
          if (visto) {
            const r = visto.apply(textoDe(antes));
            expect(r.sliceString(0, r.length, "\n")).toBe(despues);
          }
          antes = despues;
        }
        return true;
      }),
      { numRuns: veces(300) },
    );
  });

  it("un \\r que llega de Y.Text sigue siendo un \\r (no un salto de línea)", () => {
    const cs = deltaAChangeSet([{ retain: 1 }, { insert: "\r" }], 2);
    const r = cs.apply(textoDe("ab"));
    expect(r.sliceString(0, r.length, "\n")).toBe("a\rb");
    expect(r.lines).toBe(1);
  });

  it("un ChangeSet aplicado a Y.Text da lo mismo que aplicado al texto", () => {
    fc.assert(
      fc.property(
        textoAlAzar,
        fc.array(edicion, { minLength: 1, maxLength: 4 }),
        (inicial, eds) => {
          // Varias ediciones en un solo ChangeSet (como un pegado múltiple o un cambio rebasado).
          let cs = ChangeSet.empty(inicial.length);
          let texto = inicial;
          for (const e of eds) {
            const { from, to } = rango(texto, e);
            cs = cs.compose(cambio({ from, to, insert: e.insertar }, cs.newLength));
            const r = cs.apply(textoDe(inicial));
            texto = r.sliceString(0, r.length, "\n");
          }
          const doc = new Y.Doc();
          const yt = doc.getText("t");
          yt.insert(0, inicial);
          doc.transact(() => {
            aplicarAYText(yt, cs);
          });
          expect(yt.toJSON()).toBe(texto);
          return true;
        },
      ),
      { numRuns: veces(300) },
    );
  });

  it("en partes da lo mismo, sin pasar del tamaño ni partir un par sustituto, cada parte en su transacción", () => {
    fc.assert(
      fc.property(
        textoAlAzar,
        fc.array(edicion, { minLength: 1, maxLength: 4 }),
        fc.integer({ min: 2, max: 5 }),
        (inicial, eds, max) => {
          let cs = ChangeSet.empty(inicial.length);
          for (const e of eds) {
            const r = cs.apply(textoDe(inicial));
            const { from, to } = rango(r.sliceString(0, r.length, "\n"), e);
            cs = cs.compose(cambio({ from, to, insert: e.insertar }, cs.newLength));
          }
          const doc = new Y.Doc();
          const yt = doc.getText("t");
          yt.insert(0, inicial);
          const esperado = new Y.Doc().getText("t");
          esperado.insert(0, inicial);
          aplicarAYText(esperado, cs);
          // Lo que de verdad sale: cada cambio, codificado. Yjs escribe el texto en UTF-8, y un par
          // sustituto partido llegaría como U+FFFD (en el Y.Text local seguiría bien): se aplica a
          // otro documento y se compara.
          const fuera = new Y.Doc();
          Y.applyUpdate(fuera, Y.encodeStateAsUpdate(doc));
          const partes: string[] = [];
          doc.on("update", (u: Uint8Array) => {
            Y.applyUpdate(fuera, u);
            for (const st of Y.decodeUpdate(u).structs) {
              if (st instanceof Y.Item && st.content instanceof Y.ContentString) {
                partes.push(st.content.str);
              }
            }
          });
          let transacciones = 0;
          aplicarAYTextPorPartes(yt, cs, max, (f) => {
            transacciones++;
            doc.transact(f);
          });
          expect(yt.toJSON()).toBe(esperado.toJSON());
          expect(fuera.getText("t").toJSON()).toBe(esperado.toJSON());
          for (const p of partes) {
            expect(p.length).toBeLessThanOrEqual(max);
            // Ni empieza por la segunda mitad de un par ni acaba en la primera.
            expect(p.charCodeAt(0) >= 0xdc00 && p.charCodeAt(0) <= 0xdfff).toBe(false);
            const u = p.charCodeAt(p.length - 1);
            expect(u >= 0xd800 && u <= 0xdbff).toBe(false);
          }
          expect(transacciones).toBeGreaterThanOrEqual(partes.length);
          return true;
        },
      ),
      { numRuns: veces(300) },
    );
  });

  it("rechaza un ChangeSet para otra longitud", () => {
    const yt = new Y.Doc().getText("t");
    yt.insert(0, "abc");
    expect(() => {
      aplicarAYText(yt, cambio({ from: 0, insert: "x" }, 4));
    }).toThrow(RangeError);
    expect(yt.toJSON()).toBe("abc");
  });
});

/** Como textoAlAzar, con sustitutos sueltos también (TextEncoder los cuenta como U+FFFD, 3). */
const conSueltos = fc
  .array(fc.constantFrom(...TROZOS, "\ud800", "\udc00", "\ud83d\n\ude00"))
  .map((t) => t.join(""));

describe("el tope del cuerpo (ADR-109 D6 de MAE)", () => {
  const cambio1 = (desde: number, insertar: string, largo: number, hasta = desde) => ({
    changes: ChangeSet.of({ from: desde, to: hasta, insert: insertar }, largo, "\n"),
    clientID: "t",
  });

  it("cambio a cambio, como MAE: los de delante que caben se aceptan; desde el que lo pasaría, ninguno", () => {
    const a = new Autoridad("ab");
    let error: unknown;
    try {
      a.empujar(0, [cambio1(2, "c", 2), cambio1(3, "dddd", 3), cambio1(7, "e", 7)], 5);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(TopeDelNodo);
    expect((error as TopeDelNodo).aceptados).toHaveLength(1);
    expect(a.texto).toBe("abc");
    expect(a.version).toBe(1);
    // Ninguno: la autoridad no cambia.
    expect(() => a.empujar(1, [cambio1(3, "dddd", 3)], 5)).toThrow(TopeDelNodo);
    expect(a.texto).toBe("abc");
    expect(a.version).toBe(1);
    // Justo en el tope, sí.
    a.empujar(1, [cambio1(3, "de", 3)], 5);
    expect(a.texto).toBe("abcde");
  });

  it("un empujón atrasado se mide contra el texto de ahora, no contra aquel sobre el que se hizo", () => {
    const a = new Autoridad("abcd");
    // Otra pestaña (con más tope) lo deja en 6 bytes; el tope ahora es 5: ya pasa.
    a.empujar(0, [{ ...cambio1(4, "XY", 4), clientID: "otra" }], 6);
    // Un empujón sobre la versión 0 que cambia una letra por otra: con lo de la otra, 6 bytes, igual
    // que ahora: se acepta. Contra su base (4 bytes) parecería que crece, y se rechazaría.
    a.empujar(0, [cambio1(0, "e", 4, 1)], 5);
    expect(a.texto).toBe("ebcdXY");
    // Uno que de verdad crece (8 > 6), no.
    expect(() => a.empujar(0, [{ ...cambio1(0, "zz", 4), clientID: "tercera" }], 5)).toThrow(
      TopeDelNodo,
    );
    expect(a.texto).toBe("ebcdXY");
  });

  it("el tope por omisión es 1 MiB (el de MAE): justo 1 048 576 bytes caben, uno más no", () => {
    expect(TOPE_CUERPO_NODO).toBe(1_048_576);
    const n = new NodoCompartido(
      estadoBase64(docNodo({ id: "n", titulo: "n", cuerpo: "", creado: "0" }, 1)),
      7,
    );
    const empujar = (texto: string) =>
      n.empujar(n.autoridad.version, [cambio1(n.autoridad.longitud, texto, n.autoridad.longitud)]);
    empujar("x".repeat(1_048_575));
    empujar("y");
    expect(n.autoridad.longitud).toBe(1_048_576);
    expect(() => empujar("z")).toThrow(TopeDelNodo);
    expect(n.autoridad.longitud).toBe(1_048_576);
    // Igual de grande (cambiar uno por otro), sí.
    n.empujar(n.autoridad.version, [cambio1(0, "w", n.autoridad.longitud, 1)]);
    expect(n.autoridad.texto.startsWith("w")).toBe(true);
  });

  it("la cuenta sigue los cambios de MAE y lo borrado (se lleva al día, no se cuenta otra vez)", () => {
    const a = new Autoridad("abcd");
    // Ya contado (4 bytes) al empujar con tope.
    a.empujar(0, [cambio1(4, "e", 4)], 6);
    // MAE añade dos: 7 bytes, por encima del tope; nada que empujar puede crecer.
    a.externo(ChangeSet.of({ from: 0, insert: "XY" }, 5, "\n"));
    expect(() => a.empujar(a.version, [{ ...cambio1(7, "z", 7), clientID: "u" }], 6)).toThrow(
      TopeDelNodo,
    );
    // Se borran tres (4 bytes) y se añade uno: 5, cabe.
    a.empujar(a.version, [{ ...cambio1(0, "", 7, 3), clientID: "v" }], 6);
    a.empujar(a.version, [{ ...cambio1(4, "w", 4), clientID: "x" }], 6);
    expect(a.texto).toBe("bcdew");
  });

  it("la cuenta sigue al día aunque el nodo baje de donde empezó a contar, y vuelva a crecer", () => {
    const a = new Autoridad("");
    // 19 unidades (57 bytes contando 3 por unidad, más que el tope de 30): se cuentan, 19.
    a.empujar(0, [cambio1(0, "a".repeat(19), 0)], 30);
    // Se quedan en 1 (3 bytes como mucho: ya no haría falta contar).
    a.empujar(1, [{ ...cambio1(0, "", 19, 18), clientID: "u" }], 30);
    // 20 más: 21 bytes, cabe (con la cuenta de antes de borrar, 39, no cabría).
    a.empujar(2, [{ ...cambio1(1, "b".repeat(20), 1), clientID: "v" }], 30);
    expect(a.texto).toBe("a" + "b".repeat(20));
  });

  it("lo borrado cuenta sus bytes, no sus unidades: quitar un € deja sitio para 3", () => {
    const a = new Autoridad("€€a");
    // 7 bytes, ya contados.
    a.empujar(0, [cambio1(3, "", 3)], 7);
    // Quitar un € (3 bytes) y poner "xyz" (3): 7, cabe.
    a.empujar(1, [{ ...cambio1(0, "xyz", 3, 1), clientID: "u" }], 7);
    expect(a.texto).toBe("xyz€a");
  });

  it("cuenta bytes de UTF-8, no unidades: un € son 3", () => {
    const a = new Autoridad("");
    expect(() => a.empujar(0, [cambio1(0, "€€", 0)], 5)).toThrow(TopeDelNodo);
    a.empujar(0, [cambio1(0, "€a", 0)], 5);
    expect(a.texto).toBe("€a");
  });

  it("un nodo que ya pasa del tope puede achicarse o quedarse igual, no crecer", () => {
    const a = new Autoridad("abcdefgh");
    // Igual de grande (cambia una letra por otra).
    a.empujar(0, [cambio1(0, "X", 8, 1)], 5);
    // Más pequeño.
    a.empujar(1, [cambio1(0, "", 8, 2)], 5);
    expect(a.texto).toBe("cdefgh");
    // Más grande, aunque sea un byte: no.
    expect(() => a.empujar(2, [cambio1(0, "z", 6)], 5)).toThrow(TopeDelNodo);
    expect(a.texto).toBe("cdefgh");
  });

  it("con tope 0 no hay tope", () => {
    const a = new Autoridad("");
    a.empujar(0, [cambio1(0, "x".repeat(100), 0)], 0);
    expect(a.texto).toHaveLength(100);
  });

  it("los bytes son los de TextEncoder sobre el texto con \\n", () => {
    fc.assert(
      fc.property(conSueltos, (t) => {
        expect(bytesUtf8(textoDe(t))).toBe(new TextEncoder().encode(t).length);
        return true;
      }),
      { numRuns: veces(300) },
    );
  });
});
