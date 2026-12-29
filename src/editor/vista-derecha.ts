// SPDX-License-Identifier: GPL-3.0-or-later
// La columna derecha de una página (la plantilla t-nodo-der), en lo que es suyo: los títulos (del
// catálogo, textos-derecha.ts), el grafo de la KB (el paquete quartz-chord-graph: Chords, Rings y
// Bubbles, como en el sitio), los retroenlaces de la página, el título de su índice («Contenido», a
// la vista) y el grupo plegado de sus campos. Lo de los campos (las fichas, las propiedades, el
// historial…) y el índice lo montan sus módulos, desde vista-nodo.ts, por sus ids.
//
// Mientras se va de una página a otra, el grafo es el mismo (RightColumn vive lo que viven las vistas
// de las páginas, app.ts): se le cambia la página actual, sin volver a leer ni a montar. Todo con
// createElement y textContent (Trusted Types: confianza.ts).
import {
  mount,
  type GraphHandle,
  type MountOptions,
} from "../../vendor/quartz-chord-graph/mount.js";
import { crearIcono } from "../componentes/iconos.ts";
import {
  backlinksOf,
  graphLocale,
  GraphSource,
  shownBacklinks,
  type GraphBuild,
  type GraphState,
  type Grouping,
} from "./grafo.ts";
import { uiLanguage, type Language } from "./idioma.ts";
import { readStorage, storageOrNone, writeStorage } from "./almacen-navegador.ts";
import type { NodoDelIndice } from "./mensajes.ts";
import { ErrorDeLectura, type ClientePestana } from "./pestana.ts";
import { RIGHT_TEXT, type RightText } from "./textos-derecha.ts";
import { META_TEXT } from "./textos-meta.ts";
import { withLinks } from "./enlaces-cuerpo.ts";

/** Where this browser remembers whether the page's properties group is open (a convenience). */
export const PROPERTIES_OPEN_KEY = "mae-web-propiedades-pagina";

export interface RightColumnDeps {
  /**
   * La sesión del SharedWorker, o (quien lee por HTTP, columna-lector.ts) el grafo ya leído: ese no
   * se completa con los cuerpos (enlaces-cuerpo.ts).
   */
  client: Pick<ClientePestana, "leer"> | { readGraph(): Promise<unknown> };
  /** Se suscribe al índice de la KB (lo llama ya con el último, si lo hay); devuelve cómo dejarlo. */
  onIndex(f: (nodes: readonly NodoDelIndice[]) => void): () => void;
  /** Corre lo que lee una sola vez, cuando hay sesión con MAE (SessionGate.once). */
  whenSession(read: () => void): () => void;
  /** La dirección de una página en el editor. */
  nodeHref(id: string): string;
  /** Va a una dirección propia por el enrutador de la carcasa (sin recargar). */
  go(href: string): void;
  mountGraph?: (el: HTMLElement, o: MountOptions) => GraphHandle;
  language?: Language;
  /** Cómo agrupa el explorador: las carpetas del grafo (Rings, Bubbles) son las mismas. */
  grouping?: Grouping;
  /** Cada respuesta de kb/query.graph (el explorador saca de ella las carpetas de :PART_OF:). */
  onGraphAnswer?(answer: unknown): void;
}

/** What is said when the graph can't be read: MAE's kind, or its message, short. */
export function graphReadFailure(e: unknown, t: RightText): string {
  const said =
    e instanceof ErrorDeLectura && e.kind !== undefined
      ? e.kind
      : e instanceof Error
        ? e.message
        : String(e);
  return t.readFailed(said.replace(/\s+/g, " ").trim().slice(0, 160));
}

/** The notice under the graph for a build: encrypted, no links, part of them, or nothing. */
export function graphNotice(b: GraphBuild, t: RightText): string {
  if (b.invalid) return t.readFailed("kb/query.graph");
  if (b.encrypted) return t.encrypted;
  if (b.noLinks) return t.noLinks;
  return b.truncated ? t.truncated : "";
}

const storage = (): Pick<Storage, "getItem" | "setItem"> | undefined =>
  storageOrNone(() => localStorage);

/** Lo de la columna de la página que se ve ahora (la plantilla de esa página). */
interface Shown {
  /** La página que se ve; sin ella, el índice: el grafo entero, sin «aquí» ni retroenlaces. */
  nodeId: string | undefined;
  graphSlot: HTMLElement;
  graphNotice: HTMLElement;
  /** Los retroenlaces de la página; el índice no los tiene. */
  backlinks: Backlinks | undefined;
}

interface Backlinks {
  list: HTMLElement;
  listNotice: HTMLElement;
  toggle: HTMLButtonElement;
  all: boolean;
}

/**
 * La página actual del índice: la del id «index» si la KB la tiene (la portada, como en el sitio de
 * Quartz, donde el índice es esa página); si no, ninguna, y el grafo entero con todos sus enlaces (el
 * paquete solo marca «aquí» y deja solo los enlaces de la actual cuando está entre sus páginas).
 */
