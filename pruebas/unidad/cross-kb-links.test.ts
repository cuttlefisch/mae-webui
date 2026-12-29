// SPDX-License-Identifier: GPL-3.0-or-later
// Los enlaces entre KB distintas (src/editor/cross-kb-links.ts). Lo que importa
// (una invariante): un enlace a una página que quien lee no puede leer sale
// byte a byte igual que uno a una página que no existe; ni título, ni extracto, ni que existe.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { componer, type Destino } from "../../src/mae-org/componer";
import { MAX_UNRESOLVED, unresolvedIds } from "../../src/mae-org/enlaces";
import {
  RESTRICTED,
  composeWithForeign,
  foreignLinksFrom,
  readForeignTargets,
  withForeignTargets,
  type ForeignLinks,
} from "../../src/editor/cross-kb-links";
import { maeOrg } from "./maeorg";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Lo que da MAE de verdad: kb/query.get de la página a1 de docs-a (pruebas/datos/kb-targets). */
const MAE_ANSWER = JSON.parse(
  readFileSync(
    join(import.meta.dirname, "..", "datos", "kb-targets", "query_get_targets.json"),
    "utf8",
  ),
) as unknown;
const MAE_LINKS = ["a2", "b1", "dup", "ha", "hb", "nowhere", "r1"];

const CURRENT = "kb-equipo";
const READABLE = new Set(["kb-equipo", "kb-general"]);
const OWN: Record<string, Destino> = {
  propia: { href: "/_/editor/kb-equipo/nodo/propia", title: "Una propia" },
};
const SECRET = "Diseño de la red interna";

/** La página compuesta como la compone la vista de lectura, con la respuesta `r` de MAE. */
function page(texto: string, r: unknown): string {
  const first = componer(maeOrg, {
    texto,
    enlaces: OWN,
    unresolvedText: RESTRICTED.es,
    listUnresolved: true,
  });
  const ids = first.unresolved ?? [];
  const foreign = readForeignTargets(r, ids, READABLE, CURRENT);
  if (foreign.size === 0) return first.html;
  return componer(maeOrg, {
    texto,
    enlaces: withForeignTargets(OWN, foreign),
    unresolvedText: RESTRICTED.es,
  }).html;
}

const one = (o: Record<string, unknown>) => ({ targets: [o] });

describe("unresolvedIds", () => {
  it("da los [[id:…]] que el mapa no tiene, sin repetir, sin los de la web ni los del mapa", () => {
    const texto = "* T\n[[id:a][d]] [[id:propia]] [[id:b::#x]] [[https://x.y][w]] [[id:a]]\n";
    expect(unresolvedIds(maeOrg, texto, OWN)).toEqual(["a", "b"]);
    expect(componer(maeOrg, { texto, enlaces: OWN, listUnresolved: true }).unresolved).toEqual([
      "a",
      "b",
    ]);
    expect(componer(maeOrg, { texto, enlaces: OWN }).unresolved).toBeUndefined();
  });

  it("da como mucho MAX_UNRESOLVED", () => {
    const links = Array.from({ length: MAX_UNRESOLVED + 5 }, (_, i) => `[[id:n${String(i)}]]`);
    expect(unresolvedIds(maeOrg, `* T\n${links.join(" ")}\n`, OWN)).toHaveLength(MAX_UNRESOLVED);
  });
});

