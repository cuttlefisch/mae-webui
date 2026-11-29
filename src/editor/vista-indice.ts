// SPDX-License-Identifier: GPL-3.0-or-later
// La vista del índice (app.html, t-indice): las páginas de la KB como una página de listado del sitio
// de Quartz: el título, la línea de la cuenta y las páginas agrupadas como en el explorador (las
// carpetas por su prefijo, y las sueltas). Sin filtro propio: el de la columna izquierda es el único y
// también filtra esta lista (en el teléfono, la columna es un cajón: aquí se ve lo filtrado).
import { folderOf, groupPages, type Grouped, type KindLabels, type PageRef } from "./explorador.ts";
import type { SharedFilter } from "./columna-izquierda.ts";
import type { LeftText } from "./textos-izquierda.ts";

/**
 * Las páginas con la etiqueta `tag` (la página de una etiqueta, como las del sitio): sin distinguir
 * mayúsculas, tal como se escribe en el fichero.
 */
export function pagesWithTag(nodes: readonly PageRef[], tag: string): PageRef[] {
  const t = tag.trim().toLowerCase();
  if (t === "") return [];
  return nodes.filter((n) => (n.etiquetas ?? []).some((e) => e.toLowerCase() === t));
}

/** Cuántas carpetas tiene la KB entera (para la línea de la cuenta). */
export function countFolders(nodes: readonly PageRef[], kinds: KindLabels = {}): number {
  const names = new Set<string>();
  for (const n of nodes) {
    const f = folderOf(n, kinds);
    if (f !== undefined) names.add(f);
  }
  return names.size;
}

function list(pages: readonly PageRef[], hrefOf: (id: string) => string): HTMLUListElement {
  const ul = document.createElement("ul");
  ul.className = "indice-lista";
  for (const p of pages) {
    const li = document.createElement("li");
    li.dataset["nodo"] = p.id;
    const a = document.createElement("a");
    a.href = hrefOf(p.id);
    a.title = p.id;
    const t = document.createElement("bdi");
    t.textContent = p.titulo;
    a.append(t);
    li.append(a);
    ul.append(li);
  }
  return ul;
}

/** Los grupos de `g`, cada uno su sección (encabezado, cuenta y lista). */
export function renderGroups(
  g: Grouped,
  hrefOf: (id: string) => string,
  text: LeftText,
): HTMLElement[] {
  const section = (title: string | undefined, pages: readonly PageRef[], n: number) => {
    const s = document.createElement("section");
    s.className = "indice-grupo";
    if (title !== undefined) {
      const h = document.createElement("h2");
      h.id = `indice-grupo-${String(n)}`;
      h.textContent = title;
      s.setAttribute("aria-labelledby", h.id);
      const c = document.createElement("p");
      c.className = "indice-cuenta";
      c.textContent = text.pageCount(pages.length);
      s.append(h, c);
    }
    s.append(list(pages, hrefOf));
    return s;
  };
  const out = g.folders.map((f, i) => section(f.name, f.pages, i));
  // Las sueltas, con su encabezado solo si hay carpetas delante.
  if (g.loose.length > 0)
    out.push(
      section(g.folders.length > 0 ? text.otherPages : undefined, g.loose, g.folders.length),
    );
  return out;
}

/**
 * Monta el índice en `root` (el contenido de t-indice): se pinta con cada índice y con cada texto del
 * filtro. Devuelve cómo desmontarlo.
 */
export function mountIndexView(
  root: ParentNode,
  deps: {
    onIndex: (f: (nodes: readonly PageRef[]) => void) => () => void;
    filter: SharedFilter;
    hrefOf: (id: string) => string;
    text: LeftText;
    ready: () => void;
    /** La etiqueta de la dirección (?etiqueta=…): solo sus páginas, como en la página de una etiqueta del sitio. */
    tag?: string;
    /** El índice entero (sin la etiqueta). */
    allHref?: string;
  },
): () => void {
  const { text } = deps;
  const tag = deps.tag?.trim() === "" ? undefined : deps.tag;
  const title = root.querySelector<HTMLElement>("#titulo-vista");
  const summary = root.querySelector<HTMLElement>("#indice-resumen");
  const pages = root.querySelector<HTMLElement>("#indice-paginas");
  const notice = root.querySelector<HTMLElement>("#indice-aviso");
  if (!title || !summary || !pages || !notice) return () => undefined;
  title.textContent = tag === undefined ? text.indexTitle : text.tagTitle(tag);
  pages.setAttribute("aria-label", tag === undefined ? text.indexListLabel : text.tagTitle(tag));
  // En la de una etiqueta, el camino de vuelta al índice entero.
  let back: HTMLAnchorElement | undefined;
  if (tag !== undefined && deps.allHref !== undefined) {
    back = document.createElement("a");
    back.className = "indice-todas";
    back.href = deps.allHref;
    back.textContent = text.allPages;
    summary.after(back);
  }
  let nodes: readonly PageRef[] | undefined;
  const paint = () => {
    if (nodes === undefined) return;
    const these = tag === undefined ? nodes : pagesWithTag(nodes, tag);
    const g = groupPages(these, deps.filter.text(), deps.text.kinds, deps.text.otherPages);
    pages.replaceChildren(...renderGroups(g, deps.hrefOf, text));
    notice.textContent =
      g.total === 0
        ? tag === undefined
          ? text.noPages
          : text.noTagged
        : g.shown === 0
          ? text.noMatch
          : "";
  };
  const offFilter = deps.filter.subscribe(paint);
  const offIndex = deps.onIndex((n) => {
    nodes = n;
    // Sin páginas, lo dice el aviso (una vez).
    const these = tag === undefined ? n : pagesWithTag(n, tag);
    summary.textContent =
      these.length === 0
        ? ""
        : tag === undefined
          ? text.indexSummary(n.length, countFolders(n, text.kinds))
          : text.tagSummary(these.length);
    paint();
    deps.ready();
  });
  return () => {
    back?.remove();
    offFilter();
    offIndex();
  };
}
