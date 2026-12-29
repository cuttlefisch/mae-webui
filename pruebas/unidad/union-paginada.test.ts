// SPDX-License-Identifier: GPL-3.0-or-later
// kb/join por páginas (src/editor/union-paginada.ts; ADR-022 de MAE, enmienda 1): lo que se pide,
// seguir next_after hasta la última página, y cuándo no se sigue (un cursor que no avanza o que no es
// un nodo, otro principal, dejar de ser miembro, un error a medias). Las páginas las sirve aquí un
// demonio de mentira con las reglas de kb_membership.rs de MAE (los nodos de la colección en el orden
// de sus bytes tras «after»; «next_after», el último servido, si quedan), escrito sin el código del
// editor. Con el proveedor y el demonio de mentira: pruebas/unidad/proveedor-c.test.ts.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { docColeccion, estadoBase64 } from "../../src/demonio/kb.ts";
import { leerColeccion } from "../../src/editor/proveedor.ts";
import {
  compararComoMae,
  EncarnacionCambiada,
  leerPaginaUnion,
  paginasMaximas,
  peticionUnion,
  UnionImposible,
  unirsePorPaginas,
} from "../../src/editor/union-paginada.ts";

const HB = "SHA256:huella-de-b";
const HC = "SHA256:huella-de-c";
/** U+FF61 y U+1D11E (𝄞): en MAE (bytes de UTF-8) el primero va antes; en JavaScript (UTF-16), después. */
const FF61 = String.fromCodePoint(0xff61);
const CLAVE = String.fromCodePoint(0x1d11e);
const RISA = String.fromCodePoint(0x1f600);

/** Una colección con esos nodos y `HB` de miembro con ese rol y esa época. */
function coleccion(ids: readonly string[], rol = "editor", epoca = "0"): Y.Doc {
  const doc = docColeccion(
    "kb1",
    "SHA256:creadora",
    ids.map((id) => ({ id, titulo: id })),
  );
  const roles = new Y.Map<unknown>();
  doc.getMap("collection").set("member_roles", roles);
  roles.set(HB, { role: rol, label: "b", epoch: epoca });
  return doc;
}

const porBytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/**
 * Un demonio de mentira, con las reglas de MAE: con «paged», `k` nodos por página en el orden de sus
 * bytes tras «after»; sin «paged», todos. Apunta cada petición.
 */
function demonio(ids: readonly string[], k: number, doc = coleccion(ids)) {
  const peticiones: Record<string, unknown>[] = [];
  const pedir = (p: Record<string, unknown>): Promise<unknown> => {
    peticiones.push(p);
    // Una guarda de la prueba: más peticiones que esto es un bucle del código.
    if (peticiones.length > Math.min(ids.length + 5, 1000)) throw new Error("demasiadas páginas");
    const after = typeof p["after"] === "string" ? p["after"] : undefined;
    const quedan = [...ids]
      .filter((id) => after === undefined || porBytes(id, after) > 0)
      .sort(porBytes);
    const servidos = p["paged"] === true ? quedan.slice(0, Math.max(1, k)) : quedan;
    return Promise.resolve({
      kb_id: "kb1",
      collection_state: estadoBase64(doc),
      nodes: servidos.map((id) => ({ id, state: "" })),
      principal: HB,
      epoch: 0,
      ...(servidos.length < quedan.length ? { next_after: servidos.at(-1) } : {}),
    });
  };
  return { pedir, peticiones };
}

/** Une con `pedir` y aplica cada colección a un Y.Doc; da el resultado y lo aplicado. */
async function unir(pedir: (p: Record<string, unknown>) => Promise<unknown>, sigue = () => true) {
  const aplicados: string[] = [];
  const doc = new Y.Doc();
  const r = await unirsePorPaginas({
    kb: "kb1",
    huella: HB,
    pedir,
    aplicar: (e) => {
      aplicados.push(e);
      Y.applyUpdate(doc, Buffer.from(e, "base64"));
    },
    sigue,
  });
  return { r, aplicados, doc };
}

