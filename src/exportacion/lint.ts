// SPDX-License-Identifier: GPL-3.0-or-later
// La revisión previa a exportar un documento a PDF: reglas genéricas, funciones puras sobre el texto
// org de una revisión congelada. Un hallazgo de nivel "fail" impide el PDF; cada hallazgo se muestra
// al autor con su línea. Sin interfaz, sin red, sin dependencias: el org se lee por líneas.
//
// Qué se exporta: no cuentan
// las líneas de comentario `# …`, los bloques `#+begin_comment`, los subárboles con la etiqueta
// `:noexport:` ni los cajones de propiedades. De las palabras clave solo `#+title:` y `#+caption:`
// llegan al PDF.
//
// Los datos propios de una organización (patrón de código, catálogo, personas, leyes, palabras
// retiradas, siglas) no están aquí: llegan en `CompanyLintData`, que este módulo solo tipa.

export type Level = "fail" | "warn";

export type Finding = {
  rule: string;
  level: Level;
  /** Línea del texto org, desde 1. */
  line: number;
  /** El fragmento que motiva el hallazgo. */
  text: string;
  /** Por qué, para el autor: un código y sus datos; las palabras, del catálogo de la interfaz. */
  reason: Reason;
};

/**
 * Por qué de cada hallazgo, sin palabras: la interfaz lo dice en su idioma (textos-revision.ts,
 * preExport.reason). Lo que lleva cada uno es lo que el texto necesita.
 */
export type Reason =
  | { code: "broken-link"; target: string }
  | { code: "missing-attachment"; target: string }
  | { code: "placeholder"; blocks: boolean }
  | { code: "unexplained-acronym"; token: string }
  | { code: "code-block-no-language" }
  | { code: "code-block-unknown-language"; language: string }
  | { code: "line-cap"; length: number; max: number }
  | { code: "block-cap"; length: number; max: number }
  | { code: "title-colon" }
  | { code: "stale-link-text"; title: string }
  | { code: "reference-not-by-code"; docCode: string };

/** Un documento del catálogo de la organización. */
export type CatalogueEntry = { code: string; title: string; state?: string };

/** Una ley que se cita por artículo: `pattern` la reconoce; el extracto registrado se enlaza con `extractLinkPrefix`. */
export type LawEntry = { pattern: RegExp; extractLinkPrefix: string };

/**
 * Cómo se escriben los códigos de documento de una organización: «PREFIJO-TIPO-NÚMERO», con guion o
 * raya entre las partes. Sirve para *comparar* códigos (el número como entero: «X-A-01» y «X-A-1» son
 * el mismo); lo que se muestra no se toca, y ninguna regla pide una forma concreta.
 */
export type CodeScheme = { prefix: string; types: readonly string[] };

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Los códigos que hay en `text`, en su forma de comparar («PREFIJO-TIPO-n», el número sin ceros). */
export function codesIn(text: string, scheme: CodeScheme): string[] {
  if (scheme.types.length === 0) return [];
  const types = scheme.types.map(escapeRe).join("|");
  const re = new RegExp(
    `(?<![\\p{L}\\p{N}])${escapeRe(scheme.prefix)}[-–](${types})[-–](\\d+)(?![\\p{L}\\p{N}])`,
    "gu",
  );
  return [...text.matchAll(re)].map(
    (m) => `${scheme.prefix}-${m[1] ?? ""}-${String(Number(m[2]))}`,
  );
}

/**
 * Los datos de las reglas propias de una organización. Las reglas genéricas no los usan, salvo
 * donde se dice (`codeByNode` en `referenceNotByCode` y en `staleLinkText`). Sin valores aquí:
 * se leen de la configuración.
 */
