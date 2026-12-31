// SPDX-License-Identifier: GPL-3.0-or-later
// Cuándo se enseña «Plantas» (src/editor/plantas-enlace.ts, incidencia #12): solo si lleva a un mapa, en
// esta KB o en otra de quien lee; lo que no se sabe, se enseña.
import { describe, expect, it } from "vitest";
import { FLOORS_KB_KEY, type OtherKb } from "../../src/editor/plantas-otra-kb.ts";
import {
  floorsLinkShown,
  NO_FLOORS_KEY,
  type FloorsLinkInput,
} from "../../src/editor/plantas-enlace.ts";

class Almacen {
  readonly m = new Map<string, string>();
  getItem(k: string): string | null {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.m.set(k, v);
  }
  removeItem(k: string): void {
    this.m.delete(k);
  }
}

const otras = (...ids: string[]): OtherKb[] => ids.map((kb) => ({ kb, label: kb }));

/** Una entrada con los mapas de las demás KB dados; cuenta a quién se pregunta. */
function entrada(
  mapas: Record<string, boolean | null | Error>,
  mas: Partial<FloorsLinkInput> = {},
) {
  const preguntadas: string[] = [];
  const o: FloorsLinkInput = {
    current: "aqui",
    here: false,
    mapPage: () => Promise.resolve(false),
    others: otras(...Object.keys(mapas)),
    floorMap: (kb) => {
      preguntadas.push(kb);
      const m = mapas[kb];
      return m instanceof Error ? Promise.reject(m) : Promise.resolve(m ?? null);
    },
    local: new Almacen(),
    session: new Almacen(),
    ...mas,
  };
  return { o, preguntadas };
}

describe("floorsLinkShown: esta KB", () => {
  it("con mapa: se enseña, sin preguntar a las demás", async () => {
    const { o, preguntadas } = entrada({ b: false }, { here: true });
    expect(await floorsLinkShown(o)).toBe(true);
    expect(preguntadas).toEqual([]);
  });

  it("sin saberlo (un demonio que no lo dice, una negativa): se enseña, como antes", async () => {
    const { o, preguntadas } = entrada({ b: false }, { here: null });
    expect(await floorsLinkShown(o)).toBe(true);
    expect(preguntadas).toEqual([]);
  });

  it("sin mapa y sin otras KB (la de demostración, #12): no se enseña", async () => {
    const { o } = entrada({});
    expect(await floorsLinkShown(o)).toBe(false);
  });
});

describe("floorsLinkShown: la página del mapa de esta KB", () => {
  it("sin floor_map pero con la página «floor-model» (la que la vista lee primero): se enseña", async () => {
    const { o, preguntadas } = entrada({ b: false }, { mapPage: () => Promise.resolve(true) });
    expect(await floorsLinkShown(o)).toBe(true);
    expect(preguntadas).toEqual([]);
  });

  it("sin saber si la tiene (null o un fallo): se enseña", async () => {
    for (const mapPage of [() => Promise.resolve(null), () => Promise.reject(new Error("red"))]) {
      const { o } = entrada({}, { mapPage });
      expect(await floorsLinkShown(o)).toBe(true);
    }
  });

  it("con floor_map no se pregunta por la página", async () => {
    let preguntada = false;
    const { o } = entrada(
      {},
      {
        here: true,
        mapPage: () => {
          preguntada = true;
          return Promise.resolve(false);
        },
      },
    );
    expect(await floorsLinkShown(o)).toBe(true);
    expect(preguntada).toBe(false);
  });
});

describe("floorsLinkShown: las demás KB de quien lee", () => {
  it("una con mapa: se enseña, se deja de preguntar y se recuerda", async () => {
    const { o, preguntadas } = entrada({ b: false, c: true, d: true });
    expect(await floorsLinkShown(o)).toBe(true);
    expect(preguntadas).toEqual(["b", "c"]);
    expect(o.local?.getItem(FLOORS_KB_KEY)).toBe("c");
  });

  it("la que recuerda este navegador, si es de las suyas: se enseña sin preguntar", async () => {
    const local = new Almacen();
    local.setItem(FLOORS_KB_KEY, "c");
    const { o, preguntadas } = entrada({ b: false, c: false }, { local });
    expect(await floorsLinkShown(o)).toBe(true);
    expect(preguntadas).toEqual([]);
  });

  it("una recordada que ya no es de las suyas no cuenta: se pregunta", async () => {
    const local = new Almacen();
    local.setItem(FLOORS_KB_KEY, "z");
    const { o, preguntadas } = entrada({ b: false }, { local });
    expect(await floorsLinkShown(o)).toBe(false);
    expect(preguntadas).toEqual(["b"]);
  });

  it("ninguna con mapa: no se enseña, y la pestaña lo recuerda para la misma lista", async () => {
    const session = new Almacen();
    const a = entrada({ b: false, c: false }, { session });
    expect(await floorsLinkShown(a.o)).toBe(false);
    expect(a.preguntadas).toEqual(["b", "c"]);
    const b = entrada({ c: false, b: false }, { session });
    expect(await floorsLinkShown(b.o)).toBe(false);
    expect(b.preguntadas).toEqual([]);
  });

  it("con otra lista de KB, lo recordado no vale: se pregunta otra vez", async () => {
    const session = new Almacen();
    await floorsLinkShown(entrada({ b: false }, { session }).o);
    const otra = entrada({ b: false, c: true }, { session });
    expect(await floorsLinkShown(otra.o)).toBe(true);
    expect(otra.preguntadas).toEqual(["b", "c"]);
  });

  it("una que no se sabe (null o un fallo) y ninguna con mapa: se enseña, y no se recuerda «ninguna»", async () => {
    for (const desconocida of [null, new Error("red")]) {
      const { o } = entrada({ b: false, c: desconocida });
      expect(await floorsLinkShown(o)).toBe(true);
      expect(o.session?.getItem(NO_FLOORS_KEY)).toBeNull();
    }
  });

  it("si la página ya no está (alive falso), para sin decidir", async () => {
    let vivo = true;
    const { o } = entrada(
      { b: false, c: true },
      {
        alive: () => vivo,
        floorMap: () => {
          vivo = false;
          return Promise.resolve(false);
        },
      },
    );
    expect(await floorsLinkShown(o)).toBeUndefined();
    expect(o.session?.getItem(NO_FLOORS_KEY)).toBeNull();
  });

  it("sin almacenes (privado, bloqueado): decide igual", async () => {
    const { o } = entrada({ b: false, c: true }, { local: undefined, session: undefined });
    expect(await floorsLinkShown(o)).toBe(true);
  });
});
