// SPDX-License-Identifier: GPL-3.0-or-later
// La revisión previa al PDF, en la página de la revisión: antes de adjuntar el PDF de una revisión,
// su texto congelado (kb/query.get con «revision») pasa por las reglas de src/exportacion/lint.ts. Un
// hallazgo «fail» impide adjuntarlo; los «warn» se muestran y no impiden nada.
//
// Lo que las reglas necesitan sale de MAE, no se supone:
// - los nodos que existen, de kb/query.titles (las páginas en la papelera no cuentan: un enlace a una
//   de ellas sale roto en el PDF);
// - los adjuntos, los del propio nodo congelado.
// Lo que no se puede saber no se da por malo: con la lista de títulos cortada (truncated), o sin la
// lista de adjuntos (un demonio anterior), esos hallazgos avisan en vez de fallar, y lo dicen. Un
// texto congelado cortado (body_truncated) sí impide: lo que no se ha revisado no sale.
//
// Esto es la ayuda al autor, en el navegador. La comprobación que manda la repite el render del PDF
// en el servidor (src/exportacion/pdf/pdf.ts y, después, mae-render).
import { readRpcResponse } from "./rpc.ts";
import { lint, type Finding, type LintContext, type Reason } from "../exportacion/lint.ts";

/** Lo que la revisión previa necesita del texto congelado de una revisión. */
export interface FrozenSource {
  title: string;
  body: string;
  truncated: boolean;
  /** Los nombres de los adjuntos del nodo congelado; undefined si el demonio no los da. */
  attachments: ReadonlySet<string> | undefined;
}

/** Los nodos que existen: id → título. `complete` es false si MAE cortó la lista. */
export interface KnownNodes {
  nodes: ReadonlyMap<string, string>;
  complete: boolean;
}

/**
 * Lo que dice MAE de lo que colorea, para las reglas que lo necesitan; sin ello, no lo exigen. Los
 * lenguajes, de kb/query.capabilities (readHighlightLanguages); dados aquí, mandan sobre los de MAE.
 */
