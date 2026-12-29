// SPDX-License-Identifier: GPL-3.0-or-later
// El rastreo de lo servido: las comprobaciones de palabras de una KB que se publica, sobre lo que
// mae-web sirve de verdad a quien la lee, no sobre las fuentes. Con un sitio estático se pasarían por su
// HTML; mae-web pinta en el navegador, así que lo servido es lo que ve
// una sesión de lector: el texto de cada página pintada (con lo que añade la app: la línea bajo el
// título, los títulos de los enlaces…) y las respuestas JSON de la pasarela.
//
// Esto es la parte pura: dónde va cada cosa en el volcado, qué respuestas se guardan, si se vio todo y
// qué dijo la comprobación. Quien recorre las páginas es pruebas/crawl/crawl.spec.ts; las
// comprobaciones NO están aquí: son las de la KB rastreada, fijadas por suma donde corre el rastreo, y
// se llaman como una orden de fuera con el directorio del volcado como último argumento.
//
// El volcado tiene la forma que esa orden ya sabe leer: ficheros .txt y .json, en paginas/ y
// respuestas/, con nombres sin nada de quien los sirve (ni la dirección, ni la KB).

import { esKbValida } from "../editor/parametros.ts";

/** Un id de nodo que se puede usar como nombre de fichero: los de una KB publicada (uuid4, canary:…). */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

/** El fichero del texto pintado de la página `nodeId`, relativo al volcado. */
export function pageFile(nodeId: string): string {
  if (!SAFE_ID.test(nodeId) || nodeId.includes(".."))
    throw new RangeError("rastreo: un id de nodo que no se puede usar como nombre de fichero");
  return `paginas/${nodeId}.txt`;
}

/** El fichero del índice pintado de la KB: fuera de paginas/, para que ningún id lo pise. */
export const INDEX_FILE = "indice.txt";

/** El tipo de una cabecera Content-Type, sin parámetros y en minúsculas. */
const typeOf = (contentType: string): string =>
  contentType.split(";")[0]?.trim().toLowerCase() ?? "";

/**
 * El fichero de la respuesta `n` (desde 1), relativo al volcado: solo su número, y .json si lo es (si
 * no, .txt: las dos las lee la orden como contenido).
 */
export function responseFile(n: number, contentType: string): string {
  if (!Number.isInteger(n) || n < 1 || n > 999_999)
    throw new RangeError("rastreo: número de respuesta fuera de rango");
  const t = typeOf(contentType);
  const ext = t === "application/json" || t.endsWith("+json") ? "json" : "txt";
  return `respuestas/${String(n).padStart(6, "0")}.${ext}`;
}

/** Lo que se hace con una respuesta que llega a la página. */
export type Disposition = "save" | "ignore" | "unchecked";

/**
 * Qué hacer con una respuesta del propio servidor: se guarda, salvo lo que se sabe que no lleva palabras
 * de la KB: el código de la app (js, css, wasm), sus tipografías y sus imágenes (no las SVG, que son
 * texto), que son las mismas para toda KB. Un tipo que no se conoce, o ninguno, se guarda: la orden lo
 * mira, y si no es texto lo dice. Un adjunto de la KB (su ruta /_/kb/<kb>/blobs/…) no se sabe mirar por
 * dentro y se cuenta aparte. Lo de otro origen no lo sirve mae-web.
 */
export function responseDisposition(url: string, origin: string, contentType: string): Disposition {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "ignore";
  }
  if (u.origin !== origin) return "ignore";
  if (/^\/_\/kb\/[^/]+\/blobs\//.test(u.pathname)) return "unchecked";
  const t = typeOf(contentType);
  if (t === "image/svg+xml") return "save";
  if (
    t === "text/javascript" ||
    t === "application/javascript" ||
    t === "text/css" ||
    t === "application/wasm" ||
    t.startsWith("font/") ||
    t.startsWith("image/")
  )
    return "ignore";
  return "save";
}

