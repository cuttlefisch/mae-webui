// SPDX-License-Identifier: GPL-3.0-or-later
// El explorador de la columna izquierda: las páginas de la KB en un árbol de carpetas (wa-tree), como
// el del sitio de Quartz. Si las páginas dicen dónde están (:PART_OF:, ADR-0008; carpetas.ts), las
// carpetas son sus páginas índice, anidadas. Si no, como antes: el prefijo del id antes de «:» (hub:,
// atom:, source:…, la convención de las notas moleculares) o su tipo. Las páginas, por título.
//
// Escala (una KB puede tener ~1.600 páginas): una carpeta cerrada no tiene hijos en el DOM (lazy de
// wa-tree-item); sus páginas se crean al abrirla. El filtro agrupa de nuevo (puro, abajo) y repinta
// solo lo que se ve; quien lo llama le pasa el texto ya calmado (columna-izquierda.ts).
//
// Todo con createElement y textContent (Trusted Types): un título nunca se lee como marcado.
import type WaTreeItem from "@awesome.me/webawesome/dist/components/tree-item/tree-item.js";
import { crearIcono } from "../componentes/iconos.ts";
import type { LeftText } from "./textos-izquierda.ts";
import {
  breadcrumbsOf,
  projectFolders,
  shownTree,
  type FolderTree,
  type GraphEdge,
  type ShownNode,
} from "./carpetas.ts";

/** Lo que el explorador necesita de un nodo del índice (NodoDelIndice lo cumple). */
export interface PageRef {
  readonly id: string;
  readonly titulo: string;
  /** Su tipo (:KIND:), si el índice lo trae: sin prefijo en el id, la carpeta sale de él. */
  readonly tipo?: string;
  /** Sus etiquetas (las páginas de una etiqueta: vista-indice.ts). */
  readonly etiquetas?: readonly string[];
  /** El orden de sus páginas, si es una carpeta (:CHILD_ORDER:; carpetas.ts, FolderPage). */
  readonly ordenHijas?: string;
}

/** El nombre de la carpeta de cada tipo (del catálogo: «Procedures», «Glossary»…), por su `kind`. */
export type KindLabels = Readonly<Record<string, string>>;

/** Los tipos que no hacen carpeta: el de omisión de MAE («note»), que tienen casi todas. */
const NO_FOLDER_KINDS = new Set(["note"]);

export interface Folder {
  /** Lo que la distingue: su nombre, o el id de su página índice (con :PART_OF:, carpetas.ts). */
  readonly key: string;
  readonly name: string;
  readonly pages: readonly PageRef[];
}

/** Las páginas que pasan el filtro, por carpetas (por nombre) y las sueltas, cada grupo por título. */
export interface Grouped {
  readonly folders: readonly Folder[];
  readonly loose: readonly PageRef[];
  /** Las páginas del índice, y las que pasan el filtro. */
  readonly total: number;
  readonly shown: number;
  readonly filtering: boolean;
}

/**
 * La carpeta de una página: lo de antes del primer «:» del id, si hay algo a los dos lados (hub:,
 * atom:…); si no, su tipo (:KIND:) con el nombre del catálogo, o, para uno que el catálogo no tiene, el
 * tipo tal cual con mayúscula; «note» (el de omisión) no hace carpeta. Mientras MAE no dé la ruta del
 * fichero de cada página (source_path, después de la demo), es lo que hay para agruparlas.
 */
export function folderOf(page: PageRef, kinds: KindLabels = {}): string | undefined {
  const id = page.id;
  const i = id.indexOf(":");
  if (i > 0 && i < id.length - 1) return id.slice(0, i);
  const k = page.tipo?.trim().toLowerCase();
  if (k === undefined || k === "" || NO_FOLDER_KINDS.has(k)) return undefined;
  return kinds[k] ?? k.charAt(0).toUpperCase() + k.slice(1);
}

/** Para el filtro: sin mayúsculas ni acentos. */
export const plain = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

// El orden de las personas: «ADR 2» antes que «ADR 10», sin distinguir mayúsculas ni acentos; a igual
// título, por id (siempre el mismo orden).
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const byName = (a: string, b: string): number =>
  collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
