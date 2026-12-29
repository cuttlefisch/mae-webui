// SPDX-License-Identifier: GPL-3.0-or-later
// El grafo de la KB y los retroenlaces de una página, en la columna derecha del editor: de lo que da
// MAE (kb/query.graph, por la sesión del SharedWorker) y del índice de la KB, los datos del paquete
// quartz-chord-graph (vendor/quartz-chord-graph). Sin DOM: se prueba en pruebas/unidad/grafo.test.ts.
//
// Lo que lee kb/query.graph es la copia de trabajo (con los borradores): solo en el editor, nunca en
// el lector.
import type { GraphData, GraphEntry } from "../../vendor/quartz-chord-graph/mount.js";
import type { Language } from "./idioma.ts";
import type { NodoDelIndice } from "./mensajes.ts";

/** Lo que el grafo dibuja, y cómo se va de un slug del paquete al id de la página y vuelta. */
export interface GraphBuild {
  /** Por slug: una entrada por página del índice. */
  data: GraphData;
  /** MAE no dio todos los enlaces (su tope de una lectura). */
  truncated: boolean;
  /** Sin enlaces que enseñar: la KB está cifrada de extremo a extremo, o la respuesta no los trae. */
  noLinks: boolean;
  /** La KB está cifrada de extremo a extremo (MAE no puede leer sus enlaces). */
  encrypted: boolean;
  /** La respuesta no tiene la forma de kb/query.graph: no se dibuja nada. */
  invalid: boolean;
  idOf(slug: string): string | undefined;
  slugOf(id: string): string;
}

/** «prefijo:resto», con un prefijo de letras, cifras, «_» o «-» (hub:, atom:, source:…). */
const PREFIXED = /^([A-Za-z0-9_-]+):([\s\S]+)$/;

/**
 * El slug que se le querría dar a un id: «prefijo:resto» pasa a «prefijo/resto» (así el paquete agrupa
 * por carpetas las notas hub:, atom:, source:… en Rings y Bubbles). Sin prefijo, con la carpeta que le
 * da el explorador (`folder`: su tipo, o «Other pages»), «carpeta/id»: el paquete agrupa por el primer
 * tramo, y una KB de ids sin prefijo (UUID) salía en un solo anillo. Sin carpeta, tal cual.
 */
export function slugCandidate(id: string, folder?: string): string {
  const m = PREFIXED.exec(id);
  if (m) return `${m[1] ?? ""}/${m[2] ?? ""}`;
  // «carpeta/index» sería la página de la carpeta para el paquete: un id «index» queda tal cual.
  if (folder === undefined || folder.trim() === "" || id === "index") return id;
  return `${folder.replace(/\//g, "-")}/${id}`;
}

/**
 * Los slugs de unos ids, de ida y vuelta y sin choques. Por orden de id (el mismo resultado sea cual
 * sea el orden del índice): si el slug de uno ya lo tiene otro anterior, este se queda con su id tal
 * cual. Con este orden, su id siempre está libre («/» va antes que «:»: «a/b» se reparte antes que
 * «a:b»); el «~2», «~3»… de detrás es solo por si eso dejara de ser así.
 */
export function slugMap(
  ids: readonly string[],
  /** La carpeta de cada id sin prefijo (la del explorador), si la tiene. */
  folders: ReadonlyMap<string, string> = new Map(),
): {
  bySlug: ReadonlyMap<string, string>;
  byId: ReadonlyMap<string, string>;
} {
  const bySlug = new Map<string, string>();
  const byId = new Map<string, string>();
  const order = [...new Set(ids)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const id of order) {
    let slug = slugCandidate(id, folders.get(id));
    if (bySlug.has(slug)) slug = id;
    const base = slug;
    for (let n = 2; bySlug.has(slug); n++) slug = `${base}~${String(n)}`;
    bySlug.set(slug, id);
    byId.set(id, slug);
  }
  return { bySlug, byId };
}

/** La arista de MAE 0.14.260: cuatro elementos, los dos últimos (rel y origin) de texto. */
const esAristaConRel = (e: readonly unknown[]): boolean =>
  e.length === 4 && typeof e[2] === "string" && typeof e[3] === "string";

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Los datos del grafo: una entrada por página del índice (su título, o su id si no tiene; sus
 * etiquetas) con sus enlaces de `answer` (lo que contestó kb/query.graph). Un enlace a algo que no está
 * en el índice (roto, o de otra KB), desde algo que no está, a sí misma o repetido, fuera. Lo que no
 * tiene la forma de la respuesta no lanza: datos vacíos e `invalid`.
 */
