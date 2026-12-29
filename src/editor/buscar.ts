// SPDX-License-Identifier: GPL-3.0-or-later
// El buscador de texto de la KB, como el del sitio de Quartz: lo escrito en el buscador de la columna
// izquierda (el mismo #filtro que filtra el explorador por título, que sigue igual) abre además un
// panel con las páginas que tienen ese texto, cada una con su título y un trozo, con lo buscado
// resaltado. Ctrl/Cmd+K lleva al buscador; ↑ ↓ eligen; Intro abre la elegida; Esc cierra.
//
// Los datos, de MAE: kb/query.search, siempre de la KB de la página. Quien edita, por la sesión del
// SharedWorker (mensajes.ts, LECTURAS_POR_SESION); quien no tiene /ws (la versión publicada, el
// directorio) y en una KB de solo lectura, por HTTP (searchReader). MAE da hasta su tope de resultados (kb_query_max_search_results) y
// mira hasta su tope de páginas (max_scan_nodes): si paró antes de mirarlas todas lo dice
// (`truncated`), y aquí se dice también. A quien solo lee una KB con revisión, MAE le busca en la vista
// publicada (ADR-113 enmienda 5, v0.14.282: `view` "published"): solo en las versiones en vigor, por su
// título y su cuerpo congelados; cada resultado trae su revisión (su código y su número, que se enseñan)
// y la cuenta dice cuántas no se pudieron leer (`unavailable`, un fallo del demonio). Lo buscado nunca
// coincide con un código de documento: eso es kb/review.by_code. El trozo es el principio del cuerpo (200 caracteres, como lo
// da MAE), sin el marcado de org que no se lee; si lo buscado está más adelante, el trozo empieza
// cerca de ello.
//
// Lo que se escribe se calma (SEARCH_SETTLE_MS) y una respuesta vieja (de un texto que ya no es el
// del buscador) no se pinta nunca. Todo con createElement y textContent (Trusted Types): ni un título
// ni un trozo se leen como marcado; el resaltado son elementos <mark> creados aquí.
import { rpcRequest } from "./rpc.ts";
import { uiLanguage } from "./idioma.ts";
import { revisionPublicada, VISTA_PUBLICADA } from "./publicada.ts";
import {
  ErrorRevision,
  FormaInvalida,
  RUTA_CONSULTA_REVISION,
  errorDe,
  postRpc,
  type Pedir,
} from "./revisiones.ts";
import { SEARCH_TEXT, type SearchText } from "./textos-buscar.ts";
import { SEARCH_MAX_CHARS } from "./tope-busqueda.ts";

/** Lo que tarda en buscar tras la última tecla: cada búsqueda lee en el demonio hasta su tope. */
export const SEARCH_SETTLE_MS = 200;

/** Lo mínimo para buscar: con un carácter casi todo coincide, y el demonio mira cientos de páginas. */
export const SEARCH_MIN_CHARS = 2;

/** Lo que MAE da del cuerpo en cada resultado (kb_query.rs, search: `body.chars().take(200)`). */
export const EXCERPT_CHARS = 200;

/** Cuántos caracteres de antes de lo buscado se dejan, si el trozo no empieza por ello. */
export const SNIPPET_LEAD = 40;

/** La revisión en vigor de la que sale un resultado de la vista publicada: lo que se enseña de ella. */
export interface SearchHitRevision {
  /** null mientras no tiene código. */
  docCode: string | null;
  rev: number | null;
}

/** Dónde está lo buscado en el trozo, como lo da MAE (con la búsqueda por palabras): juntos, el trozo. */
export interface SearchHighlight {
  before: string;
  match: string;
  after: string;
}

/** Un resultado de kb/query.search. */
export interface SearchHit {
  id: string;
  title: string;
  excerpt: string;
  /**
   * Solo de un demonio con la búsqueda por palabras (su respuesta trae `highlight` en cada resultado):
   * el trozo ya es texto plano, alrededor de lo buscado. null si la página salió por su título o una
   * etiqueta (el trozo es entonces el principio del cuerpo). Sin la clave, el trozo es el de antes (el
   * principio del cuerpo, en crudo) y se limpia aquí.
   */
  highlight?: SearchHighlight | null;
  /** Solo en la vista publicada: la revisión en vigor de la que salen el título y el trozo. */
  revision?: SearchHitRevision;
}