export const INDEX_CURRENT = "index";

/** El slug de la página actual del grafo: el de la página, o en el índice (sin página) INDEX_CURRENT. */
export function graphCurrent(nodeId: string | undefined, b: Pick<GraphBuild, "slugOf">): string {
  return nodeId === undefined ? INDEX_CURRENT : b.slugOf(nodeId);
}

function clearBacklinks(l: Backlinks | undefined): void {
  if (!l) return;
  l.list.replaceChildren();
  l.listNotice.textContent = "";
  l.toggle.hidden = true;
}

export class RightColumn {
  private readonly text: RightText;
  private readonly lang: Language;
  private readonly source: GraphSource;
  private state: GraphState = { kind: "reading" };
  /** Progress of the bodies' read, when the links come from them. */
  private pagesRead: { done: number; total: number } | undefined;
  /** Donde dibuja el paquete: uno solo, que pasa de la plantilla de una página a la de la siguiente. */
  private readonly canvas: HTMLElement;
  private handle: GraphHandle | undefined;
  private shown: Shown | undefined;

  private readonly d: RightColumnDeps;

  constructor(d: RightColumnDeps) {
    this.d = d;
    this.lang = d.language ?? uiLanguage();
    this.text = RIGHT_TEXT[this.lang];
    this.canvas = document.createElement("div");
    this.canvas.className = "grafo-lienzo";
    this.source = new GraphSource({
      // Las aristas, las de MAE; si no da ninguna (una KB sembrada: enlaces-cuerpo.ts), de los cuerpos.
      read: () => {
        const c = d.client;
        if ("readGraph" in c) return c.readGraph();
        return withLinks(
          (method, params) => c.leer(method, params),
          (done, total) => {
            this.pagesRead = { done, total };
            if (this.state.kind === "reading") this.paint();
          },
        );
      },
      onIndex: (f) => d.onIndex(f),
      whenSession: (read) => d.whenSession(read),
      onChange: (s) => {
        this.state = s;
        this.paint();
      },
      ...(d.grouping ? { grouping: d.grouping } : {}),
      ...(d.onGraphAnswer ? { onAnswer: (a: unknown) => d.onGraphAnswer?.(a) } : {}),
    });
  }

  /**
   * Pinta la columna de `nodeId` en `root` (la plantilla t-nodo-der), o la del índice sin `nodeId`
   * (t-indice-der: solo el grafo, como en la portada del sitio); devuelve cómo soltarla.
   */
  show(root: ParentNode, nodeId: string | undefined): () => void {
    const t = this.text;
    const byId = (id: string) => root.querySelector<HTMLElement>(`#${id}`);
    const titles: [string, string][] = [
      ["h-grafo", t.graph],
      ["h-retroenlaces", t.backlinks],
      ["h-propiedades-pagina", t.properties],
      ["h-estado", t.sections.status],
      ["h-etiquetas-alias", t.sections.tagsAliases],
      ["h-otras-propiedades", t.sections.otherProperties],
      // El índice de la página, a la vista entre los retroenlaces y las propiedades (su catálogo).
      ["h-esquema", META_TEXT[this.lang].contents],
      ["h-pagina", t.sections.page],
      ["h-historial", t.sections.history],
    ];
    for (const [id, title] of titles) {
      const h = byId(id);
      if (!h) continue;
      h.textContent = title;
      h.lang = this.lang;
    }
    const graphSlot = byId("grafo");
    const notice = byId("grafo-aviso");
    const list = byId("retroenlaces");
    const listNotice = byId("retroenlaces-aviso");
    const toggle = byId("retroenlaces-todos") as HTMLButtonElement | null;
    const unfold = this.mountProperties(byId("propiedades-pagina"));
    if (!graphSlot || !notice) return unfold;
    graphSlot.setAttribute("aria-label", t.graphLabel);
    graphSlot.replaceChildren(this.canvas);
    const backlinks: Backlinks | undefined =
      nodeId !== undefined && list && listNotice && toggle
        ? { list, listNotice, toggle, all: false }
        : undefined;
    const shown: Shown = { nodeId, graphSlot, graphNotice: notice, backlinks };
    const onToggle = () => {
      if (!backlinks || nodeId === undefined) return;
      backlinks.all = !backlinks.all;
      // Solo la lista: el grafo no cambia.
      const st = this.state;
      if (st.kind === "ready" && !st.build.invalid)
        this.paintBacklinks(backlinks, st.build, st.build.slugOf(nodeId));
    };
    backlinks?.toggle.addEventListener("click", onToggle);
    this.shown = shown;
    this.paint();
    return () => {
      backlinks?.toggle.removeEventListener("click", onToggle);
      unfold();
      if (this.shown === shown) this.shown = undefined;
    };
  }

