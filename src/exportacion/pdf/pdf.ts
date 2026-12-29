// SPDX-License-Identifier: GPL-3.0-or-later
// El PDF de un documento, hecho por la aplicación: el HTML que
// compone mae-org de la revisión congelada, pasado por pandoc a LaTeX con la plantilla
// (plantilla.latex) y el estilo de la casa, y compilado con xelatex dos veces. Solo en el servidor.
//
// - Lo mismo da los mismos bytes: SOURCE_DATE_EPOCH (la hora de la revisión) y FORCE_SOURCE_DATE
//   fijan las fechas y el /ID; el productor es «mae-web». Entran en la huella la plantilla, el estilo
//   de la casa y las fuentes (por su SHA-256), y las versiones de pandoc y TeX (la imagen).
// - Lo del documento no se mete en LaTeX tal cual: el título y los textos de cabecera y pie van como
//   metadatos de pandoc (-M), que los escapa. Solo lo del servidor (las rutas, el
//   tamaño, el papel, el idioma) va como variable (-V), y se comprueba antes.
// - TeX no ejecuta nada (-no-shell-escape, shell_escape=f) ni lee ni escribe fuera de su carpeta
//   (openin_any=p, openout_any=p).
// - Se niega (RenderRefused): una línea que
//   se sale más de 3 pt; el español sin patrones de partición; un marcador («[PALABRA:…]», como en
//   la revisión previa, lint.ts) en lo que se imprime, salvo en un borrador; un enlace roto. Un PDF
//   negado no se da.
// - Es general: nada propio de una organización ni de un esquema de quien la usa. Todo el estilo es
//   configuración (RenderConfig: la plantilla, el estilo de la casa, las fuentes, los perfiles y los
//   textos de cabecera y pie, los ficheros con su SHA-256): lo de un despliegue se monta, no vive en
//   mae-web. Lo de por omisión son ficheros de datos.

/**
 * Qué copia es: la de trabajo o una no controlada, la que se prepara para firmar, o un
 * borrador. Qué dice cada una en la página lo pone quien despliega (Furniture.footerLeft).
 */
export type CopyKind = "uncontrolled" | "for-signature" | "draft";

export interface PdfDocument {
  title: string;
  /**
   * Lo que se sabe del documento (su código, su revisión, su clasificación…), por nombre: lo usan los
   * textos de cabecera y pie de quien despliega, como «{code}». Ninguno es obligatorio.
   */
  fields?: Readonly<Record<string, string>>;
  copy: CopyKind;
  language: "es" | "en";
  /** La hora de la revisión congelada, en segundos (SOURCE_DATE_EPOCH). */
  epoch: number;
  /** El perfil de página (RenderConfig.profiles); sin él, RenderConfig.defaultProfile. */
  profile?: string;
}

/** Un perfil de página: el tamaño de la letra y lo que va a geometry (papel y márgenes). */
export interface PageProfile {
  /** p. ej. «11pt». */
  size: string;
  /** p. ej. «a4paper,margin=2cm». */
  geometry: string;
}

/**
 * La cabecera y el pie que pone quien despliega: textos con «{campo}» (de PdfDocument.fields, o
 * «{title}»). La plantilla general no dice nada propio de una organización; sin esto, solo el título
 * y la página. Lo que falta se queda vacío.
 */
export interface Furniture {
  headerLeft?: string;
  headerRight?: string;
  /** El pie, por copia (p. ej. la marca de copia no oficial y dónde está la vigente). */
  footerLeft?: Partial<Record<CopyKind, string>>;
  /** La marca de borrador, arriba de cada página, por idioma; sin ella, ninguna. */
  draftMark?: Partial<Record<"es" | "en", string>>;
}

/**
 * Todo el estilo, de la configuración (nada fijo en el código):
 * la plantilla, el estilo de la casa, las fuentes, los perfiles de página y los textos
 * de cabecera y pie. Los ficheros, con su SHA-256: uno que no coincide no se usa. Lo de por omisión
 * son ficheros de datos (estilo-por-omision.json), no valores en el código.
 */
