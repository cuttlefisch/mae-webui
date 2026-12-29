// SPDX-License-Identifier: GPL-3.0-or-later
// La vista previa de un enlace de la página compuesta, como en el sitio: al pasar por encima de un
// enlace a otra página de la KB (o al llegar a él con el teclado), tras ESPERA_ENLACE ms, un globo junto
// al enlace con el título de esa página y el principio de su texto. Escape, o salir del enlace, lo quita.
//
// - El globo es de la página del editor (el marco no tiene guiones), y TODO lo que lleva es texto
//   (textContent): el título y un extracto en texto plano, sacado del org de la página con una función
//   pura (orgToPlainText). Nada del cuerpo de otra página llega a ser HTML, ni aquí ni en el marco.
// - El texto llega por la sesión de la pestaña (kb/query.get, ya permitida: mensajes.ts), una lectura
//   por página, guardada un rato (PREVIEW_MAX_AGE_MS, PREVIEW_CACHE_MAX). mae-org tiene una operación `text`, pero su Worker no
//   la ofrece (src/mae-org/protocolo.ts): con ella, el extracto saldría con las macros expandidas.
// - En el marco solo se escuchan eventos; no se pone nada en él.
//
// La lógica (qué enlace es de una página, el texto plano, el extracto, la espera y dónde va el globo),
// en funciones puras con sus pruebas (pruebas/unidad/vista-enlace.test.ts); aquí, el DOM.
import { tieneUrl } from "../mae-org/enlaces.ts";
import { leerRuta } from "./rutas.ts";
import { uiLanguage } from "./idioma.ts";
import { READING_AIDS_TEXT, type ReadingAidsText } from "./textos-ampliar.ts";
import type { Temporizador } from "./vista-previa.ts";

/** Lo que se espera sobre un enlace antes de enseñar su globo. */
export const ESPERA_ENLACE = 300;

/** Cuántos caracteres del texto de la página lleva el globo. */
export const LARGO_EXTRACTO = 600;

/** Previews kept per tab: far more than a reader hovers in one sitting, and a few hundred kB at most. */
export const PREVIEW_CACHE_MAX = 200;

/** How long a preview is served before reading again: an edited target shows fresh within minutes. */
export const PREVIEW_MAX_AGE_MS = 5 * 60_000;

/**
 * The page a link of the composed page goes to, if it is one of the KB: the app route of a page
 * (rutas.ts, the href that mapaDeEnlaces gets from enlacePagina), a path on this site, with any query
 * and "#anchor". Anything else (another site, a path that is not a page's route, an anchor alone) is
 * not.
 */
export function pageIdOfHref(href: string | null | undefined): string | undefined {
  const h = href?.trim() ?? "";
  if (!h.startsWith("/")) return undefined;
  // Una base inventada: lo que la resuelva a otro origen («//otro», «/\otro») no es de este sitio.
  const BASE = "https://pagina.invalid";
  let url: URL;
  try {
    url = new URL(h, BASE);
  } catch {
    return undefined;
  }
  if (url.origin !== BASE) return undefined;
  const r = leerRuta(url.pathname);
  return r?.vista === "nodo" && tieneUrl(r.nodo) ? r.nodo : undefined;
}

/** How much of a body is read for the snippet: enough for a page's start, bounded for a huge one. */
export const MAX_BODY_CHARS = 64_000;

// Una línea entera que no se lee: palabras clave (#+TITLE:…), comentarios, cajones, separadores de una
// tabla, reglas horizontales y las líneas de un bloque (#+begin_…/#+end_…).
const KEYWORD = /^\s*#\+\S*:?/;
const COMMENT = /^\s*#(?:\s|$)/;
const DRAWER_START = /^\s*:[A-Za-z][\w-]*:\s*$/;
const DRAWER_END = /^\s*:END:\s*$/i;
const TABLE_RULE = /^\s*\|[-+|\s]*$/;
const HORIZONTAL_RULE = /^\s*-{5,}\s*$/;
const HEADLINE = /^\*+\s+/;
// Lo que se quita del principio de una línea: una viñeta de lista, su casilla.
const BULLET = /^\s*(?:[-+]|\d+[.)])\s+(?:\[[ Xx-]\]\s+)?/;
const SCHEDULE = /^\s*(?:SCHEDULED|DEADLINE|CLOSED):/;