describe("kb/join por páginas", () => {
  it("la primera página pide «paged» sin «after»; las demás, con el «after» que se le dé", () => {
    expect(peticionUnion("kb1", undefined)).toStrictEqual({ kb_id: "kb1", paged: true });
    expect(peticionUnion("kb1", "n7")).toStrictEqual({ kb_id: "kb1", paged: true, after: "n7" });
  });

  it("compara los identificadores como MAE (bytes de UTF-8), no como JavaScript (UTF-16)", () => {
    // U+FF61 va antes que U+1D11E en MAE; en UTF-16, el par sustituto (0xD834) va antes que 0xFF61.
    expect(FF61 < CLAVE).toBe(false);
    expect(compararComoMae(FF61, CLAVE)).toBeLessThan(0);
    expect(compararComoMae("n1", "n1")).toBe(0);
    expect(compararComoMae("n1", "n10")).toBeLessThan(0);
    fc.assert(
      fc.property(fc.string({ unit: "grapheme" }), fc.string({ unit: "grapheme" }), (a, b) => {
        expect(Math.sign(compararComoMae(a, b))).toBe(Math.sign(porBytes(a, b)));
      }),
    );
  });

  it("una KB que cabe en una página: una petición, su colección aplicada, y unida", async () => {
    const d = demonio(["n1", "n2", "n3"], 10);
    const { r, aplicados } = await unir(d.pedir);
    expect(r).toBe(true);
    expect(d.peticiones).toStrictEqual([{ kb_id: "kb1", paged: true }]);
    expect(aplicados).toHaveLength(1);
  });

  it("un demonio sin páginas (no mira «paged»): todo en una respuesta, sin next_after, y unida", async () => {
    const ids = ["a", "b", "c"];
    const d = demonio(ids, 1);
    const sinPaginas = (p: Record<string, unknown>) => d.pedir({ ...p, paged: undefined });
    const { r } = await unir(sinPaginas);
    expect(r).toBe(true);
    expect(d.peticiones).toHaveLength(1);
  });

  it("sigue next_after hasta la última página, con el «after» de cada una, y aplica todas las colecciones", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.string({ unit: "grapheme", minLength: 1, maxLength: 6 }), {
          maxLength: 30,
        }),
        fc.integer({ min: 1, max: 8 }),
        async (ids, k) => {
          const d = demonio(ids, k);
          const { r, aplicados } = await unir(d.pedir);
          expect(r).toBe(true);
          const paginas = Math.max(1, Math.ceil(ids.length / k));
          expect(d.peticiones).toHaveLength(paginas);
          expect(aplicados).toHaveLength(paginas);
          // Cada «after», el último nodo de la página anterior en el orden de MAE.
          const orden = [...ids].sort(porBytes);
          d.peticiones.forEach((p, i) => {
            expect(p).toStrictEqual(
              i === 0
                ? { kb_id: "kb1", paged: true }
                : { kb_id: "kb1", paged: true, after: orden[i * k - 1] },
            );
          });
        },
      ),
    );
  });

  it("un error a medias sale tal cual: no cuenta como unida y no se pide nada más", async () => {
    const d = demonio(["n1", "n2", "n3"], 1);
    const fallo = new Error("tenant budget exhausted");
    let n = 0;
    const pedir = (p: Record<string, unknown>) => (++n === 2 ? Promise.reject(fallo) : d.pedir(p));
    const aplicados: string[] = [];
    await expect(
      unirsePorPaginas({
        kb: "kb1",
        huella: HB,
        pedir,
        aplicar: (e) => aplicados.push(e),
        sigue: () => true,
      }),
    ).rejects.toBe(fallo);
    expect(n).toBe(2);
    expect(aplicados).toHaveLength(1);
  });

  it("si deja de seguir a medias (otra conexión, el proveedor terminado), no pide más y no cuenta como unida", async () => {
    const d = demonio(["n1", "n2", "n3"], 1);
    let sigue = true;
    const { r, aplicados } = await unir(
      (p) => {
        const v = d.pedir(p);
        sigue = false;
        return v;
      },
      () => sigue,
    );
    expect(r).toBe(false);
    expect(d.peticiones).toHaveLength(1);
    expect(aplicados).toHaveLength(1);
  });

  /** Un demonio cuyas páginas, desde la segunda, cambia `f`. */
  function conPaginas(
    ids: readonly string[],
    f: (r: Record<string, unknown>, n: number) => Record<string, unknown>,
  ) {
    const d = demonio(ids, 1);
    let n = 0;
    const pedir = async (p: Record<string, unknown>) => {
      const r = (await d.pedir(p)) as Record<string, unknown>;
      return ++n === 1 ? r : f(r, n);
    };
    return { pedir, peticiones: d.peticiones };
  }

  it("un next_after que se repite, o que vuelve atrás, es un error, no un bucle", async () => {
    // La primera página acaba en n1. Repite: la segunda («after»: n1) dice n1 otra vez. Vuelve atrás:
    // la segunda dice n2, y la tercera («after»: n2), n1.
    for (const segunda of ["n1", "n2"]) {
      const d = conPaginas(["n1", "n2", "n3"], (r, n) => ({
        ...r,
        next_after: n === 2 ? segunda : "n1",
      }));
      const e = await unir(d.pedir).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(UnionImposible);
      expect((e as Error).message).toMatch(/no avanza/);
      expect(d.peticiones.length).toBeLessThanOrEqual(3);
    }
  });

  it("el avance es en el orden de MAE: tras U+FF61 va U+1D11E (en JavaScript iría antes)", async () => {
    // Páginas de uno: U+FF61, U+1D11E, U+1F600; la segunda dice next_after U+1D11E tras U+FF61.
    const d = demonio([RISA, CLAVE, FF61], 1);
    const { r } = await unir(d.pedir);
    expect(r).toBe(true);
    expect(d.peticiones.map((p) => p["after"])).toStrictEqual([undefined, FF61, CLAVE]);
  });

  /** `n` con seis cifras: el orden de los bytes es el de los números. */
  const nombre = (i: number) => `n${String(i).padStart(6, "0")}`;

  /**
   * Un demonio cuya colección empieza con `n0` nodos y crece uno (más adelante que todos) con cada
   * página que sirve, hasta tener `total`: una página por nodo, así que da `total` páginas.
   */
  function creciente(n0: number, total: number) {
    const ids = Array.from({ length: n0 }, (_, i) => nombre(i));
    const doc = coleccion(ids);
    const d = demonio(ids, 1, doc);
    const pedir = async (p: Record<string, unknown>) => {
      const r = await d.pedir(p);
      if (ids.length < total) {
        const id = nombre(ids.length);
        ids.push(id);
        (doc.getMap("collection").get("nodes") as Y.Map<unknown>).set(id, id);
      }
      return r;
    };
    return { pedir, peticiones: d.peticiones };
  }

  it("el tope de páginas es 2n + 16 con los n nodos de la primera página: hasta ahí une una KB que crece; una más es UnionImposible, sin pedir más", async () => {
    expect(paginasMaximas(0)).toBe(16);
    expect(paginasMaximas(2)).toBe(20);
    // Desde dos nodos: con uno, la primera página ya es la última (crece después de servirla).
    for (const n0 of [2, 7, 20]) {
      const tope = paginasMaximas(n0);
      // Crece justo hasta el tope: una página por nodo, tantas como el tope.
      const justo = creciente(n0, tope);
      expect((await unir(justo.pedir)).r).toBe(true);
      expect(justo.peticiones).toHaveLength(tope);
      // Un nodo más: pasaría del tope.
      const mas = creciente(n0, tope + 1);
      const e = await unir(mas.pedir).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(UnionImposible);
      expect((e as Error).message).toBe(`kb/join no acaba: más de ${String(tope)} páginas`);
      expect(mas.peticiones).toHaveLength(tope);
    }
  });

  it("un demonio cuya colección crece con cada página sin acabar: para en el tope que dio la primera, no lo agranda lo que crece", async () => {
    const d = creciente(2, 100_000);
    const e = await unir(d.pedir).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(UnionImposible);
    expect(d.peticiones).toHaveLength(paginasMaximas(2));
  });

  it("una KB que crece mientras se une, tanto como tenía: se une", async () => {
    const d = creciente(5, 10);
    expect((await unir(d.pedir)).r).toBe(true);
    expect(d.peticiones).toHaveLength(10);
  });

  it("una primera página con una colección que no se puede leer: UnionImposible, sin aplicarla", async () => {
    const aplicados: string[] = [];
    const e = await unirsePorPaginas({
      kb: "kb1",
      huella: HB,
      pedir: () => Promise.resolve({ collection_state: "AQ==", principal: HB }),
      aplicar: (x) => aplicados.push(x),
      sigue: () => true,
    }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(UnionImposible);
    expect((e as Error).message).toMatch(/^la colección de la KB no se pudo leer/);
    expect(aplicados).toEqual([]);
  });

  it("un next_after que no es texto ni null es un error, no el final; null es el final", async () => {
    for (const malo of [5, {}, true, ["n2"]]) {
      const d = conPaginas(["n1", "n2", "n3"], (r) => ({ ...r, next_after: malo }));
      const e = await unir(d.pedir).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(UnionImposible);
      expect((e as Error).message).toMatch(/next_after no es texto ni null/);
    }
    const d = conPaginas(["n1", "n2", "n3"], (r) => ({ ...r, next_after: null }));
    expect((await unir(d.pedir)).r).toBe(true);
    expect(d.peticiones).toHaveLength(2);
  });

  it("deja de ser miembro entre páginas (pending): no puede unirse, y la colección de esa página no se aplica", async () => {
    const d = conPaginas(["n1", "n2", "n3"], () => ({ kb_id: "kb1", status: "pending" }));
    const aplicados: string[] = [];
    const e = await unirsePorPaginas({
      kb: "kb1",
      huella: HB,
      pedir: d.pedir,
      aplicar: (x) => aplicados.push(x),
      sigue: () => true,
    }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(UnionImposible);
    expect((e as Error).message).toBe(
      "esta identidad no es miembro de la KB (solicitud pendiente)",
    );
    expect(aplicados).toHaveLength(1);
  });

  it("otro principal, o ninguno, en una página que no es la primera: no puede unirse, sin aplicar esa página", async () => {
    for (const [principal, mensaje] of [
      [HC, "kb/join autorizó a otro principal que el de la sesión"],
      [undefined, "kb/join no dice con qué principal autorizó"],
      [null, "kb/join no dice con qué principal autorizó"],
      ["", "kb/join no dice con qué principal autorizó"],
    ] as const) {
      const d = conPaginas(["n1", "n2", "n3"], (r) => ({ ...r, principal }));
      const aplicados: string[] = [];
      const e = await unirsePorPaginas({
        kb: "kb1",
        huella: HB,
        pedir: d.pedir,
        aplicar: (x) => aplicados.push(x),
        sigue: () => true,
      }).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(UnionImposible);
      expect((e as Error).message).toBe(mensaje);
      expect(aplicados).toHaveLength(1);
    }
  });

  it("un cambio de rol y de época entre páginas: vale el de la última página (se aplican todas)", async () => {
    const doc = coleccion(["n1", "n2", "n3"]);
    const d = demonio(["n1", "n2", "n3"], 1, doc);
    let n = 0;
    const pedir = async (p: Record<string, unknown>) => {
      const r = await d.pedir(p);
      // Tras servir la primera página, el dueño la hace lectora (otra época).
      if (++n === 1)
        (doc.getMap("collection").get("member_roles") as Y.Map<unknown>).set(HB, {
          role: "viewer",
          label: "b",
          epoch: "1000003",
        });
      return r;
    };
    const { r, aplicados, doc: aplicada } = await unir(pedir);
    expect(r).toBe(true);
    expect(aplicados).toHaveLength(3);
    expect(leerColeccion(aplicada, HB).miembro).toStrictEqual({ rol: "viewer", epoca: 1000003n });
  });

  it("leerPaginaUnion: una respuesta que no es un objeto no trae la colección", () => {
    for (const r of [null, undefined, "x", 3]) {
      expect(() => leerPaginaUnion(r, HB, undefined)).toThrow(
        new UnionImposible("kb/join sin estado de la colección"),
      );
    }
  });
});