export type CompanyLintData = {
  /** Reconoce un código de documento en un texto. */
  codePattern: RegExp;
  /** Para comparar códigos sin que importen los ceros a la izquierda ni el guion o la raya. */
  codeScheme?: CodeScheme;
  /** Id de nodo → código de documento, para los nodos que lo tienen. */
  codeByNode: ReadonlyMap<string, string>;
  catalogue: readonly CatalogueEntry[];
  people: readonly string[];
  laws: readonly LawEntry[];
  /** Palabras que una decisión retiró. */
  retiredWords: readonly string[];
  /** Sigla → sus expansiones admitidas. */
  abbreviations: ReadonlyMap<string, readonly string[]>;
};

export type LintContext = {
  /** "official": una revisión que se firma; "draft": un borrador. */
  profile: "official" | "draft";
  /** Id de cada nodo conocido → su título actual. */
  nodes: ReadonlyMap<string, string>;
  /** Nombres de los adjuntos presentes. */
  attachments: ReadonlySet<string>;
  /** Sigla → su expansión. Sin glosario no se revisan las siglas. */
  glossary?: ReadonlyMap<string, string>;
  /**
   * Los lenguajes que el visor colorea (los del renderizador; este módulo no tiene copia: es
   * configuración del despliegue). Sin la lista, solo se pide que el bloque diga su lenguaje.
   */
  highlightedLanguages?: readonly string[];
  /** Los que el visor dibuja en vez de mostrarlos como código (p. ej. grafos): no se miden. */
  drawnLanguages?: readonly string[];
  company?: CompanyLintData;
};

/**
 * Tope de una línea de código, en unidades UTF-16 (lo que cuenta `String.length`: un emoji vale 2).
 * Es el del renderizador: pasado el tope, el visor muestra el bloque sin colorear. Si el renderizador
 * lo cambia, cambia aquí (la prueba fija el límite exacto).
 */
export const MAX_CODE_LINE = 500;

/** Tope de un bloque de código entero: sus líneas unidas por saltos de línea, en unidades UTF-16. El del renderizador. */
export const MAX_CODE_BLOCK = 32_768;

// ---------------------------------------------------------------------------------------------
// Lectura por líneas

type Kind =
  | "text"
  | "heading"
  | "keyword"
  | "code" // contenido de #+begin_src
  | "literal" // contenido de #+begin_example / #+begin_export
  | "comment" // línea `# …`
  | "commentblock" // contenido de #+begin_comment
  | "drawer"
  | "blockmark"; // #+begin_… / #+end_…

export type Line = {
  /** Desde 1. */
  n: number;
  text: string;
  kind: Kind;
  /** Si llega al PDF: fuera de comentarios, cajones y subárboles :noexport:. */
  exported: boolean;
  keyword?: { name: string; value: string };
  /** En un `#+begin_src`: su lenguaje en minúsculas ("" si no lo dice). */
  lang?: string;
  /** En el contenido de un bloque src, la línea de su `#+begin_src`. */
  blockStart?: number;
};

const COMMENT = /^\s*#(\s|$)/;
const KEYWORD = /^\s*#\+([A-Za-z_]+):[ \t]*(.*)$/;
const BEGIN = /^\s*#\+begin_([A-Za-z]+)\b[ \t]*(\S*)/i;
const HEADING = /^(\*+)\s+(.*)$/;
const NOEXPORT_TAG = /\s:(?:[^\s:]+:)*noexport:(?:[^\s:]+:)*\s*$/;