/** Lo que falta por ver: los ids listados que no se volcaron, y los volcados que nadie listó. */
export function reconcile(
  listed: readonly string[],
  dumped: readonly string[],
): { missing: string[]; extra: string[] } {
  const l = new Set(listed);
  const v = new Set(dumped);
  return {
    missing: [...l].filter((id) => !v.has(id)).sort(),
    extra: [...v].filter((id) => !l.has(id)).sort(),
  };
}

/** Lo que dijo la orden de las comprobaciones. */
export type Verdict = "clean" | "problems" | "unchecked";

/**
 * El resultado de la orden, por su salida (0 limpio, 1 con
 * problemas, 2 no pudo). Cualquier otra cosa (otro código, una señal, que no arrancara) es que no se
 * comprobó: nunca «limpio».
 */
export function verdictOf(output: {
  status: number | null;
  signal: string | null;
  error?: unknown;
}): Verdict {
  if (output.error !== undefined || output.signal !== null) return "unchecked";
  if (output.status === 0) return "clean";
  if (output.status === 1) return "problems";
  return "unchecked";
}

/** La orden de las comprobaciones, de su variable: un array JSON de cadenas no vacías (sin shell). */
export function parseCommand(value: string | undefined): string[] {
  if (value === undefined || value.trim() === "")
    throw new Error("rastreo: falta la orden de las comprobaciones");
  let v: unknown;
  try {
    v = JSON.parse(value);
  } catch {
    throw new Error("rastreo: la orden de las comprobaciones no es un array JSON");
  }
  if (!Array.isArray(v) || v.length === 0 || !v.every((x) => typeof x === "string" && x !== ""))
    throw new Error("rastreo: la orden de las comprobaciones no es un array JSON de cadenas");
  return v as string[];
}

/**
 * Las KB de un rastreo, de su variable: un array JSON de ids de KB (los que acepta el demonio), sin
 * repetir y sin vacío. Cualquier otra cosa, un error: no se rastrea «lo que se pudo entender».
 */
export function parseKbs(value: string | undefined): string[] {
  if (value === undefined || value.trim() === "")
    throw new Error("rastreo: faltan las KB (un array JSON de ids)");
  let v: unknown;
  try {
    v = JSON.parse(value);
  } catch {
    throw new Error("rastreo: las KB no son un array JSON");
  }
  if (!Array.isArray(v) || v.length === 0)
    throw new Error("rastreo: las KB tienen que ser un array JSON con al menos un id");
  for (const kb of v)
    if (typeof kb !== "string" || !esKbValida(kb))
      throw new Error("rastreo: un id de KB que no vale (solo minúsculas, cifras y «-»)");
  const kbs = v as string[];
  if (new Set(kbs).size !== kbs.length) throw new Error("rastreo: una KB repetida");
  return kbs;
}

/**
 * El subdirectorio del volcado donde va la KB `kb`: su id, que ya es un nombre seguro (minúsculas,
 * cifras y «-», sin punto ni barra), de modo que dos KB no se pisan y ninguna sale del volcado.
 */
export function kbDumpDir(kb: string): string {
  if (!esKbValida(kb))
    throw new RangeError("rastreo: un id de KB que no se puede usar como directorio");
  return kb;
}

/** Lo que dijo la orden sobre una KB. */
export interface KbVerdict {
  kb: string;
  verdict: Verdict;
}

/**
 * El resultado de todo el rastreo: solo «clean» si hay alguna KB y todas salieron limpias. Si alguna
 * tiene problemas, «problems»; si no, y alguna no se comprobó (o no hay ninguna), «unchecked».
 */
export function overallVerdict(results: readonly KbVerdict[]): Verdict {
  if (results.some((r) => r.verdict === "problems")) return "problems";
  if (results.length === 0 || results.some((r) => r.verdict !== "clean")) return "unchecked";
  return "clean";
}

/** Cada KB con su resultado, para el mensaje de un fallo: «a: clean; b: problems». */
export function describeVerdicts(results: readonly KbVerdict[]): string {
  return results.map((r) => `${r.kb}: ${r.verdict}`).join("; ");
}