describe("la encarnación de la KB en kb/join (MAE, desde 0.14.339)", () => {
  const base = { collection_state: estadoBase64(coleccion(["n1"])), principal: HB };
  const leer = (incarnation: unknown) =>
    leerPaginaUnion(incarnation === undefined ? base : { ...base, incarnation }, HB, undefined);

  it("se lee como u64 en decimal; sin ella (un demonio de antes), 0n", () => {
    expect(leer(undefined).encarnacion).toBe(0n);
    expect(leer("0").encarnacion).toBe(0n);
    expect(leer("123").encarnacion).toBe(123n);
    expect(leer("18446744073709551615").encarnacion).toBe((1n << 64n) - 1n);
  });

  it("otra cosa no se adivina: UnionImposible", () => {
    for (const v of [
      0,
      7,
      null,
      "",
      "01",
      "-1",
      "1e3",
      " 1",
      "18446744073709551616",
      "1".repeat(21),
    ])
      expect(() => leer(v), JSON.stringify(v)).toThrow(UnionImposible);
  });

  it("se aplica con cada página; si cambia entre páginas (una restauración a mitad), no se une", async () => {
    const d = demonio(["a", "b", "c"], 1);
    const conEncarnacion = (inc: (n: number) => string) => {
      let n = 0;
      return async (p: Record<string, unknown>) => ({
        ...((await d.pedir(p)) as Record<string, unknown>),
        incarnation: inc(n++),
      });
    };
    const vistas: bigint[] = [];
    const r = await unirsePorPaginas({
      kb: "kb1",
      huella: HB,
      pedir: conEncarnacion(() => "9"),
      aplicar: (_e, inc) => vistas.push(inc),
      sigue: () => true,
    });
    expect(r).toBe(true);
    expect(vistas).toStrictEqual([9n, 9n, 9n]);

    const aplicadas: bigint[] = [];
    await expect(
      unirsePorPaginas({
        kb: "kb1",
        huella: HB,
        pedir: conEncarnacion((n) => (n === 0 ? "9" : "10")),
        aplicar: (_e, inc) => aplicadas.push(inc),
        sigue: () => true,
      }),
    ).rejects.toThrow(EncarnacionCambiada);
    // La primera página se aplicó; la de la otra encarnación, no. Y no es UnionImposible (que termina
    // la sesión): quien llama vuelve a conectar.
    expect(aplicadas).toStrictEqual([9n]);
  });
});