export function parse(source: string): Line[] {
  const out: Line[] = [];
  let block: { name: string; start: number } | null = null;
  let drawer = false;
  let noexportLevel: number | null = null;
  const rows = source.split("\n");
  for (const [i, raw] of rows.entries()) {
    const text = raw.replace(/\r$/, "");
    const n = i + 1;
    const live = () => noexportLevel === null;
    if (block) {
      const end = new RegExp(String.raw`^\s*#\+end_${block.name}\b`, "i");
      if (end.test(text)) {
        out.push({ n, text, kind: "blockmark", exported: false });
        block = null;
        continue;
      }
      if (block.name === "comment") {
        out.push({ n, text, kind: "commentblock", exported: false });
      } else if (block.name === "src") {
        out.push({ n, text, kind: "code", exported: live(), blockStart: block.start });
      } else {
        out.push({ n, text, kind: "literal", exported: live(), blockStart: block.start });
      }
      continue;
    }
    if (drawer) {
      out.push({ n, text, kind: "drawer", exported: false });
      if (text.trim().toUpperCase() === ":END:") drawer = false;
      continue;
    }
    if (text.trim().toUpperCase() === ":PROPERTIES:") {
      drawer = true;
      out.push({ n, text, kind: "drawer", exported: false });
      continue;
    }
    const h = HEADING.exec(text);
    if (h) {
      const level = (h[1] ?? "").length;
      if (noexportLevel !== null && level <= noexportLevel) noexportLevel = null;
      if (noexportLevel === null && NOEXPORT_TAG.test(" " + (h[2] ?? ""))) noexportLevel = level;
      out.push({ n, text, kind: "heading", exported: live() });
      continue;
    }
    if (COMMENT.test(text)) {
      out.push({ n, text, kind: "comment", exported: false });
      continue;
    }
    const b = BEGIN.exec(text);
    if (b) {
      const name = (b[1] ?? "").toLowerCase();
      if (name === "src" || name === "example" || name === "export" || name === "comment") {
        block = { name, start: n };
      }
      const line: Line = { n, text, kind: "blockmark", exported: live() };
      if (name === "src") line.lang = (b[2] ?? "").toLowerCase();
      out.push(line);
      continue;
    }
    const k = KEYWORD.exec(text);
    if (k) {
      out.push({
        n,
        text,
        kind: "keyword",
        exported: live(),
        keyword: { name: (k[1] ?? "").toLowerCase(), value: (k[2] ?? "").trim() },
      });
      continue;
    }
    out.push({ n, text, kind: "text", exported: live() });
  }
  return out;
}

/**
 * Las palabras clave que se imprimen: su valor es texto que el lector ve (las
 * demás, como options o attr_*, no se imprimen).
 */
export const PRINTED_KEYWORDS: ReadonlySet<string> = new Set(["title", "subtitle", "caption"]);

/** Las líneas de prosa que el lector ve: texto y encabezados exportados, y las palabras clave impresas. */
function prose(lines: readonly Line[]): { n: number; text: string }[] {
  const out: { n: number; text: string }[] = [];
  for (const l of lines) {
    if (!l.exported) continue;
    if (l.kind === "text" || l.kind === "heading") out.push({ n: l.n, text: l.text });
    else if (l.kind === "keyword" && l.keyword && PRINTED_KEYWORDS.has(l.keyword.name)) {
      out.push({ n: l.n, text: l.keyword.value });
    }
  }
  return out;
}

const LINK = /\[\[([^\][]+)\](?:\[([^\]]*)\])?\]/g;

type Link = { n: number; raw: string; kind: string; target: string; desc: string | undefined };

function links(lines: readonly Line[]): Link[] {
  const out: Link[] = [];
  for (const { n, text } of prose(lines)) {
    for (const m of text.matchAll(LINK)) {
      const full = m[1] ?? "";
      const colon = full.indexOf(":");
      if (colon < 0) continue;
      out.push({
        n,
        raw: m[0],
        kind: full.slice(0, colon).toLowerCase(),
        target: full.slice(colon + 1).trim(),
        desc: m[2],
      });
    }
  }
  return out;
}

const clip = (s: string, max = 120) => (s.length > max ? s.slice(0, max - 1) + "…" : s);

