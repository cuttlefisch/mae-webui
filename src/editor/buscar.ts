// SPDX-License-Identifier: GPL-3.0-or-later
// El buscador de texto de la KB, como el del sitio de Quartz: lo escrito en el buscador de la columna
// izquierda (el mismo #filtro que filtra el explorador por título, que sigue igual) abre además un
// panel con las páginas que tienen ese texto, cada una con su título y un trozo, con lo buscado
// resaltado. Ctrl/Cmd+K lleva al buscador; ↑ ↓ eligen; Intro abre la elegida; Esc cierra.
//
// Los datos, de MAE: kb/query.search por la sesión del SharedWorker (mensajes.ts, LECTURAS_POR_SESION),
// siempre de la KB de la sesión. MAE da hasta su tope de resultados (kb_query_max_search_results) y
// mira hasta su tope de páginas (max_scan_nodes): si paró antes de mirarlas todas lo dice
// (`truncated`), y aquí se dice también. El trozo es el principio del cuerpo (200 caracteres, como lo
// da MAE), sin el marcado de org que no se lee; si lo buscado está más adelante, el trozo empieza
// cerca de ello.
//
// Lo que se escribe se calma (SEARCH_SETTLE_MS) y una respuesta vieja (de un texto que ya no es el
// del buscador) no se pinta nunca. Todo con createElement y textContent (Trusted Types): ni un título
// ni un trozo se leen como marcado; el resaltado son elementos <mark> creados aquí.
import { uiLanguage } from "./idioma.ts";
import { SEARCH_TEXT, type SearchText } from "./textos-buscar.ts";

/** Lo que tarda en buscar tras la última tecla: cada búsqueda lee en el demonio hasta su tope. */
export const SEARCH_SETTLE_MS = 200;

/** Lo mínimo para buscar: con un carácter casi todo coincide, y el demonio mira cientos de páginas. */
export const SEARCH_MIN_CHARS = 2;

/** Lo que MAE da del cuerpo en cada resultado (kb_query.rs, search: `body.chars().take(200)`). */
export const EXCERPT_CHARS = 200;

/** Cuántos caracteres de antes de lo buscado se dejan, si el trozo no empieza por ello. */
export const SNIPPET_LEAD = 40;

/** Un resultado de kb/query.search. */
export interface SearchHit {
  id: string;
  title: string;
  excerpt: string;
}

/** Una respuesta de kb/query.search, ya comprobada. */
export interface SearchAnswer {
  hits: SearchHit[];
  scanned: number;
  total: number;
  truncated: boolean;
}

/** La respuesta de kb/query.search, si tiene su forma; si no, undefined. */
export function parseSearchAnswer(answer: unknown): SearchAnswer | undefined {
  if (typeof answer !== "object" || answer === null) return undefined;
  const a = answer as Record<string, unknown>;
  if (!Array.isArray(a["results"])) return undefined;
  const hits: SearchHit[] = [];
  for (const r of a["results"] as unknown[]) {
    if (typeof r !== "object" || r === null) continue;
    const { id, title, excerpt } = r as Record<string, unknown>;
    if (typeof id !== "string" || id === "") continue;
    hits.push({
      id,
      title: typeof title === "string" && title.trim() !== "" ? title : id,
      excerpt: typeof excerpt === "string" ? excerpt : "",
    });
  }
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return {
    hits,
    scanned: num(a["scanned"]),
    total: num(a["total"]),
    truncated: a["truncated"] === true,
  };
}

/** Un trozo de texto, resaltado o no. */
export interface Piece {
  text: string;
  mark: boolean;
}

/**
 * Un carácter sin mayúsculas ni minúsculas, como compara MAE (fold_key: caseless de Unicode), lo
 * bastante: a mayúsculas y luego a minúsculas («ß» → «ss», «Σ»/«ς» → «σ»). Los acentos cuentan.
 */
const foldChar = (c: string): string => c.toUpperCase().toLowerCase();