/** Cómo agrupa el explorador (explorador.ts groupPages): el grafo agrupa igual. */
export interface Grouping {
  /** La carpeta de una página (folderOf con los tipos del catálogo), o undefined si no tiene. */
  folderOf(n: NodoDelIndice): string | undefined;
  /** La de las páginas sin carpeta cuando la KB tiene otras («Other pages»). */
  otherFolder?: string;
}

/** La carpeta de cada página, como en el explorador: sin la suya, «Other pages» si hay otras. */
export function foldersOf(
  index: readonly NodoDelIndice[],
  g: Grouping | undefined,
): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  if (!g) return out;
  const loose: string[] = [];
  for (const n of index) {
    const f = g.folderOf(n);
    if (f === undefined) loose.push(n.id);
    else out.set(n.id, f);
  }
  if (g.otherFolder !== undefined && out.size > 0)
    for (const id of loose) out.set(id, g.otherFolder);
  return out;
}

export function graphData(
  index: readonly NodoDelIndice[],
  answer: unknown,
  grouping?: Grouping,
): GraphBuild {
  const { bySlug, byId } = slugMap(
    index.map((n) => n.id),
    foldersOf(index, grouping),
  );
  const idOf = (slug: string) => bySlug.get(slug);
  const slugOf = (id: string) => byId.get(id) ?? id;
  const base = { idOf, slugOf };
  const edges = isRecord(answer) ? answer["edges"] : undefined;
  if (!isRecord(answer) || (edges !== undefined && !Array.isArray(edges)))
    return {
      ...base,
      data: {},
      truncated: false,
      noLinks: true,
      encrypted: false,
      invalid: true,
    };
  const encrypted = answer["encryption"] === "e2e";
  const noLinks = encrypted || !Array.isArray(edges);
  const truncated = answer["edges_truncated"] === true || answer["nodes_truncated"] === true;
  const links = new Map<string, Set<string>>();
  if (!noLinks && Array.isArray(edges))
    for (const e of edges as unknown[]) {
      // Un par [origen, destino] o, desde MAE 0.14.260 (#1119), [origen, destino, rel, origin], con los
      // dos primeros como antes: cualquier otra forma, fuera.
      if (!Array.isArray(e) || !(e.length === 2 || esAristaConRel(e))) continue;
      const [from, to] = e as unknown[];
      if (typeof from !== "string" || typeof to !== "string" || from === to) continue;
      if (!byId.has(from) || !byId.has(to)) continue;
      let out = links.get(from);
      if (!out) links.set(from, (out = new Set()));
      out.add(to);
    }
  const seen = new Set<string>();
  const entries: [string, GraphEntry][] = [];
  for (const n of index) {
    if (seen.has(n.id)) continue;
    seen.add(n.id);
    const slug = slugOf(n.id);
    const title = typeof n.titulo === "string" && n.titulo.trim() !== "" ? n.titulo : n.id;
    const to = [...(links.get(n.id) ?? [])].map(slugOf).sort();
    const tags = Array.isArray(n.etiquetas)
      ? n.etiquetas.filter((t): t is string => typeof t === "string")
      : [];
    entries.push([slug, { slug, title, links: to, ...(tags.length > 0 ? { tags } : {}) }]);
  }
  // fromEntries: un slug «__proto__» es una clave más, no el prototipo del objeto.
  return {
    ...base,
    data: Object.fromEntries(entries),
    truncated,
    noLinks,
    encrypted,
    invalid: false,
  };
}

/** Las páginas que enlazan con `slug`, por título (y a igual título, por slug). */
export function backlinksOf(data: GraphData, slug: string): GraphEntry[] {
  return Object.values(data)
    .filter((e) => e.slug !== slug && e.links.includes(slug))
    .sort(
      (a, b) =>
        a.title.localeCompare(b.title, "en") || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0),
    );
}

/** Cuántos retroenlaces se ven de entrada; con más, «Show all (N)». */
export const BACKLINKS_SHOWN = 20;

/** Los que se ven: todos, o los `cap` primeros si hay más y no se pidió verlos todos. */
export function shownBacklinks<T>(
  items: readonly T[],
  all: boolean,
  cap: number = BACKLINKS_SHOWN,
): { shown: readonly T[]; capped: boolean } {
  if (items.length <= cap) return { shown: items, capped: false };
  return { shown: all ? items : items.slice(0, cap), capped: true };
}

