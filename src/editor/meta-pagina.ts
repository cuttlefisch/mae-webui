// SPDX-License-Identifier: GPL-3.0-or-later
// Lo de una página bajo su título, como en el sitio: una línea discreta con las fechas (creada y
// modificada), las propiedades clave de la página (el estado primero) con sus etiquetas, y «Copiar
// enlace». Va en el #meta-pagina de la plantilla t-nodo; lo monta vista-nodo.ts con el nodo abierto.
//
// De dónde sale cada cosa:
// - La fecha, la del documento si la tiene (su propiedad ACTUALIZADO, AAAA-MM-DD, como la lee el sitio:
//   quartz-org actualizado.ts); si no, las de MAE, de kb/query.get por la sesión del SharedWorker (sus
//   created_at y modified_at, RFC 3339 o null; en MAE, kb_query_node_fields.rs). En una KB sembrada,
//   las de MAE son las de la siembra, no las del documento. El índice no las tiene, y kb/query.list no es una lectura
//   de la pestaña. Si la respuesta no las trae (una KB cifrada, una lectura que falla), no se dice
//   nada: nunca una fecha inventada.
// - Las propiedades y las etiquetas, del documento del nodo que el editor ya tiene abierto (las mismas
//   que la columna derecha: propiedades.ts y fichas.ts), con lo de esta pestaña aún sin escribir.
// - El enlace, la dirección estable de la página en el editor (rutas.ts), con el editor de la consulta
//   si lo hay. No se guarda nada.
//
// Todo con createElement y textContent (Trusted Types: confianza.ts).
import type { Propiedad } from "./campos.ts";
import type { Fichas } from "./fichas.ts";
import { uiLanguage, type Language } from "./idioma.ts";
import { leerParametros } from "./parametros.ts";
import type { NodoEnPestana } from "./pestana.ts";
import { PREFIJO, rutaDe } from "./rutas.ts";
import { META_TEXT, type MetaText } from "./textos-meta.ts";

// ---------------------------------------------------------------- lo puro

/** Which properties the line under the title shows, and how many. */
export interface KeyPropertiesConfig {
  /** Shown first, in this order, when the page has them (any case). */
  first: readonly string[];
  /** Never shown here (any case): identifiers and MAE's bookkeeping, not something a reader needs. */
  hidden: readonly string[];
  /** At most this many, the first ones included. */
  max: number;
}

/**
 * The default: the state first (ESTADO in the KBs written in Spanish, STATUS in English), then the
 * rest in the order the file writes them, four at most, like the site's note-properties block.
 */
export const KEY_PROPERTIES: KeyPropertiesConfig = {
  first: ["ESTADO", "STATUS"],
  hidden: ["ID", "CUSTOM_ID", "KIND", "ROAM_ALIASES", "ROAM_REFS"],
  max: 4,
};

/**
 * The properties to show under the title, from the page's own (in file order): the `first` ones in
 * their order, then the others as written; never MAE's, a hidden key or an empty value; `max` at most.
 */
export function pickProperties(
  props: readonly Propiedad[],
  config: KeyPropertiesConfig = KEY_PROPERTIES,
): Propiedad[] {
  const hidden = new Set(config.hidden.map((k) => k.toUpperCase()));
  const candidates = props.filter(
    (p) => !p.deMae && p.valor.trim() !== "" && !hidden.has(p.clave.toUpperCase()),
  );
  const chosen: Propiedad[] = [];
  for (const key of config.first) {
    const p = candidates.find((c) => c.clave.toUpperCase() === key.toUpperCase());
    if (p !== undefined && !chosen.includes(p)) chosen.push(p);
  }
  for (const p of candidates) if (!chosen.includes(p)) chosen.push(p);
  return chosen.slice(0, Math.max(0, config.max));
}

/** A property's key as a reader sees it: «ESTADO» as «Estado», «FECHA_REVISION» as «Fecha revision». */
export function propertyLabel(key: string): string {
  const spaced = key.replace(/[_-]+/g, " ").trim();
  if (spaced === "") return key;
  const cased = spaced === spaced.toUpperCase() ? spaced.toLowerCase() : spaced;
  return cased.charAt(0).toUpperCase() + cased.slice(1);
}