/**
 * `text` sin mayúsculas, con de dónde sale cada unidad: `start[i]` y `end[i]`, el carácter del original
 * (en unidades UTF-16) del que sale la unidad `i` del plegado.
 */
export function foldWithMap(text: string): { folded: string; start: number[]; end: number[] } {
  let folded = "";
  const start: number[] = [];
  const end: number[] = [];
  let at = 0;
  for (const c of text) {
    const f = foldChar(c);
    for (let k = 0; k < f.length; k++) {
      start.push(at);
      end.push(at + c.length);
    }
    folded += f;
    at += c.length;
  }
  return { folded, start, end };
}

/** Lo buscado como lo compara MAE: en NFC, sin los blancos de los lados y sin mayúsculas. */
export function foldQuery(query: string): string {
  return foldWithMap(query.normalize("NFC").trim()).folded;
}

/** Cuántos caracteres tiene lo buscado (sin los blancos de los lados): para el mínimo. */
export function queryLength(query: string): number {
  // Puntos de código, como cuenta MAE (los `char` de Rust).
  return Array.from(query.trim()).length;
}

/**
 * `text` en trozos, con cada aparición de `query` (sin mayúsculas, como en MAE) resaltada. Las
 * apariciones no se pisan; dos que se tocan son un solo resaltado. Sin nada que buscar, un trozo.
 */
export function highlightPieces(text: string, query: string): Piece[] {
  const t = text.normalize("NFC");
  const needle = foldQuery(query);
  if (t === "") return [];
  if (needle === "") return [{ text: t, mark: false }];
  const { folded, start, end } = foldWithMap(t);
  const ranges: [number, number][] = [];
  for (let i = folded.indexOf(needle); i !== -1; i = folded.indexOf(needle, i + needle.length)) {
    const a = start[i] ?? 0;
    const b = end[i + needle.length - 1] ?? t.length;
    const last = ranges.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else ranges.push([a, b]);
  }
  const out: Piece[] = [];
  let at = 0;
  for (const [a, b] of ranges) {
    if (a > at) out.push({ text: t.slice(at, a), mark: false });
    out.push({ text: t.slice(a, b), mark: true });
    at = b;
  }
  if (at < t.length) out.push({ text: t.slice(at), mark: false });
  return out;
}

/**
 * El principio del cuerpo, como se lee: sin los cajones de propiedades, sin las líneas #+, sin las
 * estrellas de los títulos, con el texto de los enlaces, y los blancos en uno. Termina en «…» si el
 * cuerpo seguía (MAE da sus primeros EXCERPT_CHARS caracteres).
 */
export function cleanExcerpt(raw: string): string {
  // MAE da EXCERPT_CHARS; más, no se mira (las expresiones de abajo, sobre un trozo corto).
  const chars = Array.from(raw);
  const cut = chars.length >= EXCERPT_CHARS;
  let s = chars.slice(0, EXCERPT_CHARS).join("").replace(/\r\n?/g, "\n");
  // Un cajón (:PROPERTIES: … :END:); si el corte de MAE lo dejó abierto, hasta el final.
  s = s.replace(/^[ \t]*:[A-Za-z_-]+:[ \t]*\n(?:.*\n)*?[ \t]*:END:[ \t]*$/gim, "");
  s = s.replace(/^[ \t]*:PROPERTIES:[ \t]*(?:\n.*)*$/im, "");
  s = s.replace(/^[ \t]*#\+.*$/gm, "");
  s = s.replace(/^\*+[ \t]+/gm, "");
  s = s.replace(/\[\[[^\]]*\]\[([^\]]*)\]\]/g, "$1");
  s = s.replace(/\[\[(?:id:)?([^\]]*)\]\]/g, "$1");
  s = s.replace(/\s+/g, " ").trim();
  return cut && s !== "" ? `${s}…` : s;
}