describe("un enlace a otra KB", () => {
  it("que quien lee puede leer sale como enlace a la página en su KB, con su título", () => {
    const html = page(
      "* T\n[[id:glosario]]\n",
      one({ id: "glosario", kb_id: "kb-general", readable: true, title: "Glosario" }),
    );
    expect(html).toContain('href="/_/editor/kb-general/nodo/glosario"');
    expect(html).toContain(">Glosario</a>");
  });

  it("que no puede leer sale igual, byte a byte, que uno a una página que no existe", () => {
    const texto = "* T\n[[id:red]] y [[id:red][la red]]\n";
    const missing = page(texto, { targets: [] });
    const cases: unknown[] = [
      // Lo que dice MAE: sin KB y sin título; y lo mismo si no está en ninguna KB.
      { targets: [{ id: "red", readable: false }] },
      // Con una KB o un título que no debería traer: no se usan ni se pintan.
      { targets: [{ id: "red", readable: false, title: SECRET }] },
      { targets: [{ id: "red", readable: false, kb_id: "kb-general" }] },
      // Ambiguo (el id en dos KB que se pueden leer): sin resolver.
      { targets: [{ id: "red", readable: true, ambiguous: ["kb-general", "kb-privada"] }] },
      // Lo que debería decir MAE, con el título que no debería traer (y no se usa).
      one({ id: "red", kb_id: "kb-privada", readable: false, title: SECRET }),
      // «Legible» en una KB que quien lee no tiene: la lista de quien lee manda.
      one({ id: "red", kb_id: "kb-privada", readable: true, title: SECRET }),
      // Otras formas, cerradas.
      one({ id: "red", kb_id: "kb-privada", readable: "true", title: SECRET }),
      one({ id: "red", kb_id: "kb-general", readable: true, title: SECRET, excerpt: "x" }),
      one({ id: "red", kb_id: "kb-general", readable: true }),
      one({ id: "red", kb_id: "kb-general", readable: true, title: 7 }),
      one({ id: "red", kb_id: "../kb-general", readable: true, title: SECRET }),
      one({ id: "otro", kb_id: "kb-general", readable: true, title: SECRET }),
      {
        targets: [
          { id: "red", kb_id: "kb-general", readable: true, title: SECRET },
          { id: "red", kb_id: "kb-general", readable: true, title: "Otro" },
        ],
      },
      {
        targets: [
          { id: "red", kb_id: "kb-general", readable: 0, title: 0 },
          { id: "red", kb_id: "kb-general", readable: true, title: SECRET },
        ],
      },
      { targets: { red: { kb_id: "kb-general", readable: true, title: SECRET } } },
      null,
      "x",
      [],
    ];
    for (const r of cases) {
      const html = page(texto, r);
      expect(html).toBe(missing);
      expect(html).not.toContain(SECRET);
      expect(html).not.toContain("kb-privada");
      expect(html).not.toContain("<a ");
    }
    expect(missing).toContain(">restringido</span>");
    expect(missing).toContain(">la red</span>");
    expect(missing).not.toContain(">red<");
  });

  it("un apartado de una página de la propia KB (no está en su mapa) sale como enlace en ella", () => {
    const html = page(
      "* T\n[[id:apartado-7]]\n",
      one({ id: "apartado-7", kb_id: CURRENT, readable: true, title: "Una propia" }),
    );
    expect(html).toContain('href="/_/editor/kb-equipo/nodo/apartado-7"');
    expect(html).toContain(">Una propia</a>");
  });

  it("la página de la propia KB gana a una respuesta que la ponga en otra", () => {
    const foreign = readForeignTargets(
      one({ id: "propia", kb_id: "kb-general", readable: true, title: "Otra" }),
      ["propia"],
      READABLE,
      CURRENT,
    );
    expect(withForeignTargets(OWN, foreign)["propia"]).toEqual(OWN["propia"]);
  });

  it("ninguna respuesta da un destino en una KB que quien lee no tiene, ni para un id no pedido", () => {
    const field = fc.oneof(fc.string(), fc.boolean(), fc.constant(null), fc.integer());
    const entry = fc.record({
      id: fc.oneof(fc.constantFrom("a", "b", "c"), fc.string()),
      kb_id: fc.oneof(fc.constantFrom("kb-general", "kb-privada", CURRENT), fc.string()),
      readable: field,
      title: field,
    });
    fc.assert(
      fc.property(fc.array(entry, { maxLength: 6 }), (targets) => {
        const foreign = readForeignTargets({ targets }, ["a", "b"], READABLE, CURRENT);
        for (const [id, d] of foreign) {
          expect(["a", "b"]).toContain(id);
          // La de la página, o una de la lista de quien lee (READABLE ya tiene la de la página);
          // nunca kb-privada ni otra cualquiera.
          expect(d.kb === CURRENT || READABLE.has(d.kb)).toBe(true);
          expect(d.kb).not.toBe("kb-privada");
          const named = targets.filter((x) => x.id === id);
          expect(named).toHaveLength(1);
          expect(named[0]?.readable).toBe(true);
        }
      }),
    );
  });
});