/** Una respuesta de kb/query.search, ya comprobada. */
export interface SearchAnswer {
  hits: SearchHit[];
  /** Las páginas que coinciden entre las miradas (null de un demonio que no lo dice). */
  matched: number | null;
  /** Dónde empieza la página siguiente de resultados; null en la última (o de un demonio sin páginas). */
  nextOffset: number | null;
  scanned: number;
  total: number;
  truncated: boolean;
  /** De la vista publicada (`view` "published"): solo las versiones en vigor. */
  published: boolean;
  /** Las revisiones en vigor miradas cuyo texto congelado no se pudo leer (un fallo del demonio). */
  unavailable: number;
}

/**
 * La respuesta de kb/query.search, si tiene su forma; si no, undefined. Un resultado sin id se salta.
 * Una respuesta de la vista publicada con un resultado sin su revisión en vigor no es una búsqueda (se
 * dice, no se enseña a medias), ni una `view` que no sea "published".
 */
export function parseSearchAnswer(answer: unknown): SearchAnswer | undefined {
  if (typeof answer !== "object" || answer === null) return undefined;
  const a = answer as Record<string, unknown>;
  if (!Array.isArray(a["results"])) return undefined;
  const view = a["view"];
  if (view !== undefined && view !== "published") return undefined;
  const published = view === "published";
  const hits: SearchHit[] = [];
  for (const r of a["results"] as unknown[]) {
    if (typeof r !== "object" || r === null) continue;
    const o = r as Record<string, unknown>;
    const { id, title, excerpt, revision } = o;
    if (typeof id !== "string" || id === "") continue;
    const hit: SearchHit = {
      id,
      title: typeof title === "string" && title.trim() !== "" ? title : id,
      excerpt: typeof excerpt === "string" ? excerpt : "",
    };
    if ("highlight" in o) hit.highlight = readHighlight(o["highlight"], hit.excerpt);
    if (published) {
      const read = inForce(revision);
      if (read === undefined) return undefined;
      hit.revision = read;
    }
    hits.push(hit);
  }
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const count = (v: unknown) =>
    typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
  return {
    hits,
    matched: count(a["matched"]),
    nextOffset: count(a["next_offset"]),
    scanned: num(a["scanned"]),
    total: num(a["total"]),
    truncated: a["truncated"] === true,
    published,
    unavailable: num(a["unavailable"]),
  };
}

/**
 * El resaltado de un resultado, si tiene su forma y juntos sus tres trozos son el trozo; si no, null (el
 * trozo se enseña sin él: un resaltado que no casa con lo que se ve no se pinta).
 */
function readHighlight(v: unknown, excerpt: string): SearchHighlight | null {
  if (typeof v !== "object" || v === null) return null;
  const { before, match, after } = v as Record<string, unknown>;
  if (typeof before !== "string" || typeof match !== "string" || typeof after !== "string")
    return null;
  if (match === "" || before + match + after !== excerpt) return null;
  return { before, match, after };
}

/** La revisión de un resultado de la vista publicada, si lo es y está en vigor; si no, undefined. */
function inForce(v: unknown): SearchHitRevision | undefined {
  try {
    const r = revisionPublicada(v, "kb/query.search.results[].revision");
    return r.state === "in_force" ? { docCode: r.doc_code, rev: r.rev } : undefined;
  } catch {
    return undefined;
  }
}

const SEARCH = "kb/query.search";

export interface SearchReaderOptions {
  kb: string;
  /** La KB es de solo lectura (kb/query.capabilities): se busca en su copia de trabajo, por HTTP. */
  readOnly: () => boolean;
  /** Se lee solo la versión publicada (directory-reader.ts, readsPublishedOnly): por HTTP, en ella. */
  publishedOnly: () => boolean;
  /** La lectura por la sesión del SharedWorker: la de quien edita. */
  session: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  pedir?: Pedir;
}

/**
 * De dónde busca el panel, según quién lee en el momento de buscar (igual que las páginas: app.ts). Las
 * de HTTP van por el servidor (pasarela.ts); su negativa es un ErrorRevision con el kind de MAE, y sin
 * red, `kind` "no_connection".
 */
export function searchReader(
  o: SearchReaderOptions,
): (method: string, params: Record<string, unknown>) => Promise<unknown> {
  const pedir: Pedir = o.pedir ?? ((u, i) => fetch(u, i));
  return async (method, params) => {
    const readOnly = o.readOnly();
    if (method !== SEARCH || (!readOnly && !o.publishedOnly())) return o.session(method, params);
    const r = await postRpc(
      RUTA_CONSULTA_REVISION,
      SEARCH,
      rpcRequest(SEARCH, {
        kb_id: o.kb,
        ...params,
        ...(readOnly ? {} : { view: VISTA_PUBLICADA }),
      }),
      async (u, i) => {
        try {
          return await pedir(u, i);
        } catch {
          throw new ErrorRevision(SEARCH, "no_connection");
        }
      },
    );
    if (typeof r !== "object" || r === null) throw new FormaInvalida(SEARCH);
    if ("error" in r) throw errorDe(SEARCH, r.error);
    return "result" in r ? r.result : undefined;
  };
}