/**
 * El trozo de un resultado, en trozos resaltados: si lo buscado aparece lejos del principio, desde un
 * poco antes (SNIPPET_LEAD), por un blanco, con «…» delante.
 */
export function snippetPieces(excerpt: string, query: string, lead = SNIPPET_LEAD): Piece[] {
  const text = cleanExcerpt(excerpt);
  const pieces = highlightPieces(text, query);
  let first = 0;
  for (const p of pieces) {
    if (p.mark) break;
    first += p.text.length;
  }
  if (first === text.normalize("NFC").length || first <= lead) return pieces;
  const t = text.normalize("NFC");
  let from = first - lead;
  const space = t.indexOf(" ", from);
  if (space !== -1 && space < first) from = space + 1;
  return highlightPieces(`…${t.slice(from)}`, query);
}

/** Dónde está el panel: cerrado; buscando (con lo de antes a la vista); con resultados; o falló. */
export type SearchState =
  | { kind: "closed" }
  | { kind: "searching"; query: string; previous?: SearchAnswer }
  | { kind: "results"; query: string; answer: SearchAnswer }
  | { kind: "failed"; query: string; message: string };

/** Lo que se dice si la búsqueda falló: la negativa de MAE por su kind, o su mensaje. */
export function searchFailure(e: unknown, t: SearchText): string {
  const kind =
    typeof e === "object" && e !== null && "kind" in e && typeof e.kind === "string"
      ? e.kind
      : undefined;
  if (kind !== undefined && kind in t.refusals) return t.refusals[kind] ?? t.failed(kind);
  const said = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  return t.failed(said.length > 120 ? `${said.slice(0, 119)}…` : said);
}

type Timers = Pick<typeof globalThis, "setTimeout" | "clearTimeout">;

export interface SearcherOptions {
  /** kb/query.search con lo buscado. */
  read: (query: string) => Promise<unknown>;
  onState: (s: SearchState) => void;
  text: SearchText;
  settleMs?: number;
  timers?: Timers;
}

/**
 * Lo que hay entre lo escrito y el panel, sin DOM: calma lo escrito, busca con lo último, y solo pinta
 * la respuesta de la última búsqueda (una vieja que llega tarde se tira).
 */
export class Searcher {
  private pending: ReturnType<typeof setTimeout> | undefined;
  private seq = 0;
  private wanted = "";
  /** Lo buscado la última vez (a la vista, o en camino). */
  private lastRun = "";
  private shown: SearchAnswer | undefined;
  private current: SearchState = { kind: "closed" };
  private readonly o: SearcherOptions;

  constructor(o: SearcherOptions) {
    this.o = o;
  }

  get state(): SearchState {
    return this.current;
  }

  /** Lo escrito ahora: si llega al mínimo, se buscará pasado el rato; si no, el panel se cierra. */
  type(text: string): void {
    const timers = this.o.timers ?? globalThis;
    if (this.pending !== undefined) timers.clearTimeout(this.pending);
    this.pending = undefined;
    const query = text.trim();
    if (queryLength(query) < SEARCH_MIN_CHARS) {
      this.wanted = "";
      this.lastRun = "";
      this.seq++;
      this.shown = undefined;
      if (this.current.kind !== "closed") this.set({ kind: "closed" });
      return;
    }
    this.wanted = query;
    // Lo mismo que ya está a la vista (o en camino): nada que buscar. Si falló, se busca otra vez.
    if (
      query === this.lastRun &&
      (this.current.kind === "results" || this.current.kind === "searching")
    )
      return;
    this.pending = timers.setTimeout(() => {
      this.pending = undefined;
      this.run(query);
    }, this.o.settleMs ?? SEARCH_SETTLE_MS);
  }

  /** Busca ya lo que espera, sin esperar el rato. */
  flush(): void {
    if (this.pending === undefined) return;
    (this.o.timers ?? globalThis).clearTimeout(this.pending);
    this.pending = undefined;
    this.run(this.wanted);
  }

