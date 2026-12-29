// SPDX-License-Identifier: GPL-3.0-or-later
// src/editor/confirmed-state.ts: si el estado que da MAE al volver sigue teniendo lo que la página ya le
// tenía confirmado.
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { type HeldState, holdsConfirmed } from "../../src/editor/confirmed-state.ts";

const ME = 101;
const OTHER = 202;

const body = (d: Y.Doc) => d.getMap("node").get("body") as Y.Text;
const state = (d: Y.Doc) => Y.encodeStateAsUpdate(d);
const held = (d: Y.Doc, unsent: Uint8Array[] = []): HeldState => ({ state: state(d), unsent });

function page(text = "base."): Y.Doc {
  const d = new Y.Doc();
  d.clientID = 1;
  d.transact(() => {
    const m = d.getMap("node");
    m.set("title", "Página");
    const b = new Y.Text();
    m.set("body", b);
    b.insert(0, text);
  });
  return d;
}

/** Otra copia del mismo documento, en la que escribe `client`. */
function copy(of: Y.Doc, client: number): Y.Doc {
  const d = new Y.Doc();
  Y.applyUpdate(d, state(of));
  d.clientID = client;
  return d;
}

/** Los cambios de `f` en `d`, como los manda el editor. */
function change(d: Y.Doc, f: () => void): Uint8Array {
  const before = Y.encodeStateVector(d);
  d.transact(f);
  return Y.encodeStateAsUpdate(d, before);
}
const append = (d: Y.Doc, text: string) =>
  change(d, () => {
    body(d).insert(body(d).length, text);
  });

describe("holdsConfirmed: MAE sigue teniendo lo confirmado", () => {
  it("lo mismo, o además lo que escribió otro", () => {
    const mine = copy(page(), ME);
    append(mine, " mío.");
    expect(holdsConfirmed(state(mine), held(mine))).toBe(true);
    const server = copy(mine, OTHER);
    append(server, " de otro.");
    expect(holdsConfirmed(state(server), held(mine))).toBe(true);
  });

  it("lo no enviado, aunque MAE no lo tenga, o lo tenga ya (se perdió la respuesta)", () => {
    const mine = copy(page(), ME);
    append(mine, " confirmado.");
    const server = copy(mine, OTHER);
    const unsent = [
      append(mine, " sin mandar."),
      change(mine, () => {
        body(mine).delete(0, 3);
      }),
    ];
    expect(holdsConfirmed(state(server), held(mine, unsent))).toBe(true);
    Y.applyUpdate(server, unsent[0] ?? new Uint8Array());
    expect(holdsConfirmed(state(server), held(mine, unsent))).toBe(true);
  });

  it("lo que MAE retiene de otro (le falta algo de antes) no cuenta", () => {
    const origin = page();
    const other = copy(origin, OTHER);
    append(other, " uno");
    const late = append(other, " dos");
    const server = copy(origin, 1);
    Y.applyUpdate(server, late);
    expect(server.store.pendingStructs).not.toBeNull();
    const mine = copy(server, ME);
    expect(mine.store.pendingStructs).not.toBeNull();
    expect(holdsConfirmed(state(server), held(mine))).toBe(true);
  });

  it("los campos, lleguen en el orden que lleguen", () => {
    const origin = page();
    const a = copy(origin, ME);
    const b = copy(origin, OTHER);
    const ua = change(a, () => a.getMap("node").set("todo", "TODO"));
    const ub = change(b, () => b.getMap("node").set("priority", "A"));
    Y.applyUpdate(a, ub);
    Y.applyUpdate(b, ua);
    expect(holdsConfirmed(state(b), held(a))).toBe(true);
  });
});

describe("holdsConfirmed: MAE volvió a una copia anterior", () => {
  it("le falta algo confirmado, también si hay algo sin mandar encima", () => {
    const earlier = page();
    const mine = copy(earlier, ME);
    append(mine, " confirmado.");
    expect(holdsConfirmed(state(earlier), held(mine))).toBe(false);
    const unsent = [append(mine, " sin mandar.")];
    expect(holdsConfirmed(state(earlier), held(mine, unsent))).toBe(false);
  });

  it("le falta lo que escribió otro y esta página ya tenía", () => {
    const earlier = page();
    const other = copy(earlier, OTHER);
    append(other, " de otro.");
    expect(holdsConfirmed(state(earlier), held(copy(other, ME)))).toBe(false);
  });

  it("vuelve a tener lo que se borró (borrar no mueve los contadores)", () => {
    const earlier = page();
    const mine = copy(earlier, ME);
    change(mine, () => {
      body(mine).delete(0, 3);
    });
    expect(Y.encodeStateVector(mine)).toEqual(Y.encodeStateVector(earlier));
    expect(holdsConfirmed(state(earlier), held(mine))).toBe(false);
  });

  it("y quien lo escribió siguió desde la copia: los contadores casan, el texto no", () => {
    const earlier = page();
    const mine = copy(earlier, OTHER);
    append(mine, " lo de antes.");
    const server = copy(earlier, OTHER);
    append(server, " lo de ahora, más largo.");
    const ahead = Y.decodeStateVector(Y.encodeStateVector(server)).get(OTHER) ?? 0;
    expect(ahead).toBeGreaterThan(
      Y.decodeStateVector(Y.encodeStateVector(mine)).get(OTHER) ?? Infinity,
    );
    expect(holdsConfirmed(state(server), held(mine))).toBe(false);
  });

  it("también si lo de ahora mide lo mismo: ni los contadores ni los borrados lo dicen", () => {
    const earlier = page();
    const mine = copy(earlier, OTHER);
    append(mine, " AAAA");
    const server = copy(earlier, OTHER);
    append(server, " BBBB");
    expect(Y.equalSnapshots(Y.snapshot(mine), Y.snapshot(server))).toBe(true);
    expect(holdsConfirmed(state(server), held(mine))).toBe(false);
  });

  it("lo perdido no se ve (se escribió y se borró), pero lo que siga se apoya en ello", () => {
    const earlier = page();
    const mine = copy(earlier, ME);
    append(mine, "x");
    change(mine, () => {
      body(mine).delete(5, 1);
    });
    expect(body(mine).toJSON()).toBe(body(earlier).toJSON());
    expect(holdsConfirmed(state(earlier), held(mine))).toBe(false);
  });

  it("un campo confirmado que ya no está", () => {
    const earlier = page();
    const mine = copy(earlier, ME);
    change(mine, () => mine.getMap("node").set("todo", "DONE"));
    expect(holdsConfirmed(state(earlier), held(mine))).toBe(false);
  });
});