/** Un trozo de texto, resaltado o no. */
export interface Piece {
  text: string;
  mark: boolean;
}

/**
 * Un carácter como compara MAE (sin mayúsculas, sin acentos, la «ñ» como «n»), lo bastante: sin sus
 * marcas (NFD sin las combinantes), a mayúsculas y luego a minúsculas («ß» → «ss», «Σ»/«ς» → «σ»).
 * Una marca suelta (la de un carácter descompuesto) se pliega a nada: va con el carácter de antes.
 */
const foldChar = (c: string): string =>
  c.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase().toLowerCase();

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
    // Una marca que se pliega a nada va con el carácter de antes: lo que lo resalta, la lleva.
    if (f === "") for (let k = end.length - 1; k >= 0 && end[k] === at; k--) end[k] = at + c.length;
    for (let k = 0; k < f.length; k++) {
      start.push(at);
      end.push(at + c.length);
    }
    folded += f;
    at += c.length;
  }
  return { folded, start, end };
}

/** Lo buscado como lo compara MAE: en NFC, sin los blancos de los lados y plegado. */
export function foldQuery(query: string): string {
  return foldWithMap(query.normalize("NFC").trim()).folded;
}

/**
 * Lo que se resalta de lo buscado: cada frase entre comillas, entera, y cada palabra suelta,
 * plegadas; sin las #etiquetas (una etiqueta no es texto de la página). Sin repetidos.
 */
