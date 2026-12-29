// SPDX-License-Identifier: GPL-3.0-or-later
// Los enlaces de la KB cuando MAE no los da: el `kb seed` de MAE 0.14.227 no escribe los `links` de los
// nodos, así que kb/query.graph de una KB sembrada trae sus páginas sin ningún enlace (con una KB
// sembrada de unas 1.500 páginas: ninguna arista, con miles de [[id:…]] en sus cuerpos). Hasta que MAE
// los escriba, se sacan aquí de los cuerpos (kb/query.get, por la sesión), con una lectura por página
// y unas pocas a la vez, y se guardan por página mientras dure la pestaña.
//
// Todo pasa por withLinks: si MAE da aristas, se usan las suyas y aquí no se lee nada; así, cuando MAE
// las dé (MAE #1119: hoy leen un campo que nadie escribe, en toda KB), esto deja de correr sin
// cambiar nada más.

/**
 * An org id link: [[id:TARGET]] or [[id:TARGET][description]]. The target ends at "]", at "::" (a
 * search) or at "?" (the typed-link query of MAE's ADR-030: [[id:X?rel=part-of]]).
 */
//
// Ni el id ni lo que le sigue admiten «[»: así un intento que empieza en un «[[id:» que no se cierra
// acaba en el siguiente «[», y un cuerpo hostil («[[id:» repetido, sin «]») se recorre en tiempo
// lineal, no cuadrático (la versión de antes tardaba 7 s con 400 KB).
const ID_LINK = /\[\[id:([^\][\s:?][^\][?]*?)(?:(?:::|\?)[^\][]*)?\](?:\[[^\][]*\])?\]/g;

/** How much of a body is scanned for links; past it, the page counts as cut short. */
export const MAX_SCANNED_CHARS = 2_000_000;
/** How many links of one page are kept; past it, the page counts as cut short. */
export const MAX_LINKS_PER_PAGE = 2_000;

/**
 * The ids an org body links to with [[id:…]] links, each once, in order. A link inside a src or example
 * block counts too (an approximation: mae-org's semantics would leave it out; edges only, nothing is
 * rendered from this).
 */
export function idLinksOf(body: string): string[] {
  return scanLinks(body).links;
}

/** The links of a body, within MAX_SCANNED_CHARS and MAX_LINKS_PER_PAGE; `cut` if a cap was hit. */
export function scanLinks(body: string): { links: string[]; cut: boolean } {
  const out = new Set<string>();
  let cut = body.length > MAX_SCANNED_CHARS;
  for (const m of body.slice(0, MAX_SCANNED_CHARS).matchAll(ID_LINK)) {
    const id = (m[1] ?? "").trim();
    if (id === "") continue;
    out.add(id);
    if (out.size >= MAX_LINKS_PER_PAGE) {
      cut = true;
      break;
    }
  }
  return { links: [...out], cut };
}

/** What withLinks needs from the session: a read (kb/query.graph, kb/query.get). */
export type Read = (method: string, params: Record<string, unknown>) => Promise<unknown>;

/** Progress while bodies are read: how many of how many pages. */
export type Progress = (done: number, total: number) => void;

/** Per page: the ids its body links to, and whether MAE cut the body short. */
interface PageLinks {
  links: string[];
  truncated: boolean;
}

/** Bodies already read in this tab (id → its links). Shared by every page view of the tab. */
const cache = new Map<string, PageLinks>();

/** For tests: forget what was read. */
export function forgetLinkCache(): void {
  cache.clear();
}

/** How many bodies are read at once. */
export const BODY_READS_AT_ONCE = 6;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Whether a kb/query.graph answer needs its edges from the bodies: a plain KB with pages and no edges. */
export function needsBodyLinks(answer: unknown): boolean {
  if (!isRecord(answer)) return false;
  if (answer["encryption"] === "e2e") return false;
  const nodes = answer["nodes"];
  const edges = answer["edges"];
  return Array.isArray(nodes) && nodes.length > 1 && Array.isArray(edges) && edges.length === 0;
}

/**
 * kb/query.graph, with its edges: MAE's when it gives any; otherwise taken from the bodies of its
 * pages (kb/query.get each, BODY_READS_AT_ONCE at a time, cached per page for the tab). The answer
 * keeps kb/query.graph's shape; `edges_truncated` is true if any body came back cut short, and
 * `edges_from_bodies` says where the edges came from. A page whose body can't be read counts as
 * having no links (and as truncated).
 */
export async function withLinks(read: Read, progress?: Progress): Promise<unknown> {
  // "all": también las aristas de los cajones (:PART_OF:, las carpetas: carpetas.ts), desde MAE
  // 0.14.248 (#1119). Fijado a mano: "declared", el de omisión, cambiará de sentido cuando se puedan
  // fijar tipos (ADR-121 T2 de MAE).
  const answer = await read("kb/query.graph", { reading: "all" });
  if (!needsBodyLinks(answer) || !isRecord(answer)) return answer;
  const ids = (answer["nodes"] as unknown[]).filter((x): x is string => typeof x === "string");
  const missing = ids.filter((id) => !cache.has(id));
  let done = ids.length - missing.length;
  progress?.(done, ids.length);
  let next = 0;
  const worker = async () => {
    while (next < missing.length) {
      const id = missing[next++] as string;
      let page: PageLinks;
      try {
        const g = await read("kb/query.get", { node_id: id });
        const body = isRecord(g) && typeof g["body"] === "string" ? g["body"] : "";
        const scan = scanLinks(body);
        page = {
          links: scan.links,
          truncated: scan.cut || (isRecord(g) && g["body_truncated"] === true),
        };
      } catch {
        page = { links: [], truncated: true };
      }
      cache.set(id, page);
      progress?.(++done, ids.length);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(BODY_READS_AT_ONCE, missing.length) }, () => worker()),
  );
  const edges: [string, string][] = [];
  let truncated = answer["edges_truncated"] === true;
  for (const id of ids) {
    const p = cache.get(id);
    if (!p) continue;
    if (p.truncated) truncated = true;
    for (const to of p.links) edges.push([id, to]);
  }
  return { ...answer, edges, edges_truncated: truncated, edges_from_bodies: true };
}