/** A property's value as text: an org link shows its description (or its target), not its brackets. */
export function plainValue(value: string): string {
  // Sin «[» dentro de las clases: un «[[» sin cerrar no se recorre otra vez desde cada «[» (lineal);
  // y un valor de propiedad, cortado: bajo el título se enseñan unos pocos caracteres.
  return value
    .slice(0, MAX_VALUE_CHARS)
    .replace(/\[\[([^\][]*)\]\[([^\][]*)\]\]/g, "$2")
    .replace(/\[\[([^\][]*)\]\]/g, "$1")
    .trim();
}

/** How much of a property's value is read for the line under the title. */
export const MAX_VALUE_CHARS = 1_000;

/** The two dates MAE gives for a node (RFC 3339), or null when it doesn't give one. */
export interface PageDates {
  created: string | null;
  modified: string | null;
}

const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/i;

const dateOrNull = (v: unknown): string | null =>
  typeof v === "string" && RFC3339.test(v) && Number.isFinite(Date.parse(v)) ? v : null;

/** The dates in a kb/query.get answer: created_at and modified_at, each only if it is a real date. */
export function datesFrom(answer: unknown): PageDates {
  if (typeof answer !== "object" || answer === null) return { created: null, modified: null };
  const a = answer as Record<string, unknown>;
  return { created: dateOrNull(a["created_at"]), modified: dateOrNull(a["modified_at"]) };
}

/** A date, as the interface language writes it («24 nov 2026», «Nov 24, 2026»); null if it isn't one. */
export function formatDate(iso: string, lang: Language, timeZone?: string): string | null {
  const ms = dateOrNull(iso) === null ? Number.NaN : Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Intl.DateTimeFormat(lang, {
    day: "numeric",
    month: "short",
    year: "numeric",
    ...(timeZone === undefined ? {} : { timeZone }),
  }).format(new Date(ms));
}

/** One date of the line: its label, its machine form (for <time>) and its text. */
export interface DateEntry {
  label: string;
  iso: string;
  text: string;
}

/**
 * The dates under the title: created, then modified; modified only when it falls on another day than
 * created (the same day twice says nothing more). None when MAE gave none.
 */
export function dateLine(
  d: PageDates,
  lang: Language,
  t: MetaText,
  timeZone?: string,
): DateEntry[] {
  const out: DateEntry[] = [];
  const created = d.created === null ? null : formatDate(d.created, lang, timeZone);
  if (d.created !== null && created !== null)
    out.push({ label: t.created, iso: d.created, text: created });
  const modified = d.modified === null ? null : formatDate(d.modified, lang, timeZone);
  if (d.modified !== null && modified !== null && modified !== created)
    out.push({ label: t.modified, iso: d.modified, text: modified });
  return out;
}

/**
 * The keys of the page's own date, as the docs site reads it (quartz-org actualizado.ts: the file's
 * ACTUALIZADO; UPDATED for a KB written in English).
 */
export const UPDATED_KEYS: readonly string[] = ["ACTUALIZADO", "UPDATED"];