export interface RenderConfig {
  /** La plantilla de pandoc. */
  template: { path: string; sha256: string };
  /** El estilo de la casa: su fichero .sty. */
  houseStyle: { path: string; sha256: string };
  /** La carpeta de las fuentes estáticas (Noto Sans y Noto Sans Mono). */
  fontsDir: string;
  profiles: Readonly<Record<string, PageProfile>>;
  defaultProfile: string;
  furniture?: Furniture;
}

export class RenderRefused extends Error {
  readonly reasons: readonly string[];
  constructor(reasons: readonly string[]) {
    super(`el PDF no se hace: ${reasons.join("; ")}`);
    this.name = "RenderRefused";
    this.reasons = reasons;
  }
}

/** Lo más que una línea puede salirse del margen, en puntos. */
export const MAX_OVERFULL_PT = 3;

/** Un texto de cabecera o pie con sus «{campo}» puestos; un campo que no hay, vacío. */
export function fillFurniture(pattern: string | undefined, d: PdfDocument): string {
  if (pattern === undefined) return "";
  const fields: Record<string, string> = { ...d.fields, title: d.title };
  return pattern.replace(/\{([A-Za-z0-9_-]{1,32})\}/g, (_m, k: string) =>
    Object.hasOwn(fields, k) ? (fields[k] ?? "") : "",
  );
}

/** Lo que de un perfil va a LaTeX tal cual: solo lo que se espera de un tamaño y de geometry. */
const SIZE = /^\d{1,2}pt$/;
const GEOMETRY =
  /^[a-z0-9]+(?:=[0-9.]+(?:mm|cm|pt|in))?(?:,[a-z0-9]+(?:=[0-9.]+(?:mm|cm|pt|in))?)*$/;

/** El perfil de página de `d` (el suyo o el de por omisión), comprobado; uno que no existe, error. */
export function layout(d: PdfDocument, c: RenderConfig): PageProfile {
  const name = d.profile ?? c.defaultProfile;
  const p = Object.hasOwn(c.profiles, name) ? c.profiles[name] : undefined;
  if (p === undefined) throw new Error(`no hay un perfil de página «${name}» en la configuración`);
  if (!SIZE.test(p.size) || !GEOMETRY.test(p.geometry)) {
    throw new Error(`el perfil de página «${name}» no tiene la forma esperada`);
  }
  return p;
}

/** Una ruta del servidor que va a LaTeX tal cual: absoluta, sin nada que LaTeX lea de otra manera. */
const SAFE_PATH = /^\/[A-Za-z0-9._\-/]+$/;
/** El nombre de un paquete de LaTeX: el del fichero .sty, sin la extensión. */
const PACKAGE = /^[A-Za-z0-9-]{1,64}$/;

/** El nombre del paquete del estilo de la casa (su fichero, sin «.sty»). */
export function housePackage(path: string): string {
  const name = path.split("/").at(-1) ?? "";
  const m = /^(.+)\.sty$/.exec(name);
  if (m?.[1] === undefined || !PACKAGE.test(m[1]) || !SAFE_PATH.test(path)) {
    throw new Error("el estilo de la casa tiene que ser un fichero .sty con un nombre simple");
  }
  return m[1];
}