export interface PreExportSettings {
  highlightedLanguages?: readonly string[];
  drawnLanguages?: readonly string[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Los lenguajes que colorea MAE, de una respuesta de kb/query.capabilities de `kbId`
 * (`highlight_languages: [{name, aliases}]`): los nombres y sus alias. undefined si el demonio no lo
 * dice, si es de otra KB, si es una negativa, o si la lista no tiene su forma o está vacía: entonces la
 * regla solo pide que el bloque nombre un lenguaje. Nunca una lista a medias.
 */
export function readHighlightLanguages(response: unknown, kbId: string): string[] | undefined {
  const answer = readRpcResponse(response);
  if (answer.status !== "result") return undefined;
  const r = answer.result;
  if (!isObj(r) || r["kb_id"] !== kbId) return undefined;
  const list = r["highlight_languages"];
  if (!Array.isArray(list) || list.length === 0) return undefined;
  const out: string[] = [];
  for (const g of list as unknown[]) {
    if (!isObj(g)) return undefined;
    const { name, aliases } = g;
    if (typeof name !== "string" || name === "") return undefined;
    if (aliases !== undefined && !Array.isArray(aliases)) return undefined;
    const as = (aliases ?? []) as unknown[];
    if (!as.every((a) => typeof a === "string" && a !== "")) return undefined;
    out.push(name, ...(as as string[]));
  }
  return out;
}

/** El texto congelado de la respuesta de kb/query.get con «revision». Otra forma: error, nunca a medias. */
export function readFrozenSource(r: unknown): FrozenSource {
  const where = "kb/query.get (revisión)";
  if (!isObj(r)) throw new Error(`${where}: no es un objeto`);
  const { title, body, body_truncated: truncated, attachments } = r;
  if (typeof title !== "string") throw new Error(`${where}: title no es un texto`);
  if (typeof body !== "string") throw new Error(`${where}: body no es un texto`);
  if (typeof truncated !== "boolean") throw new Error(`${where}: body_truncated no es un sí o no`);
  let names: Set<string> | undefined;
  if (attachments !== undefined) {
    if (!Array.isArray(attachments)) throw new Error(`${where}: attachments no es una lista`);
    names = new Set(
      attachments.map((a: unknown) => {
        if (!isObj(a) || typeof a["name"] !== "string" || a["name"] === "") {
          throw new Error(`${where}: un adjunto sin nombre`);
        }
        return a["name"];
      }),
    );
  }
  return { title, body, truncated, attachments: names };
}

/** Los nodos que existen, de la respuesta de kb/query.titles (sus `pairs`). */
export function readKnownNodes(r: unknown): KnownNodes {
  const where = "kb/query.titles";
  if (!isObj(r)) throw new Error(`${where}: no es un objeto`);
  const { pairs, truncated } = r;
  if (!Array.isArray(pairs)) throw new Error(`${where}: pairs no es una lista`);
  if (typeof truncated !== "boolean") throw new Error(`${where}: truncated no es un sí o no`);
  const nodes = new Map<string, string>();
  for (const p of pairs as unknown[]) {
    if (!Array.isArray(p) || p.length !== 2 || typeof p[0] !== "string" || p[0] === "") {
      throw new Error(`${where}: un par mal formado`);
    }
    if (typeof p[1] !== "string") throw new Error(`${where}: un título que no es un texto`);
    nodes.set(p[0], p[1]);
  }
  return { nodes, complete: !truncated };
}

/** Por qué de un hallazgo de la revisión previa: los de lint.ts, y el texto cortado. */
export type PreExportReason = Reason | { code: "truncated" };

/**
 * Un hallazgo para mostrar: `line` 0 es el título; si no, la línea del texto, desde 1. `unchecked`:
 * lo que no se pudo comprobar (la lista de páginas o la de adjuntos), por lo que avisa en vez de
 * impedir. Las palabras, del catálogo de la interfaz (textos-revision.ts, preExport).
 */
export type PreExportFinding = Omit<Finding, "reason"> & {
  reason: PreExportReason;
  unchecked?: "pages" | "attachments";
};

/**
 * Los hallazgos de la revisión previa sobre `src`, ordenados por línea. El título va delante como
 * `#+title:` (se imprime), y su línea es la 0.
 */
export function preExportFindings(
  src: FrozenSource,
  known: KnownNodes,
  settings: PreExportSettings = {},
): PreExportFinding[] {
  const ctx: LintContext = {
    profile: "official",
    nodes: known.nodes,
    attachments: src.attachments ?? new Set(),
    ...(settings.highlightedLanguages === undefined
      ? {}
      : { highlightedLanguages: settings.highlightedLanguages }),
    ...(settings.drawnLanguages === undefined ? {} : { drawnLanguages: settings.drawnLanguages }),
  };
  const title = src.title.replace(/[\r\n]+/g, " ");
  const found: PreExportFinding[] = lint(`#+title: ${title}\n${src.body}`, ctx).map((f) => {
    const unchecked =
      f.rule === "broken-link" && !known.complete
        ? ("pages" as const)
        : f.rule === "missing-attachment" && src.attachments === undefined
          ? ("attachments" as const)
          : null;
    return {
      ...f,
      line: f.line - 1,
      ...(unchecked === null ? {} : { level: "warn" as const, unchecked }),
    };
  });
  if (src.truncated) {
    found.unshift({
      rule: "truncated",
      level: "fail",
      line: 0,
      text: "",
      reason: { code: "truncated" },
    });
  }
  return found;
}

/** true si algún hallazgo impide adjuntar el PDF. */
export const blocksPdf = (f: readonly PreExportFinding[]): boolean =>
  f.some((x) => x.level === "fail");

/** Lo que la revisión previa pide a MAE: el texto congelado y, si hay cómo, los títulos de la KB. */
export interface PreExportReads {
  /** El resultado de kb/query.get con «revision» (por el servidor: llamarConsultaRevisionEntera). */
  frozen: () => Promise<unknown>;
  /** El resultado de kb/query.titles (por la sesión del editor); sin ella, no se sabe qué existe. */
  titles?: () => Promise<unknown>;
  /** Los lenguajes que colorea MAE (readHighlightLanguages); undefined, o si falla, no se exigen. */
  highlightLanguages?: () => Promise<readonly string[] | undefined>;
}

/**
 * La revisión previa entera. Sin el texto congelado no hay revisión: el error sube (y el PDF no se
 * adjunta). Sin los títulos, los enlaces no se pueden comprobar: avisan.
 */
export async function runPreExport(
  reads: PreExportReads,
  settings: PreExportSettings = {},
): Promise<PreExportFinding[]> {
  const unknownNodes: KnownNodes = { nodes: new Map(), complete: false };
  const [frozen, known, languages] = await Promise.all([
    reads.frozen().then(readFrozenSource),
    reads.titles === undefined
      ? Promise.resolve(unknownNodes)
      : reads.titles().then(readKnownNodes, () => unknownNodes),
    reads.highlightLanguages === undefined
      ? Promise.resolve(undefined)
      : reads.highlightLanguages().catch(() => undefined),
  ]);
  const highlightedLanguages = settings.highlightedLanguages ?? languages;
  return preExportFindings(frozen, known, {
    ...settings,
    ...(highlightedLanguages === undefined ? {} : { highlightedLanguages }),
  });
}