  /** Al dejar las páginas (otra vista de la KB): fuera el grafo y su suscripción. */
  destroy(): void {
    this.source.destroy();
    this.handle?.destroy();
    this.handle = undefined;
    this.canvas.remove();
    this.shown = undefined;
  }

  /** El grupo plegado de los campos: su icono (el nuestro) y si se dejó abierto en este navegador. */
  private mountProperties(group: HTMLElement | null): () => void {
    if (!group) return () => undefined;
    const icon = (slot: string) => {
      const svg = crearIcono("adelante");
      svg.setAttribute("slot", slot);
      return svg;
    };
    group.append(icon("expand-icon"), icon("collapse-icon"));
    // Sin almacenamiento: plegado.
    const open = readStorage(storage(), PROPERTIES_OPEN_KEY) === "1";
    group.toggleAttribute("open", open);
    const remember = (e: Event) => {
      // Los de dentro (un desplegable, una ayuda) también dicen wa-show y wa-hide: solo el suyo.
      if (e.target !== group) return;
      // Sin almacenamiento: solo esta vez.
      writeStorage(storage(), PROPERTIES_OPEN_KEY, e.type === "wa-show" ? "1" : "0");
    };
    group.addEventListener("wa-show", remember);
    group.addEventListener("wa-hide", remember);
    return () => {
      group.removeEventListener("wa-show", remember);
      group.removeEventListener("wa-hide", remember);
    };
  }

  private paint(): void {
    const s = this.shown;
    if (!s) return;
    const t = this.text;
    const st = this.state;
    // Leyendo, la región del grafo está ocupada (aria-busy): lo que hay debajo (retroenlaces, esquema,
    // propiedades) aún puede moverse. Lista o fallida, ya no: los retroenlaces se pintan aquí mismo.
    s.graphSlot.setAttribute("aria-busy", st.kind === "reading" ? "true" : "false");
    if (st.kind === "reading") {
      s.graphNotice.textContent = this.pagesRead
        ? t.readingPages(this.pagesRead.done, this.pagesRead.total)
        : t.reading;
      clearBacklinks(s.backlinks);
      return;
    }
    if (st.kind === "failed") {
      s.graphNotice.textContent = graphReadFailure(st.error, t);
      clearBacklinks(s.backlinks);
      return;
    }
    const b = st.build;
    s.graphNotice.textContent = graphNotice(b, t);
    if (b.invalid) {
      clearBacklinks(s.backlinks);
      return;
    }
    const current = graphCurrent(s.nodeId, b);
    this.paintGraph(b, current);
    if (s.backlinks) this.paintBacklinks(s.backlinks, b, current);
  }

  private paintGraph(b: GraphBuild, current: string): void {
    if (this.handle) {
      this.handle.update(current, b.data);
      return;
    }
    this.handle = (this.d.mountGraph ?? mount)(this.canvas, {
      data: b.data,
      current,
      navigate: (slug) => {
        const id = this.source.current()?.idOf(slug);
        if (id !== undefined && id !== this.shown?.nodeId) this.d.go(this.d.nodeHref(id));
      },
      // Como en un sitio de Quartz con el paquete: se abre en Anillos (sunburst), con el nivel de arriba dentro y el botón que lo invierte; quien lee elige otra vista.
      options: {
        layout: "sunburst",
        layouts: ["chord", "sunburst", "balloon"],
        orientation: "top-inside",
        orientations: ["top-inside", "leaves-inside"],
        hereMarker: "pin",
        markVisited: false,
        excludePrefixes: [],
      },
      locale: graphLocale(this.lang),
    });
  }

  private paintBacklinks(s: Backlinks, b: GraphBuild, current: string): void {
    const t = this.text;
    if (b.noLinks) {
      // Sin enlaces que leer, «ninguna enlaza aquí» no sería verdad: lo dice el aviso del grafo.
      s.list.replaceChildren();
      s.listNotice.textContent = "";
      s.toggle.hidden = true;
      return;
    }
    const all = backlinksOf(b.data, current);
    const { shown, capped } = shownBacklinks(all, s.all);
    s.list.replaceChildren(
      ...shown.map((e) => {
        const li = document.createElement("li");
        const a = document.createElement("a");
        const id = b.idOf(e.slug) ?? e.slug;
        a.href = this.d.nodeHref(id);
        a.title = id;
        // Aislado (bdi): un título de derecha a izquierda no descoloca lo de al lado.
        const title = document.createElement("bdi");
        title.textContent = e.title;
        a.append(title);
        li.append(a);
        return li;
      }),
    );
    s.listNotice.textContent = all.length === 0 ? t.noBacklinks : "";
    s.toggle.hidden = !capped;
    s.toggle.textContent = s.all ? t.showFewer : t.showAll(all.length);
    s.toggle.setAttribute("aria-expanded", String(s.all));
  }
}