/** Minúsculas, sin acentos, solo letras y cifras separadas por un espacio. */
export function normTitle(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/\P{ASCII}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// ---------------------------------------------------------------------------------------------
// Reglas

/** `[[id:X]]` o `[[id:X][texto]]` a un id que no existe: el PDF saldría con un enlace roto. */
export function brokenLink(lines: readonly Line[], ctx: LintContext): Finding[] {
  return links(lines)
    .filter((l) => l.kind === "id" && !ctx.nodes.has(l.target))
    .map((l) => ({
      rule: "broken-link",
      level: "fail",
      line: l.n,
      text: l.raw,
      reason: { code: "broken-link", target: l.target },
    }));
}

/** `[[attachment:nombre]]` a un adjunto que no está: la imagen o el fichero faltaría en el PDF. */
export function missingAttachment(lines: readonly Line[], ctx: LintContext): Finding[] {
  return links(lines)
    .filter((l) => l.kind === "attachment")
    .filter((l) => !ctx.attachments.has(l.target.split("::")[0] ?? ""))
    .map((l) => ({
      rule: "missing-attachment",
      level: "fail",
      line: l.n,
      text: l.raw,
      reason: { code: "missing-attachment", target: l.target },
    }));
}

// `[PALABRA: …]`: un marcador de «falta esto» (TODO, el nombre de quien debe completarlo…). Con `[[`
// delante es un enlace, no un marcador. Cuenta lo que llega al PDF, títulos y pies de figura incluidos.
const PLACEHOLDER = /(?<!\[)\[[A-Z][A-Z0-9_-]+:/;

/** Un marcador `[TODO: …]` que sigue en el texto exportado: fallo en oficial, aviso en borrador. */
export function placeholder(lines: readonly Line[], ctx: LintContext): Finding[] {
  const out: Finding[] = [];
  const level: Level = ctx.profile === "official" ? "fail" : "warn";
  for (const l of lines) {
    if (!l.exported) continue;
    let candidate: string | null = null;
    if (l.kind === "keyword") {
      if (l.keyword && PRINTED_KEYWORDS.has(l.keyword.name)) candidate = l.keyword.value;
    } else if (
      l.kind === "text" ||
      l.kind === "heading" ||
      l.kind === "code" ||
      l.kind === "literal"
    ) {
      candidate = l.text;
    }
    const m = candidate === null ? null : PLACEHOLDER.exec(candidate);
    if (candidate === null || !m) continue;
    out.push({
      rule: "placeholder",
      level,
      line: l.n,
      text: clip(candidate.slice(m.index).trim()),
      reason: { code: "placeholder", blocks: level === "fail" },
    });
  }
  return out;
}

// Una sigla: empieza y acaba en mayúscula o cifra, tiene
// al menos dos mayúsculas y ninguna cifra (con cifra es un código o una versión).
const ACRONYM =
  /(?<![\p{L}\p{N}_.=-])([A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑ0-9-]*[A-Z0-9ÁÉÍÓÚÑ])(?![\p{L}\p{N}_-])/gu;

/**
 * Con glosario, una sigla que el glosario no explica. No se miran el código ni los literales (no son
 * prosa) ni los destinos de los enlaces; sí sus descripciones y las palabras clave que se imprimen
 * (título, subtítulo, leyenda: se imprimen). Cada sigla se señala una vez, en su
 * primera línea.
 */
export function unexplainedAcronym(lines: readonly Line[], ctx: LintContext): Finding[] {
  const glossary = ctx.glossary;
  if (!glossary) return [];
  const out: Finding[] = [];
  const seen = new Set<string>();
  for (const { n, text } of prose(lines)) {
    const visible = text
      .replace(/\[\[[^\][]*\]\[([^\]]*)\]\]/g, "$1")
      .replace(/\[\[[^\][]*\]\]/g, "")
      .replace(/(?<!\[)\[[A-Z][A-Z0-9_-]+:/g, "[");
    for (const m of visible.matchAll(ACRONYM)) {
      const token = m[1] ?? "";
      if (/\d/.test(token) || (token.match(/[A-ZÁÉÍÓÚÑ]/g) ?? []).length < 2) continue;
      if (glossary.has(token) || seen.has(token)) continue;
      seen.add(token);
      out.push({
        rule: "unexplained-acronym",
        level: "fail",
        line: n,
        text: token,
        reason: { code: "unexplained-acronym", token },
      });
    }
  }
  return out;
}

/** Un `#+begin_src` sin lenguaje, o con uno que el visor no colorea (los dibujados se exceptúan). */
export function codeBlockLanguage(lines: readonly Line[], ctx: LintContext): Finding[] {
  const known =
    ctx.highlightedLanguages === undefined
      ? null
      : new Set(
          [...ctx.highlightedLanguages, ...(ctx.drawnLanguages ?? [])].map((x) => x.toLowerCase()),
        );
  const out: Finding[] = [];
  for (const l of lines) {
    if (!l.exported || l.kind !== "blockmark" || l.lang === undefined) continue;
    if (l.lang === "") {
      out.push({
        rule: "code-block-language",
        level: "fail",
        line: l.n,
        text: l.text.trim(),
        reason: { code: "code-block-no-language" },
      });
    } else if (known !== null && !known.has(l.lang)) {
      // Sin distinguir mayúsculas, como MAE (mae_syntax::Grammar::from_name): l.lang ya va en minúsculas.
      out.push({
        rule: "code-block-language",
        level: "fail",
        line: l.n,
        text: l.text.trim(),
        reason: { code: "code-block-unknown-language", language: l.lang },
      });
    }
  }
  return out;
}

/** Una línea de un bloque de código de más de `MAX_CODE_LINE` caracteres: el visor muestra el bloque sin colorear. */
export function lineCap(lines: readonly Line[], ctx: LintContext): Finding[] {
  const drawn = new Set(ctx.drawnLanguages ?? []);
  const langOf = new Map<number, string>();
  for (const l of lines) if (l.lang !== undefined) langOf.set(l.n, l.lang);
  const out: Finding[] = [];
  for (const l of lines) {
    if (!l.exported || l.kind !== "code" || l.text.length <= MAX_CODE_LINE) continue;
    if (drawn.has(langOf.get(l.blockStart ?? 0) ?? "")) continue;
    out.push({
      rule: "line-cap",
      level: "fail",
      line: l.n,
      text: clip(l.text.trim()),
      reason: { code: "line-cap", length: l.text.length, max: MAX_CODE_LINE },
    });
  }
  return out;
}

/** Un bloque de código de más de `MAX_CODE_BLOCK` caracteres (saltos incluidos): el visor lo muestra sin colorear. */
export function blockCap(lines: readonly Line[], ctx: LintContext): Finding[] {
  const drawn = new Set(ctx.drawnLanguages ?? []);
  const langOf = new Map<number, string>();
  for (const l of lines) if (l.lang !== undefined) langOf.set(l.n, l.lang);
  const size = new Map<number, { total: number; count: number }>();
  for (const l of lines) {
    if (!l.exported || l.kind !== "code" || l.blockStart === undefined) continue;
    const b = size.get(l.blockStart) ?? { total: 0, count: 0 };
    b.total += l.text.length;
    b.count += 1;
    size.set(l.blockStart, b);
  }
  const out: Finding[] = [];
  for (const [start, b] of size) {
    const total = b.total + Math.max(0, b.count - 1);
    if (total <= MAX_CODE_BLOCK || drawn.has(langOf.get(start) ?? "")) continue;
    out.push({
      rule: "block-cap",
      level: "fail",
      line: start,
      text: String(total),
      reason: { code: "block-cap", length: total, max: MAX_CODE_BLOCK },
    });
  }
  return out;
}

/** Un `#+title:` con dos puntos: el nombre del fichero del PDF no puede llevarlos y los pierde. */
export function titleColon(lines: readonly Line[], ctx: LintContext): Finding[] {
  const level: Level = ctx.profile === "official" ? "fail" : "warn";
  return lines
    .filter((l) => l.exported && l.keyword?.name === "title" && l.keyword.value.includes(":"))
    .map((l) => ({
      rule: "title-colon",
      level,
      line: l.n,
      text: l.keyword?.value ?? "",
      reason: { code: "title-colon" },
    }));
}

/**
 * Un enlace cuyo texto parece un título (empieza en mayúscula, tres palabras o más, su primera palabra
 * es la del título) pero no es el título actual del destino, ni su arranque: el lector llega a una página
 * bajo un nombre que ya no tiene. Los textos de prosa («su designación») no se tocan. Con datos de
 * organización, «CÓDIGO título» y el código solo también valen.
 */
export function staleLinkText(lines: readonly Line[], ctx: LintContext): Finding[] {
  const out: Finding[] = [];
  for (const l of links(lines)) {
    const desc = l.desc?.trim();
    const title = ctx.nodes.get(l.target);
    if (l.kind !== "id" || !desc || title === undefined) continue;
    const nd = normTitle(desc);
    const nt = normTitle(title);
    const looksLikeTitle =
      /^\p{Lu}/u.test(desc) && nd.split(" ").length >= 3 && nd.split(" ")[0] === nt.split(" ")[0];
    if (!looksLikeTitle) continue;
    const code = ctx.company?.codeByNode.get(l.target);
    const ok = new Set([nt]);
    if (code)
      for (const k of [`${code} ${title}`, `${code} · ${title}`, code]) ok.add(normTitle(k));
    if (ok.has(nd) || nt.startsWith(nd)) continue;
    out.push({
      rule: "stale-link-text",
      level: "warn",
      line: l.n,
      text: l.raw,
      reason: { code: "stale-link-text", title },
    });
  }
  return out;
}

/**
 * Solo en oficial y con datos de organización: un enlace a un documento con código cuyo texto no lleva
 * ese código. En un documento oficial se cita por código, que es lo que no cambia al renombrar.
 */
export function referenceNotByCode(lines: readonly Line[], ctx: LintContext): Finding[] {
  const company = ctx.company;
  if (ctx.profile !== "official" || !company) return [];
  const out: Finding[] = [];
  for (const l of links(lines)) {
    const code = l.kind === "id" ? company.codeByNode.get(l.target) : undefined;
    if (!code) continue;
    const desc = l.desc ?? "";
    const scheme = company.codeScheme;
    if (scheme) {
      const want = codesIn(code, scheme)[0] ?? code;
      if (codesIn(desc, scheme).includes(want)) continue;
    } else if (desc.replaceAll("–", "-").includes(code)) continue;
    out.push({
      rule: "reference-not-by-code",
      level: "fail",
      line: l.n,
      text: l.raw,
      reason: { code: "reference-not-by-code", docCode: code },
    });
  }
  return out;
}

type Rule = (lines: readonly Line[], ctx: LintContext) => Finding[];

export const RULES: readonly Rule[] = [
  brokenLink,
  missingAttachment,
  placeholder,
  unexplainedAcronym,
  codeBlockLanguage,
  lineCap,
  blockCap,
  titleColon,
  staleLinkText,
  referenceNotByCode,
];

/**
 * Todos los hallazgos, ordenados por línea y, a igual línea, por regla (y por texto: es determinista).
 * En un borrador todo avisa y nada falla: el borrador sale con su sello.
 */
export function lint(source: string, ctx: LintContext): Finding[] {
  const lines = parse(source);
  const found = RULES.flatMap((r) => r(lines, ctx));
  const leveled =
    ctx.profile === "draft" ? found.map((f) => ({ ...f, level: "warn" as const })) : found;
  return leveled.sort(
    (a, b) =>
      a.line - b.line ||
      (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0) ||
      (a.text < b.text ? -1 : a.text > b.text ? 1 : 0),
  );
}
