// SPDX-License-Identifier: GPL-3.0-or-later
// Las carpetas virtuales de una KB (ADR-0008, enmienda del 2026-12-08): el árbol de padres primarios,
// proyectado aquí de las aristas que da MAE. Puro: lo prueba pruebas/unidad/carpetas.test.ts.
//
// - Una página dice dónde está con =:PART_OF:= en su cajón, un solo enlace: su padre primario. Otros
//   padres, en =:ALSO_PART_OF:=. MAE da cada enlace de un cajón como una arista [src, dst, rel, origin]
//   con rel = la clave en minúsculas (=part_of=, =also_part_of=), pidiéndolas con "reading": "all"; y
//   las da ordenadas por destino, así que el orden en que se escribieron no se sabe: por eso el primario
//   va en su propia clave.
// - La carpeta es su página índice (tipo =index=), o la portada de la KB. Un padre que no es ninguna de
//   las dos no hace carpeta.
// - Precedencia: el padre primario, si vale; si no, el primero (por id) de =:ALSO_PART_OF:= que valga;
//   si no, la página queda en la raíz.
// - Los conflictos se dicen y nunca esconden una página: varios padres primarios (se elige, siempre
//   igual, el de id menor que valga), un padre que no es un índice, uno que no está (o no se puede
//   leer) y un ciclo (sus páginas pierden el padre y quedan en la raíz).

/** Una arista de kb/query.graph: [origen, destino, relación, de dónde sale]. */
export type GraphEdge = readonly [src: string, dst: string, rel: string, origin: string];

/** Lo que hace falta de cada página del índice. */
export interface FolderPage {
  readonly id: string;
  /** Su tipo (:KIND:); «index» hace carpeta. */
  readonly tipo?: string | undefined;
  /**
   * El orden de sus páginas, si es una carpeta (:CHILD_ORDER:): con CHILD_ORDER_DESC, de la última a la
   * primera por título (las carpetas fechadas, cuyos títulos empiezan por la fecha: la más reciente
   * arriba). Cualquier otro valor, o ninguno, el orden de siempre.
   */
  readonly ordenHijas?: string | undefined;
}

/** La propiedad del orden de las páginas de una carpeta, y el valor que lo invierte. */
export const CHILD_ORDER_KEY = "CHILD_ORDER";
export const CHILD_ORDER_DESC = "title-descending";

import { idLinksOf } from "./enlaces-cuerpo.ts";

export const PRIMARY_REL = "part_of";
export const ALSO_REL = "also_part_of";
const INDEX_KIND = "index";

export type ConflictKind = "several_primary" | "not_an_index" | "missing" | "cycle";

export interface Conflict {
  readonly page: string;
  readonly kind: ConflictKind;
  /** Los padres que lo causan (los primarios, el que no vale o no está), por id. */
  readonly parents: readonly string[];
}

export interface FolderTree {
  /** Si alguna página dice dónde está: sin ninguna, no hay árbol (y se agrupa como antes). */
  readonly hasStructure: boolean;
  /** El padre de cada página que tiene uno que vale. */
  readonly parentOf: ReadonlyMap<string, string>;
  /** Las hijas de cada carpeta, por id (sin ordenar: el orden es de quien pinta). */
  readonly childrenOf: ReadonlyMap<string, readonly string[]>;
  /** Las páginas sin padre que valga (las de arriba), por id. */
  readonly roots: readonly string[];
  readonly conflicts: readonly Conflict[];
}

const isFolderPage = (p: FolderPage | undefined, home: string | undefined): boolean =>
  p !== undefined && (p.id === home || p.tipo?.trim().toLowerCase() === INDEX_KIND);

/**
 * El árbol de `pages` según sus aristas `part_of` y `also_part_of` (de `edges`; las demás no cuentan).
 * `home`, la portada de la KB (=home_node=): vale como carpeta aunque no sea un índice, y nunca tiene
 * padre (es la raíz).
 */