/** Los argumentos de pandoc: HTML a LaTeX con la plantilla; lo del documento, como metadatos. */
export function pandocArgs(
  d: PdfDocument,
  c: RenderConfig,
  files: { html: string; tex: string },
): string[] {
  if (!SAFE_PATH.test(c.fontsDir))
    throw new Error("la carpeta de las fuentes no es una ruta simple");
  const { size, geometry } = layout(d, c);
  const f = c.furniture ?? {};
  const meta: [string, string | undefined][] = [
    ["title", d.title],
    ["header-left", fillFurniture(f.headerLeft, d)],
    ["header-right", fillFurniture(f.headerRight, d)],
    ["footer-left", fillFurniture(f.footerLeft?.[d.copy], d)],
    ["draft-mark", d.copy === "draft" ? fillFurniture(f.draftMark?.[d.language], d) : undefined],
  ];
  const vars: [string, string | undefined][] = [
    ["fonts", c.fontsDir],
    ["style", housePackage(c.houseStyle.path)],
    ["size", size],
    ["geometry", geometry],
    ["language", BABEL[d.language]],
    ["draft", d.copy === "draft" ? "true" : undefined],
  ];
  return [
    "--from=html",
    "--to=latex",
    "--no-highlight",
    `--template=${c.template.path}`,
    ...meta.flatMap(([k, v]) => (v === undefined || v === "" ? [] : ["-M", `${k}=${v}`])),
    ...vars.flatMap(([k, v]) => (v === undefined ? [] : ["-V", `${k}=${v}`])),
    `--output=${files.tex}`,
    files.html,
  ];
}

/** El entorno de xelatex: fechas fijas, sin ejecutar nada, sin leer ni escribir fuera. */
export function texEnv(epoch: number): Record<string, string> {
  if (!Number.isSafeInteger(epoch) || epoch < 0) throw new Error("la hora de la revisión no vale");
  return {
    SOURCE_DATE_EPOCH: String(epoch),
    FORCE_SOURCE_DATE: "1",
    shell_escape: "f",
    openin_any: "p",
    openout_any: "p",
    TZ: "UTC",
    LC_ALL: "C.UTF-8",
  };
}

export const XELATEX_ARGS: readonly string[] = [
  "-no-shell-escape",
  "-interaction=nonstopmode",
  "-halt-on-error",
  "doc.tex",
];

/**
 * Lo que impide el PDF en lo que escribió pandoc (lo que se imprime: el título y las leyendas también,
 * no los comentarios): un marcador, salvo en un borrador, y un enlace roto.
 */
export function checkTex(tex: string, draft: boolean): string[] {
  const reasons: string[] = [];
  // pandoc escribe un «[» como «{[}» donde LaTeX lo leería de otra manera.
  const placeholders = tex.match(/(?<!\[)(?:\[|\{\[\})[A-Z][A-Z0-9_-]+:/g) ?? [];
  if (placeholders.length > 0 && !draft) {
    reasons.push(`quedan ${String(placeholders.length)} marcador(es) por rellenar ([…:])`);
  }
  if (/\\href\{\}/.test(tex)) reasons.push("hay un enlace sin destino");
  return reasons;
}

/** El nombre de babel de cada idioma del documento (-V language, como mae-render, ADR-126). */
export const BABEL = { es: "spanish", en: "english" } as const;

/**
 * Lo que impide el PDF en el registro de xelatex: una línea que se sale, y un idioma sin sus patrones
 * de partición. Esto último por la línea que escribe la plantilla (mae-render-hyphenation): sin ella, o con
 * las reglas del inglés en otro idioma, no sale. babel no avisa cuando cae en las del inglés.
 */
export function checkLog(log: string, language: "es" | "en"): string[] {
  const reasons: string[] = [];
  let worst = 0;
  for (const m of log.matchAll(/Overfull \\hbox \((\d+(?:\.\d+)?)pt too wide\)/g)) {
    worst = Math.max(worst, Number(m[1]));
  }
  if (worst > MAX_OVERFULL_PT) {
    reasons.push(
      `una línea se sale ${worst.toFixed(1)} pt (lo más, ${String(MAX_OVERFULL_PT)} pt)`,
    );
  }
  // Como mae-render: todas las líneas cuentan, y cualquiera que no valga impide.
  const rules = [...log.matchAll(/^mae-render-hyphenation:(.*)$/gm)].map((m) => m[1]);
  const ok = (r: string | undefined) => r === "own" || (r === "english" && language === "en");
  if (rules.length === 0 || !rules.every(ok)) {
    reasons.push(`faltan los patrones de partición del idioma (${BABEL[language]})`);
  }
  return reasons;
}