const byTitle = (a: PageRef, b: PageRef): number =>
  byName(a.titulo, b.titulo) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// Lo que se compara de cada página, una vez por índice (no en cada tecla).
const searchable = new WeakMap<PageRef, string>();
const searchTextOf = (p: PageRef): string => {
  let s = searchable.get(p);
  if (s === undefined) {
    s = `${plain(p.titulo)}\n${plain(p.id)}`;
    searchable.set(p, s);
  }
  return s;
};

/** La carpeta de una página (su clave y su nombre), o ninguna. */
export type PlaceOf = (page: PageRef) => { key: string; name: string } | undefined;

/** Agrupa `nodes` por carpeta, con las que tienen `filter` en el título o en el id. */
export function groupPages(
  nodes: readonly PageRef[],
  filter: string,
  kinds: KindLabels = {},
  /**
   * La carpeta de las páginas sin carpeta (sin prefijo ni tipo) cuando la KB tiene otras: en una KB
   * grande, cientos de páginas sin :KIND: sueltas llenaban el explorador. Sin otras
   * carpetas, sueltas, como en el sitio.
   */
  otherFolder?: string,
  /** La carpeta de cada página, si no es la de folderOf (la de su padre, con :PART_OF:). */
  placeOf?: PlaceOf,
): Grouped {
  const f = plain(filter.trim());
  const place: PlaceOf =
    placeOf ??
    ((p) => {
      const name = folderOf(p, kinds);
      return name === undefined ? undefined : { key: name, name };
    });
  const folders = new Map<string, { name: string; pages: PageRef[] }>();
  const loose: PageRef[] = [];
  let shown = 0;
  for (const n of nodes) {
    // El salto de línea separa título e id: un filtro no casa con el final de uno y el principio del otro.
    if (f !== "" && (f.includes("\n") || !searchTextOf(n).includes(f))) continue;
    shown++;
    const at = place(n);
    if (at === undefined) {
      loose.push(n);
      continue;
    }
    let folder = folders.get(at.key);
    if (folder === undefined) folders.set(at.key, (folder = { name: at.name, pages: [] }));
    folder.pages.push(n);
  }
  if (
    otherFolder !== undefined &&
    folders.size > 0 &&
    loose.length > 0 &&
    !folders.has(otherFolder)
  ) {
    folders.set(otherFolder, { name: otherFolder, pages: loose.splice(0) });
  }
  return {
    folders: [...folders]
      // «Otras páginas», la última (como lo suelto en el sitio, tras las carpetas).
      .sort(([a, fa], [b, fb]) =>
        a === otherFolder ? 1 : b === otherFolder ? -1 : byName(fa.name, fb.name) || byName(a, b),
      )
      .map(([key, { name, pages }]) => ({ key, name, pages: pages.sort(byTitle) })),
    loose: loose.sort(byTitle),
    total: nodes.length,
    shown,
    filtering: f !== "",
  };
}

/** La primera página en el orden del explorador (las carpetas primero, como en Quartz). */
export function firstShown(g: Grouped): PageRef | undefined {
  return g.folders[0]?.pages[0] ?? g.loose[0];
}

/**
 * Con el filtro puesto, las carpetas se abren solas si lo que queda se puede leer de un vistazo: hasta
 * este número de páginas. Más, y cada pausa al escribir crearía cientos de elementos (800 de golpe, unos
 * 0,2 s medidos en Chromium sin interfaz, con Lit en desarrollo); quedan cerradas, con su cuenta, y se
 * abre la que se quiera.
 */
export const AUTO_OPEN_UP_TO = 150;

/** Las carpetas abiertas: las que abrió la persona y, filtrando con pocas páginas, todas. */
export function openFolders(g: Grouped, chosen: ReadonlySet<string>): Set<string> {
  const open = new Set(chosen);
  if (g.filtering && g.shown <= AUTO_OPEN_UP_TO) for (const f of g.folders) open.add(f.key);
  return open;
}