export function projectFolders(
  pages: readonly FolderPage[],
  edges: readonly GraphEdge[],
  home?: string,
): FolderTree {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const primary = new Map<string, Set<string>>();
  const also = new Map<string, Set<string>>();
  let hasStructure = false;
  for (const [src, dst, rel] of edges) {
    const into = rel === PRIMARY_REL ? primary : rel === ALSO_REL ? also : undefined;
    if (into === undefined || !byId.has(src) || src === home) continue;
    hasStructure = true;
    let s = into.get(src);
    if (s === undefined) into.set(src, (s = new Set()));
    s.add(dst);
  }

  const conflicts: Conflict[] = [];
  const parentOf = new Map<string, string>();
  const valid = (id: string) => isFolderPage(byId.get(id), home);
  const sorted = (s: Set<string> | undefined) => [...(s ?? [])].sort();

  for (const p of pages) {
    if (p.id === home) continue;
    const ps = sorted(primary.get(p.id));
    if (ps.length > 1) conflicts.push({ page: p.id, kind: "several_primary", parents: ps });
    for (const x of [...ps, ...sorted(also.get(p.id))]) {
      if (x === p.id) continue;
      if (!byId.has(x)) conflicts.push({ page: p.id, kind: "missing", parents: [x] });
      else if (!valid(x)) conflicts.push({ page: p.id, kind: "not_an_index", parents: [x] });
    }
    const chosen = ps.find(valid) ?? sorted(also.get(p.id)).find((x) => x !== p.id && valid(x));
    if (chosen !== undefined && chosen !== p.id) parentOf.set(p.id, chosen);
  }

  // Los ciclos: subiendo de cada página, si se vuelve a una ya vista en el mismo camino, todo el ciclo
  // pierde el padre.
  const done = new Set<string>();
  for (const start of parentOf.keys()) {
    if (done.has(start)) continue;
    const path: string[] = [];
    const onPath = new Set<string>();
    let at: string | undefined = start;
    while (at !== undefined && !done.has(at) && !onPath.has(at)) {
      path.push(at);
      onPath.add(at);
      at = parentOf.get(at);
    }
    if (at !== undefined && onPath.has(at)) {
      const cycle = path.slice(path.indexOf(at));
      for (const c of cycle) {
        conflicts.push({ page: c, kind: "cycle", parents: [parentOf.get(c) ?? ""] });
        parentOf.delete(c);
      }
    }
    for (const x of path) done.add(x);
  }

  const childrenOf = new Map<string, string[]>();
  const roots: string[] = [];
  for (const p of pages) {
    const parent = parentOf.get(p.id);
    if (parent === undefined) {
      roots.push(p.id);
      continue;
    }
    let c = childrenOf.get(parent);
    if (c === undefined) childrenOf.set(parent, (c = []));
    c.push(p.id);
  }
  conflicts.sort((a, b) =>
    a.page < b.page ? -1 : a.page > b.page ? 1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0,
  );
  return { hasStructure, parentOf, childrenOf, roots, conflicts };
}

/** La cadena de carpetas de `id`, de arriba abajo, sin ella misma (las migas). */
export function breadcrumbsOf(tree: FolderTree, id: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>([id]);
  let at = tree.parentOf.get(id);
  while (at !== undefined && !seen.has(at)) {
    out.unshift(at);
    seen.add(at);
    at = tree.parentOf.get(at);
  }
  return out;
}

/** Un nodo del árbol tal como se enseña: la página y, si es una carpeta, sus hijas ya ordenadas. */
export interface ShownNode<P extends FolderPage> {
  readonly page: P;
  readonly children: readonly ShownNode<P>[];
}

/**
 * El árbol para el explorador, como el del sitio: arriba, las carpetas de la portada (`home`) y las
 * demás páginas sin padre, y la portada misma como una página suelta; en cada nivel, primero las
 * carpetas (las que tienen hijas) y luego las páginas, cada grupo por `order` (el título). En una carpeta
 * con :CHILD_ORDER: title-descending, sus páginas van al revés (sus carpetas, como siempre): solo en ella,
 * no en las de dentro.
 */
export function shownTree<P extends FolderPage>(
  pages: readonly P[],
  tree: FolderTree,
  order: (a: P, b: P) => number,
  home?: string,
): ShownNode<P>[] {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const build = (ids: readonly string[], seen: ReadonlySet<string>, folder?: P): ShownNode<P>[] => {
    const nodes: ShownNode<P>[] = [];
    for (const id of ids) {
      const page = byId.get(id);
      if (page === undefined || seen.has(id)) continue;
      const kids = id === home ? [] : (tree.childrenOf.get(id) ?? []);
      nodes.push({ page, children: build(kids, new Set([...seen, id]), page) });
    }
    const desc = folder?.ordenHijas?.trim().toLowerCase() === CHILD_ORDER_DESC;
    return nodes.sort((a, b) => {
      const af = a.children.length > 0;
      const bf = b.children.length > 0;
      if (af !== bf) return Number(bf) - Number(af);
      return desc && !af ? order(b.page, a.page) : order(a.page, b.page);
    });
  };
  const top = [...tree.roots];
  if (home !== undefined) top.push(...(tree.childrenOf.get(home) ?? []));
  return build(top, new Set());
}

/**
 * Las migas de `id`: la portada (`homeId`, si la KB la tiene y no es esta) y sus carpetas (`trail`, de
 * arriba abajo, que ya puede empezar por ella).
 */
export function trailWithHome<P extends { readonly id: string }>(
  id: string,
  trail: readonly P[],
  pages: readonly P[] | undefined,
  homeId: string,
): P[] {
  if (id === homeId || trail[0]?.id === homeId) return [...trail];
  const home = pages?.find((p) => p.id === homeId);
  return home === undefined ? [...trail] : [home, ...trail];
}

/**
 * Las aristas part_of y also_part_of del cajón de una página (sus propiedades: la lista publicada, que
 * no tiene kb/query.graph para quien solo lee), con la regla de MAE (org_ingest::property_rel): la
 * relación es la clave en minúsculas, sin el «+» del final; solo cuentan los enlaces id:.
 */
export function propertyEdges(
  src: string,
  properties: Readonly<Record<string, string>>,
): GraphEdge[] {
  const out: GraphEdge[] = [];
  for (const [key, value] of Object.entries(properties)) {
    const rel = key.toLowerCase().replace(/\+$/, "");
    if (rel !== PRIMARY_REL && rel !== ALSO_REL) continue;
    for (const dst of new Set(idLinksOf(value))) out.push([src, dst, rel, "property"]);
  }
  return out;
}
