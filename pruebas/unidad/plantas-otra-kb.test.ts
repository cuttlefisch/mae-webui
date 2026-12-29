// SPDX-License-Identifier: GPL-3.0-or-later
// La KB de las plantas, desde una que no tiene mapa (plantas-otra-kb.ts): a cuáles se pregunta, cuál es
// la buena, que nunca se va a una sin mapa, y lo que recuerda el navegador.
import { describe, expect, test } from "vitest";
import {
  findFloorsKb,
  FLOORS_FROM_KEY,
  FLOORS_KB_KEY,
  leaveArrival,
  otherKbsFor,
  rememberedFloorsKb,
  rememberFloorsKb,
  takeArrival,
} from "../../src/editor/plantas-otra-kb.ts";
import { storageOrNone } from "../../src/editor/almacen-navegador.ts";
import { ErrorDeLectura } from "../../src/editor/pestana.ts";

const sinMapa = () =>
  Promise.reject(new ErrorDeLectura("no type declares :MAP: in", "no_map_type"));

function memoria(): Storage & { datos: Map<string, string> } {
  const datos = new Map<string, string>();
  return {
    datos,
    get length() {
      return datos.size;
    },
    clear: () => {
      datos.clear();
    },
    key: (i) => [...datos.keys()][i] ?? null,
    getItem: (k) => datos.get(k) ?? null,
    setItem: (k, v) => {
      datos.set(k, v);
    },
    removeItem: (k) => {
      datos.delete(k);
    },
  };
}

const roto: Storage = {
  length: 0,
  clear: () => {
    throw new Error("bloqueado");
  },
  key: () => {
    throw new Error("bloqueado");
  },
  getItem: () => {
    throw new Error("bloqueado");
  },
  setItem: () => {
    throw new Error("bloqueado");
  },
  removeItem: () => {
    throw new Error("bloqueado");
  },
};

describe("otherKbsFor", () => {
  test("las demás KB, en el orden de MAE, con el nombre del menú (el título, o el id)", () => {
    expect(
      otherKbsFor(
        [
          { kb_id: "docs", title: "Documentación" },
          { kb_id: "mapa", title: null },
          { kb_id: "otra", title: "Otra" },
        ],
        "docs",
      ),
    ).toEqual([
      { kb: "mapa", label: "mapa" },
      { kb: "otra", label: "Otra" },
    ]);
  });
});

describe("findFloorsKb", () => {
  const kbs = [
    { kb: "a", label: "A" },
    { kb: "b", label: "B" },
    { kb: "c", label: "C" },
  ];

  test("la primera que da un mapa es la buena, y no se pregunta a las de después", async () => {
    const preguntadas: string[] = [];
    const r = await findFloorsKb(kbs, (kb) => {
      preguntadas.push(kb);
      return kb === "b" ? Promise.resolve({ floors: [] }) : sinMapa();
    });
    expect(r).toEqual({ kind: "found", kb: { kb: "b", label: "B" } });
    expect(preguntadas).toEqual(["a", "b"]);
  });

  test("solo una respuesta con mapa lleva a otra KB: un fallo que no es no_map_type no la da por buena", async () => {
    const r = await findFloorsKb(kbs, (kb) =>
      kb === "a"
        ? Promise.reject(new ErrorDeLectura("forbidden", "not_member"))
        : kb === "b"
          ? Promise.reject(new TypeError("Failed to fetch"))
          : sinMapa(),
    );
    expect(r).toEqual({
      kind: "none",
      unasked: [
        { kb: "a", label: "A" },
        { kb: "b", label: "B" },
      ],
    });
  });

  test("ninguna con mapa, y a todas se pudo preguntar: ninguna sin preguntar", async () => {
    expect(await findFloorsKb(kbs, sinMapa)).toEqual({ kind: "none", unasked: [] });
  });

  test("cerrada la vista, para y no da nada (ni va a ninguna KB)", async () => {
    let viva = true;
    const preguntadas: string[] = [];
    const r = await findFloorsKb(
      kbs,
      (kb) => {
        preguntadas.push(kb);
        viva = false;
        return Promise.resolve({});
      },
      () => viva,
    );
    expect(r).toBeUndefined();
    expect(preguntadas).toEqual(["a"]);
  });
});

describe("la KB recordada", () => {
  test("se recuerda y se olvida", () => {
    const m = memoria();
    expect(rememberedFloorsKb(m)).toBeUndefined();
    rememberFloorsKb(m, "2c83b43a-4af4-43af-9b95-afe8d4178884");
    expect(m.datos.get(FLOORS_KB_KEY)).toBe("2c83b43a-4af4-43af-9b95-afe8d4178884");
    expect(rememberedFloorsKb(m)).toBe("2c83b43a-4af4-43af-9b95-afe8d4178884");
    rememberFloorsKb(m, undefined);
    expect(rememberedFloorsKb(m)).toBeUndefined();
  });

  test("lo que no es un id de KB no se usa (no se construye una ruta con ello)", () => {
    const m = memoria();
    for (const malo of ["", "a/b", "../x", ".", "..", "a b", "x?y", "#z", "k".repeat(201)]) {
      m.setItem(FLOORS_KB_KEY, malo);
      expect(rememberedFloorsKb(m), malo).toBeUndefined();
    }
  });

  test("sin almacén, o si lanza, nada y sin lanzar", () => {
    expect(rememberedFloorsKb(undefined)).toBeUndefined();
    expect(rememberedFloorsKb(roto)).toBeUndefined();
    expect(() => {
      rememberFloorsKb(roto, "a");
    }).not.toThrow();
    expect(
      storageOrNone<Storage>(() => {
        throw new DOMException("denied", "SecurityError");
      }),
    ).toBeUndefined();
  });
});

describe("la línea de llegada", () => {
  test("la lee una vez la KB de destino, con la de origen", () => {
    const s = memoria();
    leaveArrival(s, "docs", "mapa");
    expect(takeArrival(s, "mapa")).toBe("docs");
    expect(takeArrival(s, "mapa")).toBeUndefined();
  });

  test("otra KB de destino no la enseña, y se borra", () => {
    const s = memoria();
    leaveArrival(s, "docs", "mapa");
    expect(takeArrival(s, "otra")).toBeUndefined();
    expect(s.datos.has(FLOORS_FROM_KEY)).toBe(false);
  });

  test("lo que no se lee (JSON roto, ids que no lo son, de sí misma) no da línea", () => {
    const s = memoria();
    for (const malo of [
      "{",
      "null",
      '"x"',
      '{"from":"a/b","to":"mapa"}',
      '{"from":"mapa","to":"mapa"}',
    ]) {
      s.setItem(FLOORS_FROM_KEY, malo);
      expect(takeArrival(s, "mapa"), malo).toBeUndefined();
    }
    expect(takeArrival(roto, "mapa")).toBeUndefined();
    expect(() => {
      leaveArrival(roto, "a", "b");
    }).not.toThrow();
  });
});