export interface Explorer {
  /** Las páginas del índice (cada vez que cambia). */
  show(nodes: readonly PageRef[]): void;
  /**
   * Lo que contestó kb/query.graph (con "reading": "all"): con aristas part_of, las carpetas son las
   * del árbol de :PART_OF: (carpetas.ts); sin ninguna, se agrupa como antes.
   */
  links(answer: unknown): void;
  /** El texto del filtro (ya calmado). */
  filter(text: string): void;
  /** La página que se ve (o ninguna): resaltada, y su carpeta abierta. */
  current(id: string | undefined): void;
  /** La lista ya no vale (la sesión terminó): fuera, con el porqué. */
  stale(message: string): void;
  /** Lo que se ve ahora (para Intro en el filtro). */
  grouped(): Grouped | undefined;
  /** Las carpetas de `id`, de arriba abajo (las migas), con el árbol de :PART_OF:; si no, ninguna. */
  trail(id: string): PageRef[];
  /** La portada de la KB (home_node; sin él, HOME_ID): la raíz de las carpetas. */
  home(id: string): void;
}

type Item = HTMLElement & Pick<WaTreeItem, "expanded" | "lazy" | "selected">;

/**
 * La portada de la KB si el demonio no dice otra: la página «index», como en el sitio (vista-derecha.ts).
 * La que declara el operador (MAE ADR-119, enmienda 2: [oauth.site_home]) llega en
 * kb/query.capabilities como home_node (solo-lectura.ts, leerCapacidades), y entonces es esa.
 */
export const HOME_ID = "index";

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Las aristas de una respuesta de kb/query.graph con su relación ([src, dst, rel, origin]). */
export function relEdges(answer: unknown): { edges: GraphEdge[]; truncated: boolean } {
  if (!isRecord(answer) || !Array.isArray(answer["edges"])) return { edges: [], truncated: false };
  const edges: GraphEdge[] = [];
  for (const e of answer["edges"] as unknown[]) {
    if (!Array.isArray(e) || e.length < 3) continue;
    const [src, dst, rel, origin] = e as unknown[];
    if (typeof src !== "string" || typeof dst !== "string" || typeof rel !== "string") continue;
    edges.push([src, dst, rel, typeof origin === "string" ? origin : ""]);
  }
  return {
    edges,
    truncated: answer["edges_truncated"] === true || answer["nodes_truncated"] === true,
  };
}

