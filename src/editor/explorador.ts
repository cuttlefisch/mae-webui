// SPDX-License-Identifier: GPL-3.0-or-later
// El explorador de la columna izquierda: las páginas de la KB en un árbol de carpetas (wa-tree), como
// el del sitio de Quartz. Las carpetas salen del prefijo del id antes de «:» (hub:, atom:, source:…,
// la convención de las notas moleculares); un id sin prefijo va en la raíz. Las páginas, por título.
//
// Escala (una KB puede tener ~1.600 páginas): una carpeta cerrada no tiene hijos en el DOM (lazy de
// wa-tree-item); sus páginas se crean al abrirla. El filtro agrupa de nuevo (puro, abajo) y repinta
// solo lo que se ve; quien lo llama le pasa el texto ya calmado (columna-izquierda.ts).
//
// Todo con createElement y textContent (Trusted Types): un título nunca se lee como marcado.
import type WaTreeItem from "@awesome.me/webawesome/dist/components/tree-item/tree-item.js";
import { crearIcono } from "../componentes/iconos.ts";
import type { LeftText } from "./textos-izquierda.ts";

/** Lo que el explorador necesita de un nodo del índice (NodoDelIndice lo cumple). */
export interface PageRef {
  readonly id: string;
  readonly titulo: string;
  /** Su tipo (:KIND:), si el índice lo trae: sin prefijo en el id, la carpeta sale de él. */
  readonly tipo?: string;
  /** Sus etiquetas (las páginas de una etiqueta: vista-indice.ts). */
  readonly etiquetas?: readonly string[];
}

/** El nombre de la carpeta de cada tipo (del catálogo: «Procedures», «Glossary»…), por su `kind`. */
export type KindLabels = Readonly<Record<string, string>>;

/** Los tipos que no hacen carpeta: el de omisión de MAE («note»), que tienen casi todas. */
const NO_FOLDER_KINDS = new Set(["note"]);