describe("lo que da MAE de verdad (query_get_targets.json)", () => {
  it("de otra KB que se lee: su KB y su título; lo ambiguo, lo que no se lee y lo que no está: nada", () => {
    const found = readForeignTargets(
      MAE_ANSWER,
      MAE_LINKS,
      new Set(["docs-a", "docs-b"]),
      "docs-a",
    );
    expect(Object.fromEntries(found)).toEqual({
      a2: { kb: "docs-a", title: "Same KB page" },
      b1: { kb: "docs-b", title: "Other KB page" },
      ha: { kb: "docs-a", title: "Same KB page" },
      hb: { kb: "docs-b", title: "Other KB page" },
    });
  });

  it("una KB que no está en la lista de quien lee no se enlaza, aunque MAE la diga legible", () => {
    const found = readForeignTargets(MAE_ANSWER, MAE_LINKS, new Set(["docs-a"]), "docs-a");
    expect([...found.keys()].sort()).toEqual(["a2", "ha"]);
  });

  it("en la página: b1 lleva a su KB; dup, r1 y nowhere salen igual, restringidos", async () => {
    const texto = "* T\n[[id:b1]] [[id:dup]] [[id:r1]] [[id:nowhere]]\n";
    const entry = { texto, enlaces: OWN, unresolvedText: RESTRICTED.es };
    const compose = (e: Parameters<typeof componer>[1]) => Promise.resolve(componer(maeOrg, e));
    // Como la vista: los targets de la página leída (leerPaginaTrabajo) y las KB de quien lee.
    const targets = (MAE_ANSWER as { targets: unknown }).targets;
    const c = await composeWithForeign(
      compose,
      entry,
      "docs-a",
      foreignLinksFrom(targets, () => new Set(["docs-a", "docs-b"])),
    );
    expect(c.html).toContain('href="/_/editor/docs-b/nodo/b1"');
    expect(c.html).toContain(">Other KB page</a>");
    const restringidos = c.html.match(/<span class="org-unresolved"[^>]*>restringido<\/span>/g);
    expect(restringidos).toHaveLength(3);
    expect(c.html).not.toMatch(/docs-c|dup"|r1"|nowhere"/);
  });
});

describe("foreignLinksFrom", () => {
  it("sin las KB de quien lee, nada que preguntar: los enlaces a otras KB, sin resolver", () => {
    expect(
      foreignLinksFrom((MAE_ANSWER as { targets: unknown }).targets, undefined),
    ).toBeUndefined();
  });

  it("con skipKb (la vista publicada), los destinos de esa KB no cuentan; los de otras, sí", async () => {
    const targets = (MAE_ANSWER as { targets: unknown }).targets;
    const kbs = () => new Set(["docs-a", "docs-b"]);
    const leer = async (f: ForeignLinks | undefined) =>
      [
        ...readForeignTargets(await f?.resolve(MAE_LINKS), MAE_LINKS, kbs(), "docs-a").keys(),
      ].sort();
    // Sin skipKb, también los de la KB de la página (a2, ha); con él, solo los de docs-b.
    expect(await leer(foreignLinksFrom(targets, kbs))).toEqual(["a2", "b1", "ha", "hb"]);
    expect(await leer(foreignLinksFrom(targets, kbs, "docs-a"))).toEqual(["b1", "hb"]);
    // Sin targets (una revisión pedida por su id), ninguno.
    expect(await leer(foreignLinksFrom(undefined, kbs, "docs-a"))).toEqual([]);
  });
});

describe("composeWithForeign (la vista de lectura)", () => {
  const texto = "* T\n[[id:glosario]] [[id:propia]]\n";
  const entry = { texto, enlaces: OWN, unresolvedText: RESTRICTED.es };
  const readable = one({
    id: "glosario",
    kb_id: "kb-general",
    readable: true,
    title: "Glosario",
  });

  function run(foreign: ForeignLinks | undefined) {
    const calls: unknown[] = [];
    const compose = (e: Parameters<typeof componer>[1]) => {
      calls.push(e);
      return Promise.resolve(componer(maeOrg, e));
    };
    return { calls, done: composeWithForeign(compose, entry, CURRENT, foreign) };
  }

  it("pregunta solo por los que la KB no tiene, y enlaza los que valen", async () => {
    const asked: (readonly string[])[] = [];
    const { calls, done } = run({
      resolve: (ids) => {
        asked.push(ids);
        return Promise.resolve(readable);
      },
      readableKbs: () => READABLE,
    });
    const c = await done;
    expect(asked).toEqual([["glosario"]]);
    expect(calls).toHaveLength(2);
    expect(c.html).toContain('href="/_/editor/kb-general/nodo/glosario"');
  });

  it("sin la pregunta, sin la lista de quien lee, o si falla: restringido, sin preguntar otra vez", async () => {
    const restricted = componer(maeOrg, entry).html;
    expect(restricted).toContain(">restringido</span>");
    let asked = 0;
    const never = () => {
      asked += 1;
      return Promise.reject(new Error("no se pregunta"));
    };
    const cases: (ForeignLinks | undefined)[] = [
      undefined,
      { resolve: never, readableKbs: () => undefined },
      { resolve: () => Promise.reject(new Error("caído")), readableKbs: () => READABLE },
      { resolve: () => Promise.resolve(readable), readableKbs: () => new Set([CURRENT]) },
    ];
    for (const f of cases) {
      const { calls, done } = run(f);
      expect((await done).html).toBe(restricted);
      expect(calls).toHaveLength(1);
    }
    expect(asked).toBe(0);
  });

  it("sin enlaces a otras KB no pregunta", async () => {
    let asked = false;
    const compose = (e: Parameters<typeof componer>[1]) => Promise.resolve(componer(maeOrg, e));
    await composeWithForeign(compose, { ...entry, texto: "* T\n[[id:propia]]\n" }, CURRENT, {
      resolve: () => {
        asked = true;
        return Promise.resolve(readable);
      },
      readableKbs: () => READABLE,
    });
    expect(asked).toBe(false);
  });
});