  /** Lo que se pintó se olvida y lo que esté en camino ya no se pintará (el panel se cerró). */
  reset(): void {
    if (this.pending !== undefined) (this.o.timers ?? globalThis).clearTimeout(this.pending);
    this.pending = undefined;
    this.seq++;
    this.wanted = "";
    this.lastRun = "";
    this.shown = undefined;
    this.current = { kind: "closed" };
  }

  private run(query: string): void {
    const mine = ++this.seq;
    this.lastRun = query;
    this.set(
      this.shown === undefined
        ? { kind: "searching", query }
        : { kind: "searching", query, previous: this.shown },
    );
    let read: Promise<unknown>;
    try {
      read = this.o.read(query);
    } catch (e) {
      read = Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
    read.then(
      (r) => {
        if (mine !== this.seq) return;
        const answer = parseSearchAnswer(r);
        if (answer === undefined) {
          this.set({ kind: "failed", query, message: this.o.text.unexpected });
          return;
        }
        this.shown = answer;
        this.set({ kind: "results", query, answer });
      },
      (e: unknown) => {
        if (mine !== this.seq) return;
        this.set({ kind: "failed", query, message: searchFailure(e, this.o.text) });
      },
    );
  }

  private set(s: SearchState): void {
    this.current = s;
    this.o.onState(s);
  }
}

/** El teclado en el buscador: si el panel está abierto y cuál está elegido (-1: ninguno). */
export interface KeyState {
  open: boolean;
  active: number;
}

/** Lo que hace una tecla: el estado nuevo, si se queda la tecla (preventDefault) y qué abrir. */
export interface KeyOutcome {
  state: KeyState;
  handled: boolean;
  /** El resultado que se abre (su índice). */
  follow?: number;
}

/**
 * Una tecla en el buscador con `count` resultados a la vista. ↓ ↑ eligen, dando la vuelta; Intro abre
 * el elegido. Intro sin elegido no es del panel: lo cierra y sigue al buscador, que abre la primera
 * página del explorador (como antes del panel). Esc cierra el panel (y no sigue: el cajón se queda).
 */
export function searchKey(s: KeyState, key: string, count: number): KeyOutcome {
  const pass = { state: s, handled: false };
  switch (key) {
    case "ArrowDown":
    case "ArrowUp": {
      if (!s.open || count === 0) return pass;
      const down = key === "ArrowDown";
      const active =
        s.active < 0 || s.active >= count
          ? down
            ? 0
            : count - 1
          : (s.active + (down ? 1 : count - 1)) % count;
      return { state: { open: true, active }, handled: true };
    }
    case "Enter":
      if (s.open && s.active >= 0 && s.active < count)
        return { state: { open: false, active: -1 }, handled: true, follow: s.active };
      return { state: { open: false, active: -1 }, handled: false };
    case "Escape":
      if (!s.open) return pass;
      return { state: { open: false, active: -1 }, handled: true };
    default:
      return pass;
  }
}

/** Si una tecla es el atajo del buscador: Ctrl+K o Cmd+K, sin más, y que nadie la tomó antes (el editor: enlace). */
export function isSearchShortcut(e: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  defaultPrevented: boolean;
}): boolean {
  return (
    !e.defaultPrevented &&
    (e.ctrlKey || e.metaKey) &&
    !e.altKey &&
    !e.shiftKey &&
    e.key.toLowerCase() === "k"
  );
}

// ---------- El DOM: fino, sobre lo de arriba ----------

/** Pone `pieces` en `into`: texto, y cada resaltado en un <mark> (nunca marcado de una cadena). */
export function renderPieces(into: HTMLElement, pieces: readonly Piece[]): void {
  const doc = into.ownerDocument;
  into.replaceChildren(
    ...pieces.map((p) => {
      if (!p.mark) return doc.createTextNode(p.text);
      const m = doc.createElement("mark");
      m.textContent = p.text;
      return m;
    }),
  );
}