export interface Folder {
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
): Grouped {
  const f = plain(filter.trim());
  const folders = new Map<string, PageRef[]>();
  const loose: PageRef[] = [];
  let shown = 0;
  for (const n of nodes) {
    // El salto de línea separa título e id: un filtro no casa con el final de uno y el principio del otro.
    if (f !== "" && (f.includes("\n") || !searchTextOf(n).includes(f))) continue;
    shown++;
    const name = folderOf(n, kinds);
    if (name === undefined) {
      loose.push(n);
      continue;
    }
    let pages = folders.get(name);
    if (pages === undefined) folders.set(name, (pages = []));
    pages.push(n);
  }
  if (
    otherFolder !== undefined &&
    folders.size > 0 &&
    loose.length > 0 &&
    !folders.has(otherFolder)
  ) {
    folders.set(otherFolder, loose.splice(0));
  }
  return {
    folders: [...folders]
      // «Otras páginas», la última (como lo suelto en el sitio, tras las carpetas).
      .sort(([a], [b]) => (a === otherFolder ? 1 : b === otherFolder ? -1 : byName(a, b)))
      .map(([name, pages]) => ({ name, pages: pages.sort(byTitle) })),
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
  if (g.filtering && g.shown <= AUTO_OPEN_UP_TO) for (const f of g.folders) open.add(f.name);
  return open;
}

export interface Explorer {
  /** Las páginas del índice (cada vez que cambia). */
  show(nodes: readonly PageRef[]): void;
  /** El texto del filtro (ya calmado). */
  filter(text: string): void;
  /** La página que se ve (o ninguna): resaltada, y su carpeta abierta. */
  current(id: string | undefined): void;
  /** La lista ya no vale (la sesión terminó): fuera, con el porqué. */
  stale(message: string): void;
  /** Lo que se ve ahora (para Intro en el filtro). */
  grouped(): Grouped | undefined;
}

type Item = HTMLElement & Pick<WaTreeItem, "expanded" | "lazy" | "selected">;

/** Monta el explorador en `tree` (un wa-tree vacío); `notice`, donde dice que no hay páginas. */
export function mountExplorer(
  tree: HTMLElement,
  notice: HTMLElement,
  hrefOf: (id: string) => string,
  text: LeftText,
): Explorer {
  let nodes: readonly PageRef[] | undefined;
  let filterText = "";
  let currentId: string | undefined;
  let grouped: Grouped | undefined;
  /** Las carpetas que abrió la persona (en esta pestaña). */
  const chosen = new Set<string>();
  /** Las páginas de cada carpeta pintada, para crearlas al abrirla. */
  const pagesOf = new Map<string, readonly PageRef[]>();

  // «leaf»: una carpeta se abre y se cierra con un clic en su nombre; una página se elige.
  tree.setAttribute("selection", "leaf");
  tree.setAttribute("aria-label", text.treeLabel);

  const leaf = (p: PageRef): HTMLElement => {
    const item = document.createElement("wa-tree-item");
    item.dataset["nodo"] = p.id;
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
    item.append(a);
    return item;
  };

  const chevron = (slot: string): SVGSVGElement => {
    const s = crearIcono("adelante");
    // Recortado a su trazo: a 12 px, del grueso del de Quartz.
    s.setAttribute("viewBox", "5 5 14 14");
    s.setAttribute("slot", slot);
    return s;
  };

  const folder = (f: Folder, open: boolean, filtering: boolean): HTMLElement => {
    const item = document.createElement("wa-tree-item");
    item.dataset["carpeta"] = f.name;
    // El mismo chevrón abierto y cerrado: wa-tree-item lo gira al abrir.
    item.append(chevron("expand-icon"), chevron("collapse-icon"));
    const name = document.createElement("span");
    name.className = "carpeta-nombre";
    name.textContent = f.name;
    item.append(name);
    if (filtering) {
      const count = document.createElement("span");
      count.className = "carpeta-cuenta";
      count.textContent = text.pageCount(f.pages.length);
      item.append(count);
    }
    pagesOf.set(f.name, f.pages);
    if (open) {
      item.setAttribute("expanded", "");
      item.append(...f.pages.map(leaf));
    } else item.setAttribute("lazy", "");
    return item;
  };

  /** La actual, resaltada y con aria-current; ninguna otra (un clic con Ctrl no la cambia). */
  const mark = () => {
    for (const el of tree.querySelectorAll<Item>("wa-tree-item[selected]")) {
      if (el.dataset["nodo"] !== currentId) el.selected = false;
    }
    for (const a of tree.querySelectorAll("a[aria-current]")) a.removeAttribute("aria-current");
    if (currentId === undefined) return;
    const item = tree.querySelector<Item>(`wa-tree-item[data-nodo="${CSS.escape(currentId)}"]`);
    if (!item) return;
    item.selected = true;
    item.querySelector("a")?.setAttribute("aria-current", "page");
  };

  const render = () => {
    if (nodes === undefined) return;
    grouped = groupPages(nodes, filterText, text.kinds, text.otherPages);
    const open = openFolders(grouped, chosen);
    pagesOf.clear();
    const g = grouped;
    tree.replaceChildren(
      ...g.folders.map((f) => folder(f, open.has(f.name), g.filtering)),
      ...g.loose.map(leaf),
    );
    notice.textContent = g.total === 0 ? text.noPages : g.shown === 0 ? text.noMatch : "";
    mark();
  };

  // Una carpeta cerrada se abre: sus páginas, ahora.
  tree.addEventListener("wa-lazy-load", (e) => {
    const item = e.target as Item;
    const name = item.dataset["carpeta"];
    if (name === undefined) return;
    item.append(...(pagesOf.get(name) ?? []).map(leaf));
    item.lazy = false;
    mark();
  });
  tree.addEventListener("wa-expand", (e) => {
    const name = (e.target as HTMLElement).dataset["carpeta"];
    if (name !== undefined) chosen.add(name);
  });
  tree.addEventListener("wa-collapse", (e) => {
    const name = (e.target as HTMLElement).dataset["carpeta"];
    if (name !== undefined) chosen.delete(name);
  });
  // wa-tree elige lo que se pulsa; elegida queda solo la página que se ve.
  tree.addEventListener("wa-selection-change", mark);
  // Intro en una página: su enlace (wa-tree solo la elegiría).
  tree.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const item = e.target instanceof Element ? e.target.closest("wa-tree-item[data-nodo]") : null;
    item?.querySelector("a")?.click();
  });

  return {
    show(n) {
      nodes = n;
      render();
    },
    filter(t) {
      if (t === filterText) return;
      filterText = t;
      render();
    },
    current(id) {
      currentId = id;
      const page = id === undefined ? undefined : nodes?.find((n) => n.id === id);
      const name = page === undefined ? undefined : folderOf(page, text.kinds);
      if (name !== undefined) {
        chosen.add(name);
        const f = tree.querySelector<Item>(`wa-tree-item[data-carpeta="${CSS.escape(name)}"]`);
        // Cerrada: se abre, y mark() la marca al llegar sus páginas.
        if (f && !f.expanded) f.expanded = true;
      }
      mark();
    },
    stale(message) {
      nodes = undefined;
      grouped = undefined;
      pagesOf.clear();
      tree.replaceChildren();
      notice.textContent = message;
    },
    grouped: () => grouped,
  };
}