/** El idioma que se le da al paquete (sus textos y su orden). */
export function graphLocale(lang: Language): string {
  return lang === "es" ? "es-ES" : "en-US";
}

const idsOf = (index: readonly NodoDelIndice[]): Set<string> => new Set(index.map((n) => n.id));

/** Si el índice tiene exactamente las páginas de `ids` (los títulos aparte). */
export function sameIds(ids: ReadonlySet<string>, index: readonly NodoDelIndice[]): boolean {
  const now = idsOf(index);
  if (now.size !== ids.size) return false;
  for (const id of now) if (!ids.has(id)) return false;
  return true;
}

export type GraphState =
  { kind: "reading" } | { kind: "failed"; error: unknown } | { kind: "ready"; build: GraphBuild };

export interface GraphSourceDeps {
  /** Lee kb/query.graph (por la sesión del SharedWorker). */
  read(): Promise<unknown>;
  /** Se suscribe al índice de la KB (lo llama ya con el último, si lo hay); devuelve cómo dejarlo. */
  onIndex(f: (nodes: readonly NodoDelIndice[]) => void): () => void;
  /** Corre lo que lee una sola vez, cuando hay sesión con MAE (SessionGate.once). */
  whenSession(read: () => void): () => void;
  onChange(s: GraphState): void;
  /** Cada respuesta que llega, tal cual (el explorador saca de ella las carpetas de :PART_OF:). */
  onAnswer?(answer: unknown): void;
  /** Cómo agrupa el explorador: el grafo, igual (sin él, solo por los prefijos de los ids). */
  grouping?: Grouping;
}

/**
 * Los datos del grafo mientras se está en las páginas: kb/query.graph una vez, cuando hay sesión; con
 * cada índice nuevo, los datos otra vez (los títulos), sin volver a leer, salvo que hayan cambiado las
 * páginas (una creada o borrada): entonces otra lectura, una a la vez. Una lectura de después que
 * falla deja los datos de antes.
 */
export class GraphSource {
  private index: readonly NodoDelIndice[] | undefined;
  private answer: unknown;
  private hasAnswer = false;
  /** Las páginas del índice cuando se pidió la lectura de la respuesta que se tiene. */
  private readIds: Set<string> | undefined;
  private inFlight = false;
  private alive = true;
  private readonly unsubscribe: () => void;
  private readonly cancelSession: () => void;

  private readonly d: GraphSourceDeps;

  constructor(d: GraphSourceDeps) {
    this.d = d;
    d.onChange({ kind: "reading" });
    this.unsubscribe = d.onIndex((nodes) => {
      this.onIndex(nodes);
    });
    this.cancelSession = d.whenSession(() => {
      this.request();
    });
  }

  /** La última respuesta, con el índice de ahora (o undefined, si falta una de las dos). */
  current(): GraphBuild | undefined {
    return this.hasAnswer && this.index
      ? graphData(this.index, this.answer, this.d.grouping)
      : undefined;
  }

  destroy(): void {
    this.alive = false;
    this.cancelSession();
    this.unsubscribe();
  }

  private onIndex(nodes: readonly NodoDelIndice[]): void {
    this.index = nodes;
    if (!this.hasAnswer) return;
    // La respuesta llegó antes que el índice: es la de estas páginas.
    this.readIds ??= idsOf(nodes);
    this.emit();
    if (!sameIds(this.readIds, nodes)) this.request();
  }

  private request(): void {
    if (!this.alive || this.inFlight) return;
    this.inFlight = true;
    const ids = this.index ? idsOf(this.index) : undefined;
    this.d.read().then(
      (answer) => {
        this.inFlight = false;
        if (!this.alive) return;
        this.answer = answer;
        this.hasAnswer = true;
        this.readIds = ids ?? (this.index ? idsOf(this.index) : undefined);
        this.d.onAnswer?.(answer);
        this.emit();
        // Las páginas cambiaron mientras se leía: otra vez.
        if (this.index && this.readIds && !sameIds(this.readIds, this.index)) this.request();
      },
      (error: unknown) => {
        this.inFlight = false;
        if (!this.alive || this.hasAnswer) return;
        this.d.onChange({ kind: "failed", error });
      },
    );
  }

  private emit(): void {
    const build = this.current();
    if (build) this.d.onChange({ kind: "ready", build });
  }
}