/** Monta el explorador en `tree` (un wa-tree vacío); `notice`, donde dice que no hay páginas. */
export function mountExplorer(
  tree: HTMLElement,
  notice: HTMLElement,
  hrefOf: (id: string) => string,
  text: LeftText,
): Explorer {
  let nodes: readonly PageRef[] | undefined;
  let byId = new Map<string, PageRef>();
  let filterText = "";
  let currentId: string | undefined;
  let grouped: Grouped | undefined;
  /** Las aristas de la última respuesta del grafo, y si MAE las cortó. */
  let edges: readonly GraphEdge[] = [];
  let edgesCut = false;
  /** El árbol de :PART_OF: de estas páginas y aristas (undefined: sin estructura, se agrupa como antes). */
  let structure: FolderTree | undefined;
  /** La portada (home()). */
  let homeId = HOME_ID;
  /** Las carpetas que abrió la persona (en esta pestaña), por su clave. */
  const chosen = new Set<string>();
  /** Lo de dentro de cada carpeta pintada, para crearlo al abrirla. */
  const contentsOf = new Map<string, () => HTMLElement[]>();

  // «leaf»: una carpeta se abre y se cierra con un clic en su nombre; una página se elige.
  tree.setAttribute("selection", "leaf");
  tree.setAttribute("aria-label", text.treeLabel);

  const anchor = (p: PageRef): HTMLAnchorElement => {
    const a = document.createElement("a");
    a.href = hrefOf(p.id);
    // El árbol lleva el foco con las flechas (un solo Tab); Intro sigue el enlace (abajo).
    a.tabIndex = -1;
    // El id, para quien lo busque (el filtro también lo mira), sin ocupar la lista.
    a.title = p.id;
    // Aislado (bdi): un título con texto de derecha a izquierda no descoloca lo de al lado.
    const t = document.createElement("bdi");
    t.textContent = p.titulo;
    a.append(t);
    return a;
  };

  const leaf = (p: PageRef): HTMLElement => {
    const item = document.createElement("wa-tree-item");
    item.dataset["nodo"] = p.id;
    item.append(anchor(p));
    return item;
  };

  const chevron = (slot: string): SVGSVGElement => {
    const s = crearIcono("adelante");
    // Recortado a su trazo: a 12 px, del grueso del de Quartz.
    s.setAttribute("viewBox", "5 5 14 14");
    s.setAttribute("slot", slot);
    return s;
  };

  /** Una carpeta: su nombre (o el enlace a su página índice), y lo de dentro al abrirla. */
  const folderItem = (
    key: string,
    label: HTMLElement,
    count: number | undefined,
    contents: () => HTMLElement[],
  ): HTMLElement => {
    const item = document.createElement("wa-tree-item");
    item.dataset["carpeta"] = key;
    // El mismo chevrón abierto y cerrado: wa-tree-item lo gira al abrir.
    item.append(chevron("expand-icon"), chevron("collapse-icon"), label);
    if (count !== undefined) {
      const c = document.createElement("span");
      c.className = "carpeta-cuenta";
      c.textContent = text.pageCount(count);
      item.append(c);
    }
    contentsOf.set(key, contents);
    if (chosen.has(key) || autoOpen.has(key)) {
      item.setAttribute("expanded", "");
      item.append(...contents());
    } else item.setAttribute("lazy", "");
    return item;
  };

  /** Con el filtro puesto y pocas páginas: las carpetas que se abren solas. */
  let autoOpen = new Set<string>();

  const groupFolder = (f: Folder, filtering: boolean): HTMLElement => {
    const name = document.createElement("span");
    name.className = "carpeta-nombre";
    name.textContent = f.name;
    return folderItem(f.key, name, filtering ? f.pages.length : undefined, () => f.pages.map(leaf));
  };

  /** Una carpeta del árbol de :PART_OF:: su página índice es su nombre, y se puede abrir. */
  const treeNode = (n: ShownNode<PageRef>): HTMLElement => {
    if (n.children.length === 0) return leaf(n.page);
    const label = anchor(n.page);
    label.classList.add("carpeta-nombre");
    return folderItem(n.page.id, label, undefined, () => n.children.map(treeNode));
  };

  /** Dónde está cada página filtrando con el árbol: la carpeta de su padre. */
  const parentPlace: PlaceOf = (p) => {
    const parent = structure?.parentOf.get(p.id);
    const page = parent === undefined ? undefined : byId.get(parent);
    return page === undefined ? undefined : { key: page.id, name: page.titulo };
  };

  /** La actual, resaltada y con aria-current; ninguna otra (un clic con Ctrl no la cambia). */
  const mark = () => {
    for (const el of tree.querySelectorAll<Item>("wa-tree-item[selected]")) {
      if (el.dataset["nodo"] !== currentId) el.selected = false;
    }
    for (const a of tree.querySelectorAll("a[aria-current]")) a.removeAttribute("aria-current");
    if (currentId === undefined) return;
    const item = tree.querySelector<Item>(`wa-tree-item[data-nodo="${CSS.escape(currentId)}"]`);
    if (item) {
      item.selected = true;
      item.querySelector("a")?.setAttribute("aria-current", "page");
      return;
    }
    // Una carpeta del árbol: su enlace, el primero suyo (antes que los de sus páginas).
    tree
      .querySelector(`wa-tree-item[data-carpeta="${CSS.escape(currentId)}"] > a`)
      ?.setAttribute("aria-current", "page");
  };

  const restructure = () => {
    structure = undefined;
    if (nodes === undefined) return;
    const t = projectFolders(nodes, edges, byId.has(homeId) ? homeId : undefined);
    if (t.hasStructure) structure = t;
  };

  const render = () => {
    if (nodes === undefined) return;
    const filtering = filterText.trim() !== "";
    grouped = structure
      ? groupPages(nodes, filterText, text.kinds, undefined, parentPlace)
      : groupPages(nodes, filterText, text.kinds, text.otherPages);
    const g = grouped;
    autoOpen = openFolders(g, new Set());
    contentsOf.clear();
    if (structure && !filtering) {
      const home = byId.has(homeId) ? homeId : undefined;
      tree.replaceChildren(...shownTree(nodes, structure, byTitle, home).map(treeNode));
    } else {
      tree.replaceChildren(
        ...g.folders.map((f) => groupFolder(f, g.filtering)),
        ...g.loose.map(leaf),
      );
    }
    notice.textContent =
      g.total === 0
        ? text.noPages
        : g.shown === 0
          ? text.noMatch
          : structure && edgesCut
            ? text.treeCut
            : "";
    mark();
  };

  /** Lo de dentro de una carpeta cerrada, ya (una vez): sus hijas van detrás de su nombre. */
  const fill = (item: Item): void => {
    const key = item.dataset["carpeta"];
    if (key === undefined || !item.hasAttribute("lazy")) return;
    item.append(...(contentsOf.get(key)?.() ?? []));
    item.lazy = false;
    item.removeAttribute("lazy");
  };
  // Una carpeta cerrada que abre la persona: lo de dentro, ahora.
  tree.addEventListener("wa-lazy-load", (e) => {
    fill(e.target as Item);
    mark();
  });
  tree.addEventListener("wa-expand", (e) => {
    const key = (e.target as HTMLElement).dataset["carpeta"];
    if (key !== undefined) chosen.add(key);
  });
  tree.addEventListener("wa-collapse", (e) => {
    const key = (e.target as HTMLElement).dataset["carpeta"];
    if (key !== undefined) chosen.delete(key);
  });
  // wa-tree elige lo que se pulsa; elegida queda solo la página que se ve.
  tree.addEventListener("wa-selection-change", mark);
  // Intro en una página: su enlace (wa-tree solo la elegiría).
  tree.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const item = e.target instanceof Element ? e.target.closest("wa-tree-item[data-nodo]") : null;
    item?.querySelector("a")?.click();
  });

  /** Las carpetas en las que está `id`, de arriba abajo (claves). */
  const foldersOf = (id: string): string[] => {
    if (structure) return breadcrumbsOf(structure, id).filter((k) => k !== homeId);
    const page = byId.get(id);
    const name = page === undefined ? undefined : folderOf(page, text.kinds);
    return name === undefined ? [] : [name];
  };

  return {
    show(n) {
      nodes = n;
      byId = new Map(n.map((p) => [p.id, p]));
      restructure();
      render();
    },
    links(answer) {
      const r = relEdges(answer);
      edges = r.edges;
      edgesCut = r.truncated;
      const had = structure !== undefined;
      restructure();
      if (had || structure !== undefined) render();
    },
    home(id) {
      if (id === homeId) return;
      homeId = id;
      restructure();
      render();
    },
    filter(t) {
      if (t === filterText) return;
      filterText = t;
      render();
    },
    current(id) {
      currentId = id;
      if (id !== undefined) {
        const path = foldersOf(id);
        for (const k of path) chosen.add(k);
        // La de más arriba que esté cerrada se abre; las de dentro se crean ya abiertas (chosen).
        for (const k of path) {
          const f = tree.querySelector<Item>(`wa-tree-item[data-carpeta="${CSS.escape(k)}"]`);
          if (f && !f.expanded) {
            // Lo de dentro, aquí: wa-tree-item no avisa (wa-lazy-load) si se abre antes de pintarse
            // por primera vez (su watch de «expanded» espera a eso), y el árbol se acaba de rehacer.
            fill(f);
            f.expanded = true;
            break;
          }
        }
      }
      mark();
    },
    stale(message) {
      nodes = undefined;
      byId = new Map();
      structure = undefined;
      grouped = undefined;
      contentsOf.clear();
      tree.replaceChildren();
      notice.textContent = message;
    },
    grouped: () => grouped,
    trail(id) {
      if (!structure) return [];
      return breadcrumbsOf(structure, id)
        .map((k) => byId.get(k))
        .filter((p): p is PageRef => p !== undefined);
    },
  };
}