/** How much of one line the snippet's cleaning reads. */
export const MAX_LINE_CHARS = 2_000;

/** A headline's text: without its stars, TODO keyword, priority cookie or tags. */
function headlineText(line: string): string {
  return line
    .replace(HEADLINE, "")
    .replace(/^(?:TODO|DONE|NEXT|WAIT|WAITING|HOLD|CANCELLED|CANCELED)\s+/, "")
    .replace(/^\[#[A-Za-z0-9]\]\s*/, "")
    .replace(/\s+:(?:[\w@#%]+:)+\s*$/, "");
}

/**
 * One line's text without its inline markup: links show their description (or their target, for a
 * plain link that isn't an id: link), and emphasis markers, footnote references, macros, export
 * snippets and line breaks go. Each pattern is linear: no nested quantifier backtracks, and no
 * class can run past the next opening bracket, so a run of «[[» or «{{{» with no closer is passed
 * over in one scan (a 64k-character line took ~2 s with the earlier pattern). The line is
 * cut to MAX_LINE_CHARS first: a snippet never needs more.
 */
export function inlineText(line: string): string {
  return (
    line
      .slice(0, MAX_LINE_CHARS)
      // [[target][description]] → description; [[id:…]] alone → nothing (its title is in another page);
      // [[target]] → target.
      .replace(/\[\[([^\][]*)\](?:\[([^\][]*)\])?\]/g, (_, target: string, desc?: string) =>
        desc !== undefined ? desc : /^id:/i.test(target) ? "" : target,
      )
      .replace(/\[fn:[^\][]*\]/g, "")
      .replace(/\{\{\{[^{}]*\}\}\}/g, "")
      .replace(/@@[^@]*@@/g, "")
      .replace(/\\\\\s*$/, "")
      // *bold* /italic/ _underline_ =verbatim= ~code~ +strike+: the markers, when they wrap text.
      .replace(/(^|[\s('"{[-])([*/_=~+])(?=\S)([^*/_=~+\n]*?\S)\2(?=$|[\s)'".,:;!?}\]-])/g, "$1$3")
  );
}

/**
 * The plain text of an org body, for reading (the snippet of a link's preview): no keywords, comments,
 * drawers, block delimiters or table rules; headlines and list items as their text; inline markup
 * removed. Lines are joined with single spaces. It stops once it has `enough` characters, and it never
 * reads past MAX_BODY_CHARS of the body.
 */
export function orgToPlainText(body: string, enough = LARGO_EXTRACTO * 2): string {
  const out: string[] = [];
  let length = 0;
  let inDrawer = false;
  for (const raw of body.slice(0, MAX_BODY_CHARS).split(/\r?\n/)) {
    if (length >= enough) break;
    if (inDrawer) {
      if (DRAWER_END.test(raw)) inDrawer = false;
      continue;
    }
    if (DRAWER_START.test(raw) && !DRAWER_END.test(raw)) {
      inDrawer = true;
      continue;
    }
    if (
      KEYWORD.test(raw) ||
      COMMENT.test(raw) ||
      TABLE_RULE.test(raw) ||
      HORIZONTAL_RULE.test(raw) ||
      SCHEDULE.test(raw) ||
      DRAWER_END.test(raw)
    )
      continue;
    let line = HEADLINE.test(raw) ? headlineText(raw) : raw.replace(BULLET, "");
    // A table row: its cells, separated by spaces.
    if (/^\s*\|/.test(line)) line = line.replace(/\|/g, " ");
    line = inlineText(line).replace(/\s+/g, " ").trim();
    if (line === "") continue;
    out.push(line);
    length += (out.length > 1 ? 1 : 0) + line.length;
  }
  return out.join(" ");
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * The snippet: `text` as it is if it fits in `max` characters (graphemes, so an emoji or a letter with
 * its accent is never cut in half); otherwise cut at the last space before the limit (or at the limit,
 * if the last space is too far back), with "…".
 */
export function snippet(text: string, max = LARGO_EXTRACTO): string {
  const trimmed = text.trim();
  // Al primero de más se para: no se recorre un texto entero para cortar sus 600 primeros.
  let end = trimmed.length;
  let n = 0;
  for (const g of GRAPHEMES.segment(trimmed)) {
    if (n++ === max) {
      end = g.index;
      break;
    }
  }
  if (end === trimmed.length) return trimmed;
  let cut = trimmed.slice(0, end);
  const space = cut.search(/\s\S*$/);
  if (space >= cut.length * 0.8) cut = cut.slice(0, space);
  return `${cut.trimEnd()}…`;
}

/**
 * The delay of a link's preview, without DOM: `enter` (the pointer is over a link, or it has the
 * focus) shows it after `delay` ms, unless `leave` (or `escape`) came first; once shown, `leave` hides
 * it. Entering the same link again changes nothing; entering another starts again.
 */
export class HoverDelay<K> {
  private readonly clock: Temporizador;
  private readonly delay: number;
  private readonly onShow: (key: K) => void;
  private readonly onHide: () => void;
  private waiting: { key: K; timer: unknown } | undefined;
  private shownKey: { key: K } | undefined;

  constructor(options: {
    show: (key: K) => void;
    hide: () => void;
    clock?: Temporizador;
    delay?: number;
  }) {
    this.onShow = options.show;
    this.onHide = options.hide;
    this.delay = options.delay ?? ESPERA_ENLACE;
    this.clock = options.clock ?? {
      poner: (f, ms) => setTimeout(f, ms),
      quitar: (t) => {
        clearTimeout(t as ReturnType<typeof setTimeout>);
      },
    };
  }

  /** What is shown now, if anything. */
  get shown(): K | undefined {
    return this.shownKey?.key;
  }

  enter(key: K): void {
    if (this.waiting?.key === key || this.shownKey?.key === key) return;
    this.leave();
    const timer = this.clock.poner(() => {
      this.waiting = undefined;
      this.shownKey = { key };
      this.onShow(key);
    }, this.delay);
    this.waiting = { key, timer };
  }

  leave(): void {
    if (this.waiting) {
      this.clock.quitar(this.waiting.timer);
      this.waiting = undefined;
    }
    if (this.shownKey) {
      this.shownKey = undefined;
      this.onHide();
    }
  }

  escape(): void {
    this.leave();
  }
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Where the preview goes, in the page's viewport: below the link (its rectangle in the frame's
 * viewport, `link`, moved by where the frame is, `frame`), or above it if it doesn't fit below and
 * fits better above; its left edge at the link's, kept `margin` px inside the viewport.
 */
export function popoverPosition(
  link: Rect,
  frame: { left: number; top: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  gap = 6,
  margin = 8,
): { left: number; top: number } {
  const top = frame.top + link.top;
  const bottom = frame.top + link.bottom;
  const below = bottom + gap;
  const roomBelow = viewport.height - margin - below;
  const roomAbove = top - gap - margin;
  const y = size.height <= roomBelow || roomBelow >= roomAbove ? below : top - gap - size.height;
  const maxLeft = viewport.width - margin - size.width;
  const x = Math.max(margin, Math.min(frame.left + link.left, maxLeft));
  return { left: Math.round(x), top: Math.round(Math.max(margin, y)) };
}

/** What the preview shows of a page. */
export type Preview = { title: string; text: string } | { unavailable: true };

/** The preview of a kb/query.get answer: its title (or the id) and the snippet of its body. */
export function previewOf(id: string, answer: unknown): Preview {
  if (typeof answer !== "object" || answer === null) return { unavailable: true };
  const a = answer as Record<string, unknown>;
  // Un cuerpo cifrado (una KB e2e) no es texto que leer.
  if (typeof a["body"] !== "string" || a["encryption"] === "e2e") return { unavailable: true };
  const title = typeof a["title"] === "string" && a["title"].trim() !== "" ? a["title"].trim() : id;
  return { title, text: snippet(orgToPlainText(a["body"])) };
}

/** A read through the tab's session (ClientePestana.leer). */
export type SessionRead = (method: string, params: Record<string, unknown>) => Promise<unknown>;

let read: SessionRead | undefined;
/**
 * The previews read in this tab, by page id (only the title and the snippet are kept), the least
 * recently used first.
 */
const cache = new Map<string, { preview: Promise<Preview>; readAt: number }>();

/** La lectura de la sesión de la pestaña (app.ts, al crear su cliente). */
export function setPreviewRead(r: SessionRead): void {
  read = r;
}

/** For tests: forget what was read. */
export function forgetPreviews(): void {
  cache.clear();
}

/**
 * The preview of page `id`: read once, and again after PREVIEW_MAX_AGE_MS; a failed read is not kept
 * (it is tried again later).
 */
export function previewOfPage(id: string): Promise<Preview> {
  const known = cache.get(id);
  cache.delete(id);
  if (known && Date.now() - known.readAt < PREVIEW_MAX_AGE_MS) {
    // Again at the end: the most recently used.
    cache.set(id, known);
    return known.preview;
  }
  if (!read) return Promise.resolve({ unavailable: true });
  const preview: Promise<Preview> = read("kb/query.get", { node_id: id }).then(
    (answer) => previewOf(id, answer),
    () => {
      // Only its own entry: a newer read of the same page may have taken its place meanwhile.
      if (cache.get(id)?.preview === preview) cache.delete(id);
      return { unavailable: true } as const;
    },
  );
  cache.set(id, { preview, readAt: Date.now() });
  const oldest = cache.keys().next();
  if (cache.size > PREVIEW_CACHE_MAX && !oldest.done) cache.delete(oldest.value);
  return preview;
}

/** The preview box of the editor's page (one per page). */
function makeBox(): { box: HTMLElement; title: HTMLElement; text: HTMLElement } {
  const box = document.createElement("div");
  box.className = "vista-enlace";
  box.setAttribute("role", "tooltip");
  box.hidden = true;
  const title = document.createElement("p");
  title.className = "vista-enlace-titulo";
  const text = document.createElement("p");
  text.className = "vista-enlace-texto";
  box.append(title, text);
  document.body.append(box);
  return { box, title, text };
}

/** The first element with an href from `target` up, if it goes to a page of the KB: the link and its page. */
function linkOf(target: EventTarget | null): { link: Element; id: string } | undefined {
  // El primero con href (un enlace de HTML; uno de un dibujo SVG, con xlink:href, no lleva globo).
  for (let n = target as Element | null; n; n = n.parentElement) {
    const href = n.nodeType === 1 ? n.getAttribute("href") : null;
    if (href !== null) {
      const id = pageIdOfHref(href);
      return id === undefined ? undefined : { link: n, id };
    }
  }
  return undefined;
}

/**
 * El globo de la página del editor: uno por página, con sus escuchas en la página puestas una vez (las
 * vistas de nodo se montan y desmontan sin recargar). Cada documento del marco se escucha una vez.
 */
class LinkPreview {
  private readonly t: ReadingAidsText = READING_AIDS_TEXT[uiLanguage()];
  private ui: ReturnType<typeof makeBox> | undefined;
  // El enlace al que va el globo (en el documento del marco) y su página.
  private current: { link: Element; id: string } | undefined;
  private turn = 0;
  private readonly watched = new WeakSet<Document>();
  private readonly delay = new HoverDelay<Element>({
    show: (link) => {
      this.show(link);
    },
    hide: () => {
      this.turn++;
      if (this.ui) this.ui.box.hidden = true;
    },
  });

  constructor() {
    // Escape en la página (con el puntero encima, el foco puede estar fuera del marco); un clic o un
    // desplazamiento en ella dejan el globo fuera de sitio.
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && this.delay.shown !== undefined) this.leave();
    });
    document.addEventListener("pointerdown", () => {
      this.leave();
    });
    addEventListener(
      "scroll",
      () => {
        this.leave();
      },
      { capture: true, passive: true },
    );
  }

  private place(): void {
    const ui = this.ui;
    const frame = this.current?.link.ownerDocument.defaultView?.frameElement;
    if (!ui || !this.current || !frame?.isConnected) {
      this.leave();
      return;
    }
    const pos = popoverPosition(
      this.current.link.getBoundingClientRect(),
      frame.getBoundingClientRect(),
      { width: ui.box.offsetWidth, height: ui.box.offsetHeight },
      {
        width: document.documentElement.clientWidth,
        height: document.documentElement.clientHeight,
      },
    );
    ui.box.style.left = `${String(pos.left)}px`;
    ui.box.style.top = `${String(pos.top)}px`;
  }

  // Sin título mientras se lee (o si no se pudo): solo el aviso. Todo, con textContent.
  private fill(title: string | undefined, text: string): void {
    if (!this.ui) return;
    this.ui.title.textContent = title ?? "";
    this.ui.title.hidden = title === undefined;
    this.ui.text.textContent = text;
    this.place();
  }

  private show(link: Element): void {
    const id = this.current?.link === link ? this.current.id : undefined;
    if (id === undefined) return;
    this.ui ??= makeBox();
    this.ui.box.hidden = false;
    this.fill(undefined, this.t.previewLoading);
    const mine = ++this.turn;
    void previewOfPage(id).then((p) => {
      // Solo si sigue siendo el globo de este enlace.
      if (mine !== this.turn || this.delay.shown !== link) return;
      if ("unavailable" in p) this.fill(undefined, this.t.previewUnavailable);
      else this.fill(p.title, p.text === "" ? this.t.previewEmpty : p.text);
    });
  }

  private enter(target: EventTarget | null): void {
    const l = linkOf(target);
    if (!l) return;
    this.current = l;
    this.delay.enter(l.link);
  }

  leave(): void {
    this.delay.leave();
    this.current = undefined;
  }

  /** Escucha el documento del marco (una vez por documento). */
  watch(doc: Document): void {
    if (this.watched.has(doc)) return;
    this.watched.add(doc);
    doc.addEventListener("mouseover", (ev) => {
      this.enter(ev.target);
    });
    doc.addEventListener("mouseout", (ev) => {
      // De un hijo del enlace a otro, o al enlace mismo: sigue dentro.
      const to = linkOf(ev.relatedTarget);
      if (this.current && to?.link === this.current.link) return;
      if (linkOf(ev.target)) this.leave();
    });
    doc.addEventListener("focusin", (ev) => {
      this.enter(ev.target);
    });
    doc.addEventListener("focusout", () => {
      this.leave();
    });
    doc.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") this.leave();
    });
    doc.addEventListener("pointerdown", () => {
      this.leave();
    });
    doc.addEventListener(
      "scroll",
      () => {
        this.leave();
      },
      { capture: true, passive: true },
    );
  }
}

let shared: LinkPreview | undefined;

/** Monta la vista previa de los enlaces en la página compuesta de `pintor` (vista-previa.ts). */
export function mountLinkPreview(pintor: { trasPintar(f: (doc: Document) => void): void }): void {
  pintor.trasPintar((doc) => {
    shared ??= new LinkPreview();
    // Lo pintado es nuevo: el enlace de antes ya no está.
    shared.leave();
    shared.watch(doc);
  });
}
