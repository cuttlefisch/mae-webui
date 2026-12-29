// SPDX-License-Identifier: GPL-3.0-or-later
// Las carpetas virtuales (src/editor/carpetas.ts; ADR-0008, enmienda del 2026-12-08): el árbol de
// padres primarios, sus conflictos y las migas.
import { describe, expect, test } from "vitest";
import {
  breadcrumbsOf,
  shownTree,
  trailWithHome,
  projectFolders,
  propertyEdges,
  type FolderPage,
  type GraphEdge,
} from "../../src/editor/carpetas.ts";

const idx = (id: string): FolderPage => ({ id, tipo: "index" });
const page = (id: string, tipo?: string): FolderPage =>
  tipo === undefined ? { id } : { id, tipo };
const part = (src: string, dst: string): GraphEdge => [src, dst, "part_of", "property"];
const also = (src: string, dst: string): GraphEdge => [src, dst, "also_part_of", "property"];
const sortedChildren = (t: ReturnType<typeof projectFolders>, id: string) =>
  [...(t.childrenOf.get(id) ?? [])].sort();

describe("projectFolders", () => {
  test("sin ninguna arista part_of no hay estructura: todo en la raíz, sin conflictos", () => {
    const t = projectFolders([page("a"), idx("i")], [["a", "i", "references", "body"]]);
    expect(t.hasStructure).toBe(false);
    expect([...t.roots].sort()).toEqual(["a", "i"]);
    expect(t.conflicts).toEqual([]);
  });

  test("el árbol: cada página bajo su índice, los índices bajo el suyo, la portada arriba", () => {
    const t = projectFolders(
      [page("home", "note"), idx("proc"), idx("proc-acc"), page("p1"), page("p2"), page("suelta")],
      [part("proc", "home"), part("proc-acc", "proc"), part("p1", "proc-acc"), part("p2", "proc")],
      "home",
    );
    expect(t.hasStructure).toBe(true);
    expect([...t.roots].sort()).toEqual(["home", "suelta"]);
    expect(sortedChildren(t, "home")).toEqual(["proc"]);
    expect(sortedChildren(t, "proc")).toEqual(["p2", "proc-acc"]);
    expect(sortedChildren(t, "proc-acc")).toEqual(["p1"]);
    expect(t.conflicts).toEqual([]);
    expect(breadcrumbsOf(t, "p1")).toEqual(["home", "proc", "proc-acc"]);
    expect(breadcrumbsOf(t, "home")).toEqual([]);
  });

  test("la portada nunca tiene padre, aunque diga uno", () => {
    const t = projectFolders([page("home"), idx("i")], [part("home", "i")], "home");
    expect(t.parentOf.has("home")).toBe(false);
    expect(t.hasStructure).toBe(false);
  });

  test("el padre primario manda sobre also_part_of", () => {
    const t = projectFolders([idx("a"), idx("b"), page("p")], [part("p", "b"), also("p", "a")]);
    expect(t.parentOf.get("p")).toBe("b");
  });

  test("varios primarios: conflicto, y siempre el mismo (el de id menor que vale)", () => {
    const edges = [part("p", "z"), part("p", "m"), part("p", "a")];
    const pages = [page("a"), idx("m"), idx("z"), page("p")];
    const t = projectFolders(pages, edges);
    expect(t.parentOf.get("p")).toBe("m");
    expect(t.conflicts).toContainEqual({
      page: "p",
      kind: "several_primary",
      parents: ["a", "m", "z"],
    });
    expect(t.conflicts).toContainEqual({ page: "p", kind: "not_an_index", parents: ["a"] });
    // El orden de las aristas no cambia nada (MAE las da ordenadas por destino; da igual).
    expect(projectFolders(pages, [...edges].reverse()).parentOf.get("p")).toBe("m");
  });

  test("un padre que no es un índice: conflicto; si hay otro que vale, ese", () => {
    const t = projectFolders([page("n"), idx("i"), page("p")], [part("p", "n"), also("p", "i")]);
    expect(t.parentOf.get("p")).toBe("i");
    expect(t.conflicts).toEqual([{ page: "p", kind: "not_an_index", parents: ["n"] }]);
  });

  test("un padre que no está (o no se puede leer): conflicto, y la página en la raíz", () => {
    const t = projectFolders([page("p")], [part("p", "fuera")]);
    expect(t.roots).toEqual(["p"]);
    expect(t.conflicts).toEqual([{ page: "p", kind: "missing", parents: ["fuera"] }]);
  });

  test("un ciclo: sus páginas pierden el padre y quedan en la raíz, cada una con su conflicto", () => {
    const t = projectFolders(
      [idx("a"), idx("b"), idx("c"), page("p")],
      [part("a", "b"), part("b", "c"), part("c", "a"), part("p", "a")],
    );
    expect([...t.roots].sort()).toEqual(["a", "b", "c"]);
    expect(t.parentOf.get("p")).toBe("a");
    expect(t.conflicts.filter((c) => c.kind === "cycle").map((c) => c.page)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(breadcrumbsOf(t, "p")).toEqual(["a"]);
  });

  test("una página que se nombra a sí misma no es su propia carpeta", () => {
    const t = projectFolders([idx("i")], [part("i", "i")]);
    expect(t.roots).toEqual(["i"]);
    expect(t.parentOf.size).toBe(0);
  });

  test("ninguna página se pierde: cada una está en la raíz o bajo un padre, una sola vez", () => {
    const pages = [idx("a"), idx("b"), page("p"), page("q"), page("r")];
    const t = projectFolders(pages, [
      part("p", "a"),
      part("q", "b"),
      part("b", "a"),
      part("r", "nada"),
      part("a", "b"),
    ]);
    const placed = [...t.roots, ...[...t.childrenOf.values()].flat()].sort();
    expect(placed).toEqual(pages.map((p) => p.id).sort());
  });

  test("las aristas de páginas que no están en el índice no cuentan", () => {
    const t = projectFolders([idx("i")], [part("otra", "i")]);
    expect(t.hasStructure).toBe(false);
    expect(t.childrenOf.size).toBe(0);
  });
});

describe("shownTree", () => {
  const byId = (a: FolderPage, b: FolderPage) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const shape = (ns: readonly { page: FolderPage; children: readonly unknown[] }[]): unknown =>
    ns.map((n) =>
      n.children.length === 0 ? n.page.id : { [n.page.id]: shape(n.children as typeof ns) },
    );

  test("las carpetas de la portada, arriba; la portada, suelta; carpetas antes que páginas", () => {
    const pages = [
      page("index"),
      idx("proc"),
      idx("glos"),
      idx("proc-acc"),
      page("p1"),
      page("p2"),
      page("suelta"),
      page("a-suelta"),
    ];
    const t = projectFolders(
      pages,
      [
        part("proc", "index"),
        part("glos", "index"),
        part("proc-acc", "proc"),
        part("p1", "proc-acc"),
        part("p2", "proc"),
      ],
      "index",
    );
    expect(shape(shownTree(pages, t, byId, "index"))).toEqual([
      { proc: [{ "proc-acc": ["p1"] }, "p2"] },
      "a-suelta",
      "glos",
      "index",
      "suelta",
    ]);
  });

  test("cada página sale una vez", () => {
    const pages = [page("index"), idx("a"), idx("b"), page("p")];
    const t = projectFolders(
      pages,
      [part("a", "index"), part("b", "a"), part("p", "b"), also("p", "a")],
      "index",
    );
    const ids: string[] = [];
    const walk = (ns: readonly { page: FolderPage; children: readonly unknown[] }[]) => {
      for (const n of ns) {
        ids.push(n.page.id);
        walk(n.children as typeof ns);
      }
    };
    walk(shownTree(pages, t, byId, "index"));
    expect(ids.sort()).toEqual(pages.map((p) => p.id).sort());
  });
});

describe("shownTree: :CHILD_ORDER: title-descending (las carpetas fechadas)", () => {
  type P = FolderPage & { titulo: string };
  const porTitulo = (a: P, b: P) => (a.titulo < b.titulo ? -1 : a.titulo > b.titulo ? 1 : 0);
  const p = (id: string, titulo: string, extra: Partial<P> = {}): P => ({ id, titulo, ...extra });
  const titulos = (ns: readonly { page: P; children: readonly unknown[] }[]): unknown =>
    ns.map((n) =>
      n.children.length === 0
        ? n.page.titulo
        : { [n.page.titulo]: titulos(n.children as typeof ns) },
    );
  const arbol = (orden: string | undefined) => {
    const pages: P[] = [
      p("index", "Portada"),
      p("reun", "Reuniones", {
        tipo: "index",
        ...(orden === undefined ? {} : { ordenHijas: orden }),
      }),
      p("anexos", "Anexos", { tipo: "index" }),
      p("zeta", "Zeta", { tipo: "index" }),
      p("r1", "2026-10-29 · Primera"),
      p("r2", "2026-11-06 · Segunda"),
      p("r3", "2026-11-13 · Tercera"),
      p("a1", "2026-01-01 · Anexo uno"),
      p("a2", "2026-02-01 · Anexo dos"),
      p("z1", "z"),
    ];
    const t = projectFolders(
      pages,
      [
        part("reun", "index"),
        ...["r2", "r1", "r3", "anexos", "zeta"].map((x) => part(x, "reun")),
        part("a1", "anexos"),
        part("a2", "anexos"),
        part("z1", "zeta"),
      ],
      "index",
    );
    return titulos(shownTree(pages, t, porTitulo, "index"));
  };

  test("en la carpeta marcada, sus páginas de la más reciente a la más antigua; sus carpetas, primero y como siempre", () => {
    expect(arbol("title-descending")).toEqual([
      {
        Reuniones: [
          { Anexos: ["2026-01-01 · Anexo uno", "2026-02-01 · Anexo dos"] },
          { Zeta: ["z"] },
          "2026-11-13 · Tercera",
          "2026-11-06 · Segunda",
          "2026-10-29 · Primera",
        ],
      },
      "Portada",
    ]);
  });

  test("sin la marca, con otro valor, o en las carpetas de dentro: el orden de siempre", () => {
    const deSiempre = [
      {
        Reuniones: [
          { Anexos: ["2026-01-01 · Anexo uno", "2026-02-01 · Anexo dos"] },
          { Zeta: ["z"] },
          "2026-10-29 · Primera",
          "2026-11-06 · Segunda",
          "2026-11-13 · Tercera",
        ],
      },
      "Portada",
    ];
    for (const v of [undefined, "descending", "title-ascending", "", "newest-first"])
      expect(arbol(v), String(v)).toEqual(deSiempre);
  });

  test("el valor, sin distinguir mayúsculas ni espacios alrededor", () => {
    const a = arbol("  Title-Descending ") as [{ Reuniones: unknown[] }];
    expect(a[0].Reuniones.slice(2)).toEqual([
      "2026-11-13 · Tercera",
      "2026-11-06 · Segunda",
      "2026-10-29 · Primera",
    ]);
  });
});

describe("trailWithHome", () => {
  const home = page("index");
  const a = idx("a");
  const p = page("p");
  const ps = [home, a, p];
  test("la portada delante de las carpetas, una vez", () => {
    expect(trailWithHome("p", [a], ps, "index").map((x) => x.id)).toEqual(["index", "a"]);
    expect(trailWithHome("p", [home, a], ps, "index").map((x) => x.id)).toEqual(["index", "a"]);
  });
  test("sin carpetas, solo la portada; en la portada, nada; sin portada, solo las carpetas", () => {
    expect(trailWithHome("p", [], ps, "index").map((x) => x.id)).toEqual(["index"]);
    expect(trailWithHome("index", [], ps, "index")).toEqual([]);
    expect(trailWithHome("p", [a], [a, p], "index").map((x) => x.id)).toEqual(["a"]);
    expect(trailWithHome("p", [], undefined, "index")).toEqual([]);
  });
});

describe("propertyEdges (el cajón del texto aprobado, para quien solo lee)", () => {
  test("la regla de MAE: clave en minúsculas sin el «+»; solo enlaces id:, sin repetir", () => {
    expect(
      propertyEdges("p", {
        PART_OF: "[[id:proc][Procedimientos]]",
        "ALSO_PART_OF+": "[[id:a][A]] [[id:b]] [[id:a][otra vez]] [[https://x.example][web]]",
        KIND: "index",
        SEE_ALSO: "[[id:z][Z]]",
      }),
    ).toEqual([
      ["p", "proc", "part_of", "property"],
      ["p", "a", "also_part_of", "property"],
      ["p", "b", "also_part_of", "property"],
    ]);
  });
  test("sin enlace id: (texto, web, fichero), ninguna arista", () => {
    expect(
      propertyEdges("p", {
        PART_OF: "proc",
        Part_Of: "[[file:x.org][x]]",
        part_of: "[[https://a]]",
      }),
    ).toEqual([]);
  });
  test("lo que sale de la lista publicada hace el mismo árbol que el grafo", () => {
    const pages = [page("index"), idx("proc"), page("p")];
    const props: Record<string, Record<string, string>> = {
      proc: { KIND: "index", PART_OF: "[[id:index][Inicio]]" },
      p: { PART_OF: "[[id:proc][Procedimientos]]" },
    };
    const t = projectFolders(
      pages,
      pages.flatMap((x) => propertyEdges(x.id, props[x.id] ?? {})),
      "index",
    );
    expect(breadcrumbsOf(t, "p")).toEqual(["index", "proc"]);
  });
});