const STRICT_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * The page's own date: the first ACTUALIZADO (or UPDATED) whose value is exactly a calendar day,
 * YYYY-MM-DD and nothing around it, as the site takes it; null otherwise (then MAE's dates are said).
 */
export function updatedFrom(props: readonly Propiedad[]): string | null {
  for (const key of UPDATED_KEYS) {
    const p = props.find((x) => x.clave.toUpperCase() === key);
    if (p === undefined) continue;
    const m = STRICT_DAY.exec(p.valor);
    if (!m) continue;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const day = new Date(Date.UTC(y, mo - 1, d));
    if (
      y < 1 ||
      day.getUTCFullYear() !== y ||
      day.getUTCMonth() !== mo - 1 ||
      day.getUTCDate() !== d
    )
      continue;
    return p.valor;
  }
  return null;
}

/**
 * The date line with the page's own date: when it has one, that date only («Updated …», the same day
 * whatever the time zone), as on the site; MAE's created and modified are when the node entered or
 * changed in MAE (a seeded KB: the seeding), not when the document did. Without it, MAE's dates.
 */
export function dateLineWith(
  updated: string | null,
  d: PageDates,
  lang: Language,
  t: MetaText,
  timeZone?: string,
): DateEntry[] {
  if (updated === null) return dateLine(d, lang, t, timeZone);
  const text = formatDate(`${updated}T00:00:00Z`, lang, "UTC");
  return text === null ? [] : [{ label: t.updated, iso: updated, text }];
}

/** The query every link between views carries: `?editor=…` if the URL has it, otherwise nothing. */
const viewQuery = (kb: string, search: string): string => leerParametros(kb, search).consulta;

const withQuery = (path: string, query: string): string => {
  const q = query.startsWith("?") ? query.slice(1) : query;
  return q === "" ? path : `${path}?${q}`;
};

/**
 * The pages of a tag: the KB's index with `?etiqueta=<tag>` (encodeURIComponent), keeping the current
 * page's other query parameters (`editor=` and any other) except `modo`. An `etiqueta` already there
 * is replaced in its place.
 */
export function tagHref(kb: string, tag: string, currentSearch: string): string {
  const parts: string[] = [];
  let placed = false;
  for (const [k, v] of new URLSearchParams(currentSearch)) {
    if (k === "modo") continue;
    if (k === "etiqueta") {
      if (!placed) parts.push(`etiqueta=${encodeURIComponent(tag)}`);
      placed = true;
      continue;
    }
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
  }
  if (!placed) parts.push(`etiqueta=${encodeURIComponent(tag)}`);
  return `${PREFIJO}${kb}/?${parts.join("&")}`;
}

/**
 * This page's stable address in the editor: the origin, its route (rutas.ts) and `?editor=…` when the
 * URL has it (nothing else from the query).
 */
export function pageAddress(origin: string, kb: string, node: string, search: string): string {
  return `${origin}${withQuery(rutaDe({ vista: "nodo", kb, nodo: node }), viewQuery(kb, search))}`;
}

/** How long «Copied» stays on the button. */
export const COPIED_MS = 2000;

/** What copying needs: the clipboard API (if any) and the old copy command over a selection. */
export interface CopyEnv {
  clipboard?: { writeText(text: string): Promise<void> } | undefined;
  /** Selects `text` somewhere and runs the copy command; whether it copied. */
  copySelected(text: string): boolean;
}

/** Copies `text`: by the clipboard API, and if it is missing or refuses, by the copy command. */
export async function copyText(text: string, env: CopyEnv): Promise<boolean> {
  if (env.clipboard !== undefined) {
    try {
      await env.clipboard.writeText(text);
      return true;
    } catch {
      // Sin permiso o sin foco: el otro camino.
    }
  }
  try {
    return env.copySelected(text);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- el DOM

export interface MetaDeps {
  kb: string;
  /** A read through the tab's session (ClientePestana.leer). */
  read(method: string, params: Record<string, unknown>): Promise<unknown>;
  language?: Language;
  config?: KeyPropertiesConfig;
  /** Where the page is (location): its origin and its query. */
  where?: { origin: string; search: string };
}

/** El documento con la orden de copiar (vieja, pero la única sin la API del portapapeles). */
interface WithCopyCommand {
  execCommand(command: string): boolean;
}

/**
 * Monta lo de bajo el título en `root` (#meta-pagina) para el nodo abierto `nodo`. Devuelve cómo
 * pintarlo otra vez (las propiedades y las etiquetas cambian: alCambiarCabecera).
 */
export function montarMetaPagina(root: HTMLElement, nodo: NodoEnPestana, d: MetaDeps): Fichas {
  const doc = root.ownerDocument;
  const lang = d.language ?? uiLanguage();
  const t = META_TEXT[lang];
  const where = d.where ?? { origin: location.origin, search: location.search };
  root.lang = lang;
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", t.regionLabel);

  // La primera línea: las fechas y, al final, «Copiar enlace».
  const line = doc.createElement("div");
  line.className = "meta-linea";
  const dates = doc.createElement("p");
  dates.className = "meta-fechas";
  dates.hidden = true;
  const copy = doc.createElement("wa-button");
  copy.id = "copiar-enlace";
  copy.setAttribute("size", "small");
  copy.setAttribute("appearance", "outlined");
  copy.setAttribute("aria-label", t.copyLinkLabel);
  copy.textContent = t.copyLink;
  const said = doc.createElement("span");
  said.className = "oculto-visual";
  said.setAttribute("role", "status");
  line.append(dates, copy, said);

  // La segunda: las propiedades clave y las etiquetas.
  const props = doc.createElement("p");
  props.className = "meta-propiedades";
  const tags = doc.createElement("ul");
  tags.className = "meta-etiquetas";
  tags.setAttribute("aria-label", t.tagsLabel);
  const second = doc.createElement("div");
  second.className = "meta-segunda";
  second.append(props, tags);

  // Sin portapapeles ni orden de copiar: el enlace, seleccionado, para copiarlo a mano.
  const byHand = doc.createElement("p");
  byHand.className = "meta-a-mano";
  byHand.hidden = true;
  root.replaceChildren(line, second, byHand);

  // Las fechas de MAE, cuando llegan (una lectura al abrir); la del documento, de sus propiedades.
  let maeDates: PageDates = { created: null, modified: null };
  const paint = () => {
    const all = nodo.propiedades();
    const updated = updatedFrom(all);
    // La fecha propia va en la línea de las fechas: no se repite entre las propiedades.
    const shown = pickProperties(
      updated === null ? all : all.filter((p) => !UPDATED_KEYS.includes(p.clave.toUpperCase())),
      d.config,
    );
    props.replaceChildren(
      ...shown.map((p) => {
        const span = doc.createElement("span");
        span.className = "meta-propiedad";
        span.dataset["clave"] = p.clave;
        const value = doc.createElement("em");
        // Aislado (bdi): un valor de derecha a izquierda no descoloca lo de al lado.
        const bdi = doc.createElement("bdi");
        bdi.textContent = plainValue(p.valor);
        value.append(bdi);
        span.append(`${propertyLabel(p.clave)}: `, value);
        return span;
      }),
    );
    props.hidden = shown.length === 0;
    const list = nodo.conjunto("etiquetas");
    tags.replaceChildren(
      ...list.map((tag) => {
        const li = doc.createElement("li");
        const a = doc.createElement("a");
        a.className = "meta-etiqueta";
        a.href = tagHref(d.kb, tag, where.search);
        a.title = t.tagTitle(tag);
        a.textContent = tag;
        li.append(a);
        return li;
      }),
    );
    tags.hidden = list.length === 0;
    second.hidden = props.hidden && tags.hidden;
    paintDates(updated);
  };

  function paintDates(updated: string | null): void {
    const entries = dateLineWith(updated, maeDates, lang, t);
    dates.replaceChildren(
      ...entries.map((e) => {
        const span = doc.createElement("span");
        span.className = "meta-fecha";
        const time = doc.createElement("time");
        time.dateTime = e.iso;
        time.textContent = e.text;
        span.append(`${e.label} `, time);
        return span;
      }),
    );
    dates.hidden = entries.length === 0;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const copySelected = (text: string): boolean => {
    const area = doc.createElement("textarea");
    area.className = "meta-copia";
    area.value = text;
    area.readOnly = true;
    doc.body.append(area);
    try {
      area.select();
      return (doc as unknown as WithCopyCommand).execCommand("copy");
    } finally {
      area.remove();
      copy.focus();
    }
  };
  copy.addEventListener("click", () => {
    const address = pageAddress(where.origin, d.kb, nodo.id, where.search);
    void copyText(address, { clipboard: navigator.clipboard, copySelected }).then((ok) => {
      if (timer !== undefined) clearTimeout(timer);
      if (ok) {
        byHand.hidden = true;
        copy.textContent = t.copied;
        said.textContent = t.copied;
        timer = setTimeout(() => {
          timer = undefined;
          copy.textContent = t.copyLink;
          said.textContent = "";
        }, COPIED_MS);
        return;
      }
      // No se pudo: el enlace en un campo, seleccionado, y lo que hay que hacer.
      const field = doc.createElement("input");
      field.type = "text";
      field.readOnly = true;
      field.value = address;
      field.setAttribute("aria-label", t.addressLabel);
      const help = doc.createElement("span");
      help.textContent = t.copyByHand;
      byHand.replaceChildren(field, help);
      byHand.hidden = false;
      field.focus();
      field.select();
    });
  });

  paint();
  // Las fechas: una lectura al abrir (el nodo ya está abierto: hay sesión). Si falla, nada.
  d.read("kb/query.get", { node_id: nodo.id }).then(
    (answer) => {
      maeDates = datesFrom(answer);
      paintDates(updatedFrom(nodo.propiedades()));
    },
    () => undefined,
  );
  return { pintar: paint };
}