export function queryTerms(query: string): string[] {
  const out = new Set<string>();
  const rest = query.replace(/"([^"]*)"/g, (_m, phrase: string) => {
    const f = foldQuery(phrase.replace(/\s+/g, " "));
    if (f !== "") out.add(f);
    return " ";
  });
  for (const w of rest.split(/\s+/)) {
    if (w === "" || w.startsWith("#")) continue;
    const f = foldQuery(w.replace(/"/g, ""));
    if (f !== "") out.add(f);
  }
  return [...out];
}

/** Cuántos caracteres tiene lo buscado (sin los blancos de los lados): para el mínimo. */
export function queryLength(query: string): number {
  // Puntos de código, como cuenta MAE (los `char` de Rust).
  return Array.from(query.trim()).length;
}

/**
 * `text` en trozos, con cada aparición de cada palabra o frase de `query` (queryTerms, plegadas como en
 * MAE) resaltada. Dos apariciones que se tocan o se pisan son un solo resaltado. Sin nada que buscar,
 * un trozo.
 */
export function highlightPieces(text: string, query: string): Piece[] {
  return markedPieces(text.normalize("NFC"), queryTerms(query), []);
}

/** `t` (ya en NFC) en trozos, con `terms` y los tramos de `extra` (en unidades de `t`) resaltados. */
function markedPieces(t: string, terms: readonly string[], extra: [number, number][]): Piece[] {
  if (t === "") return [];
  if (terms.length === 0 && extra.length === 0) return [{ text: t, mark: false }];
  const { folded, start, end } = foldWithMap(t);
  const found: [number, number][] = extra.filter(([a, b]) => a < b);
  for (const needle of terms)
    for (let i = folded.indexOf(needle); i !== -1; i = folded.indexOf(needle, i + needle.length))
      found.push([start[i] ?? 0, end[i + needle.length - 1] ?? t.length]);
  found.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const ranges: [number, number][] = [];
  for (const [a, b] of found) {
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
 * El trozo de un resultado, en trozos resaltados. De un demonio con la búsqueda por palabras
 * (`highlight` en la respuesta), el trozo tal cual lo da MAE, ya alrededor de lo buscado: su resaltado
 * marcado, y las demás palabras buscadas que salgan en el resto también. De uno de antes, snippetPieces.
 */
export function hitSnippetPieces(hit: SearchHit, query: string): Piece[] {
  if (hit.highlight === undefined) return snippetPieces(hit.excerpt, query);
  if (hit.highlight === null) return highlightPieces(hit.excerpt, query);
  const { before, match, after } = hit.highlight;
  const t = hit.excerpt;
  // El tramo de MAE, junto con las palabras buscadas, sobre el trozo entero (una frase puede cruzarlo).
  if (t === t.normalize("NFC"))
    return markedPieces(t, queryTerms(query), [[before.length, before.length + match.length]]);
  return [
    ...highlightPieces(before, query),
    { text: match, mark: true },
    ...highlightPieces(after, query),
  ].reduce<Piece[]>((out, p) => {
    const last = out.at(-1);
    if (p.text === "") return out;
    if (last && last.mark === p.mark) last.text += p.text;
    else out.push({ ...p });
    return out;
  }, []);
}

/**
 * El trozo de un demonio de antes de la búsqueda por palabras (el principio del cuerpo, en crudo), en
 * trozos resaltados: si lo buscado aparece lejos del principio, desde un poco antes (SNIPPET_LEAD), por
 * un blanco, con «…» delante.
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
  | {
      kind: "results";
      query: string;
      answer: SearchAnswer;
      /** La página siguiente («más»): en camino, o falló (lo de antes se queda). */
      more?: "loading" | "failed";
    }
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
  /** kb/query.search con lo buscado; `offset`, solo para la página siguiente (la primera no lo manda). */
  read: (query: string, offset?: number) => Promise<unknown>;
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

  /**
   * La página siguiente de lo que está a la vista, si MAE dijo que la hay: sus resultados van
   * detrás de los que ya están (sin repetir ninguno), y la cuenta y el tope son los de la última
   * respuesta. Si se escribe otra cosa mientras llega, se tira. Si falla, lo de antes se queda.
   */
  more(): void {
    const c = this.current;
    if (c.kind !== "results" || c.answer.nextOffset === null || c.more === "loading") return;
    const mine = this.seq;
    const { query, answer: before } = c;
    this.set({ kind: "results", query, answer: before, more: "loading" });
    let read: Promise<unknown>;
    try {
      read = this.o.read(query, before.nextOffset ?? 0);
    } catch (e) {
      read = Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
    read.then(
      (r) => {
        if (mine !== this.seq) return;
        const next = parseSearchAnswer(r);
        if (next === undefined || next.published !== before.published) {
          this.set({ kind: "results", query, answer: before, more: "failed" });
          return;
        }
        const seen = new Set(before.hits.map((h) => h.id));
        const answer = {
          ...next,
          hits: [...before.hits, ...next.hits.filter((h) => !seen.has(h.id))],
        };
        // Una página que no avanza no da otra: «más» no se queda pidiendo lo mismo.
        if (answer.nextOffset !== null && answer.nextOffset <= (before.nextOffset ?? 0))
          answer.nextOffset = null;
        this.shown = answer;
        this.set({ kind: "results", query, answer });
      },
      () => {
        if (mine !== this.seq) return;
        this.set({ kind: "results", query, answer: before, more: "failed" });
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
  /** El resultado que se abre (su índice) y si en otra pestaña. */
  follow?: { index: number; newTab: boolean };
}

/** Las teclas modificadoras que acompañan a una tecla (las de un KeyboardEvent). */
export interface KeyModifiers {
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

const NO_MODIFIERS: KeyModifiers = {
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
};

/**
 * Una tecla en el buscador con `count` resultados a la vista. ↓ ↑ eligen, dando la vuelta; Intro abre
 * el elegido y cierra el panel. Ctrl/⌘+Intro o Mayús+Intro lo abren en otra pestaña y el panel se
 * queda abierto con el elegido, para abrir varios seguidos (como Ctrl+clic); con Alt, es Intro a
 * secas. Intro sin elegido (con o sin modificadoras) no es del panel: lo cierra y sigue al buscador,
 * que abre la primera página del explorador (como antes del panel). Esc cierra el panel (y no sigue:
 * el cajón se queda).
 */
export function searchKey(
  s: KeyState,
  key: string,
  count: number,
  mods: KeyModifiers = NO_MODIFIERS,
): KeyOutcome {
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
    case "Enter": {
      if (!s.open || s.active < 0 || s.active >= count)
        return { state: { open: false, active: -1 }, handled: false };
      const newTab = (mods.ctrlKey || mods.metaKey || mods.shiftKey) && !mods.altKey;
      const follow = { index: s.active, newTab };
      if (newTab) return { state: s, handled: true, follow };
      return { state: { open: false, active: -1 }, handled: true, follow };
    }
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

/**
 * Si un clic en un resultado cierra el panel: solo el clic a secas con el botón principal, que sigue
 * el enrutador. Con Ctrl, ⌘ o Mayús, o con otro botón, el navegador abre el enlace en otra pestaña o
 * ventana y el panel se queda, como con Ctrl+Intro.
 */
export function closesOnClick(e: {
  button: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}): boolean {
  return e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey;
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
  // Que nadie llegue a la negativa del servidor por escribir o pegar de más.
  m.input.setAttribute("maxlength", String(SEARCH_MAX_CHARS));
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
  // «Más»: solo si MAE dijo que hay otra página; un botón, al final de la lista.
  const moreButton = doc.createElement("button");
  moreButton.type = "button";
  moreButton.className = "buscar-mas";
  moreButton.textContent = t.more;
  moreButton.hidden = true;
  panel.append(status, list, moreButton, hint);
  m.anchor.after(panel);

  let keys: KeyState = { open: false, active: -1 };
  /** Si lo último pintado era «cargando más». */
  let loadingMore = false;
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
      if (h.revision?.docCode != null) {
        const code = doc.createElement("span");
        code.className = "buscar-codigo";
        code.textContent = t.revisionTag(h.revision.docCode, h.revision.rev);
        a.append(code);
      }
      const title = doc.createElement("span");
      title.className = "buscar-titulo";
      renderPieces(title, highlightPieces(h.title, query));
      a.append(title);
      const pieces = hitSnippetPieces(h, query);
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
    read: (query, offset) =>
      m.read("kb/query.search", offset === undefined ? { query } : { query, offset }),
    onState: (s) => {
      panel.dataset["estado"] = s.kind;
      // La respuesta que sigue a «cargando más» es la página siguiente: lo elegido se queda.
      const wasLoading = loadingMore;
      loadingMore = s.kind === "results" && s.more === "loading";
      switch (s.kind) {
        case "closed":
          list.replaceChildren();
          links = [];
          moreButton.hidden = true;
          show(false);
          return;
        case "searching":
          status.textContent = t.searching;
          moreButton.hidden = true;
          // Lo de antes se queda a la vista mientras llega lo nuevo (no parpadea).
          if (s.previous === undefined) {
            list.replaceChildren();
            links = [];
          }
          break;
        case "results": {
          const { answer } = s;
          const shown = answer.hits.length;
          const said = [
            shown === 0
              ? t.noResults
              : answer.matched !== null && answer.matched > shown
                ? t.foundOf(shown, answer.matched)
                : t.found(shown),
          ];
          if (answer.published) said.unshift(t.publishedView);
          if (answer.truncated) said.push(t.truncated(answer.scanned, answer.total));
          if (answer.unavailable > 0) said.push(t.unavailable(answer.unavailable));
          if (s.more === "failed") said.push(t.moreFailed);
          status.textContent = said.join(" · ");
          const before = links.length;
          const moreHadFocus = doc.activeElement === moreButton;
          // Con la página siguiente, lo elegido se queda; con otra búsqueda, nada elegido.
          if (s.more === undefined && !wasLoading) keys = { ...keys, active: -1 };
          if (s.more !== "loading") paintList(answer, s.query);
          moreButton.hidden = answer.nextOffset === null;
          moreButton.disabled = s.more === "loading";
          moreButton.textContent = s.more === "loading" ? t.moreLoading : t.more;
          // Quien pidió más con el botón sigue en el primero de los nuevos (el botón puede irse).
          if (moreHadFocus && s.more === undefined && links.length > before) links[before]?.focus();
          paintActive();
          break;
        }
        case "failed":
          status.textContent = s.message;
          list.replaceChildren();
          links = [];
          moreButton.hidden = true;
          break;
      }
      if (doc.activeElement === m.input || m.input.matches(":focus-within")) show(true);
    },
  });

  const ac = new AbortController();
  const opts = { signal: ac.signal };
  moreButton.addEventListener(
    "click",
    () => {
      searcher.more();
    },
    opts,
  );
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
      const out = searchKey(keys, e.key, links.length, e);
      keys = out.state;
      if (out.handled) e.preventDefault();
      if (!keys.open) show(false);
      if (out.follow !== undefined) {
        const a = links[out.follow.index];
        // En otra pestaña, como los enlaces de fuera de la vista previa; el panel se queda.
        if (a && out.follow.newTab) win.open(a.href, "_blank", "noopener,noreferrer");
        else if (a) m.go(a.href);
        if (!out.follow.newTab) return;
      }
      paintActive();
    },
    opts,
  );
  // Un clic a secas en un resultado lo sigue el enrutador (es un enlace) y el panel se cierra; con una
  // modificadora lo abre el navegador en otra pestaña y el panel se queda (closesOnClick). El botón
  // central no da «click» sino «auxclick», así que tampoco llega aquí: el panel se queda.
  panel.addEventListener(
    "click",
    (e) => {
      if (e.target instanceof Element && e.target.closest("a[href]") && closesOnClick(e)) close();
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