export interface SearchMount {
  /** El buscador (#filtro, un wa-input). */
  input: HTMLElement & { value: string | null };
  /** Junto a qué va el panel (la fila del buscador). */
  anchor: HTMLElement;
  /** kb/query.search por la sesión (el kb_id lo pone el SharedWorker). */
  read: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  hrefOf: (id: string) => string;
  /** Va a una dirección propia por el enrutador (sin recargar; el cajón se cierra). */
  go: (href: string) => void;
  /** Ctrl/Cmd+K: pone el buscador a la vista (fuera del modo lector; abre su columna o su cajón). */
  reveal: () => void;
}

/** Monta el panel de resultados sobre el buscador; devuelve cómo desmontarlo. */
export function mountSearch(m: SearchMount, doc: Document = document): () => void {
  const t = SEARCH_TEXT[uiLanguage()];
  const win = doc.defaultView ?? window;
  const panel = doc.createElement("div");
  panel.id = "buscar-panel";
  panel.className = "buscar-panel";
  // Encima a propósito (bajo el buscador, sobre el explorador; se cierra con Esc o al salir): las
  // medidas de los flujos no lo cuentan como pisar lo de debajo (pruebas/flujos/medir.ts).
  panel.dataset["encima"] = "";
  panel.setAttribute("role", "region");
  panel.setAttribute("aria-label", t.resultsLabel);
  panel.hidden = true;
  const status = doc.createElement("p");
  status.className = "buscar-estado";
  status.setAttribute("role", "status");
  const list = doc.createElement("ul");
  list.className = "buscar-lista";
  list.setAttribute("aria-label", t.resultsLabel);
  const hint = doc.createElement("p");
  hint.className = "buscar-teclas";
  hint.setAttribute("aria-hidden", "true");
  hint.textContent = t.keysHint;
  panel.append(status, list, hint);
  m.anchor.after(panel);

  let keys: KeyState = { open: false, active: -1 };
  let links: HTMLAnchorElement[] = [];

  const place = () => {
    if (panel.hidden) return;
    const r = m.input.getBoundingClientRect();
    const vw = doc.documentElement.clientWidth;
    const narrow = vw <= 760;
    const left = narrow ? 8 : Math.max(8, r.left);
    panel.style.top = `${String(Math.round(r.bottom + 6))}px`;
    panel.style.left = `${String(Math.round(left))}px`;
    panel.style.width = `${String(Math.round(Math.min(narrow ? vw - 16 : 640, vw - left - 16)))}px`;
  };

  const paintActive = () => {
    links.forEach((a, i) => {
      const on = i === keys.active;
      a.classList.toggle("activa", on);
      if (on) a.setAttribute("aria-current", "true");
      else a.removeAttribute("aria-current");
    });
    links[keys.active]?.scrollIntoView({ block: "nearest" });
  };

  const show = (open: boolean) => {
    keys = { open, active: open ? keys.active : -1 };
    panel.hidden = !open;
    if (open) place();
  };

  const paintList = (answer: SearchAnswer, query: string) => {
    links = answer.hits.map((h) => {
      const a = doc.createElement("a");
      a.className = "buscar-resultado";
      a.href = m.hrefOf(h.id);
      a.dataset["resultado"] = h.id;
      const title = doc.createElement("span");
      title.className = "buscar-titulo";
      renderPieces(title, highlightPieces(h.title, query));
      a.append(title);
      const pieces = snippetPieces(h.excerpt, query);
      if (pieces.length > 0) {
        const snippet = doc.createElement("span");
        snippet.className = "buscar-trozo";
        renderPieces(snippet, pieces);
        a.append(snippet);
      }
      return a;
    });
    list.replaceChildren(
      ...links.map((a) => {
        const li = doc.createElement("li");
        li.append(a);
        return li;
      }),
    );
  };

  const searcher = new Searcher({
    text: t,
    read: (query) => m.read("kb/query.search", { query }),
    onState: (s) => {
      panel.dataset["estado"] = s.kind;
      switch (s.kind) {
        case "closed":
          list.replaceChildren();
          links = [];
          show(false);
          return;
        case "searching":
          status.textContent = t.searching;
          // Lo de antes se queda a la vista mientras llega lo nuevo (no parpadea).
          if (s.previous === undefined) {
            list.replaceChildren();
            links = [];
          }
          break;
        case "results": {
          const { answer } = s;
          const said = [answer.hits.length === 0 ? t.noResults : t.found(answer.hits.length)];
          if (answer.truncated) said.push(t.truncated(answer.scanned, answer.total));
          status.textContent = said.join(" · ");
          keys = { ...keys, active: -1 };
          paintList(answer, s.query);
          paintActive();
          break;
        }
        case "failed":
          status.textContent = s.message;
          list.replaceChildren();
          links = [];
          break;
      }
      if (doc.activeElement === m.input || m.input.matches(":focus-within")) show(true);
    },
  });

  const ac = new AbortController();
  const opts = { signal: ac.signal };
  const close = () => {
    show(false);
  };
  m.input.addEventListener(
    "input",
    () => {
      searcher.type(m.input.value ?? "");
    },
    opts,
  );
  // Volver al buscador con algo escrito lo abre otra vez (con lo que ya tenía); no si se vuelve con
  // Esc desde un resultado (`quiet`).
  let quiet = false;
  m.input.addEventListener(
    "focusin",
    () => {
      if (!quiet && searcher.state.kind !== "closed") show(true);
    },
    opts,
  );
  m.input.addEventListener(
    "keydown",
    (e) => {
      if (e.isComposing) return;
      // ↓ con resultados y el panel cerrado (tras Esc): lo abre otra vez.
      if (e.key === "ArrowDown" && !keys.open && links.length > 0) show(true);
      const out = searchKey(keys, e.key, links.length);
      keys = out.state;
      if (out.handled) e.preventDefault();
      if (!keys.open) show(false);
      if (out.follow !== undefined) {
        const a = links[out.follow];
        if (a) m.go(a.href);
        return;
      }
      paintActive();
    },
    opts,
  );
  // Un clic en un resultado lo sigue el enrutador (es un enlace); el panel se cierra.
  panel.addEventListener(
    "click",
    (e) => {
      if (e.target instanceof Element && e.target.closest("a[href]")) close();
    },
    opts,
  );
  // Fuera del buscador y del panel, se cierra.
  doc.addEventListener(
    "pointerdown",
    (e) => {
      if (panel.hidden) return;
      const at = e.target instanceof Node ? e.target : null;
      if (at && (panel.contains(at) || m.input.contains(at))) return;
      close();
    },
    opts,
  );
  doc.addEventListener(
    "focusin",
    (e) => {
      if (panel.hidden) return;
      const at = e.target instanceof Node ? e.target : null;
      if (at && (panel.contains(at) || m.input.contains(at))) return;
      close();
    },
    opts,
  );
  // Esc dentro del panel (en un resultado con el foco): vuelve al buscador.
  panel.addEventListener(
    "keydown",
    (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      close();
      quiet = true;
      m.input.focus();
      quiet = false;
    },
    opts,
  );
  // Ctrl/Cmd+K, en toda la página (salvo si otro la tomó antes: el editor la usa para los enlaces).
  doc.addEventListener(
    "keydown",
    (e) => {
      if (!isSearchShortcut(e)) return;
      e.preventDefault();
      m.reveal();
      m.input.focus();
      const inner = m.input.shadowRoot?.querySelector("input");
      inner?.select();
      if (searcher.state.kind !== "closed") show(true);
    },
    opts,
  );
  win.addEventListener("resize", place, opts);
  doc.addEventListener("scroll", place, { ...opts, capture: true, passive: true });

  return () => {
    ac.abort();
    searcher.reset();
    panel.remove();
  };
}
