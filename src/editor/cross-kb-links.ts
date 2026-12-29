// SPDX-License-Identifier: GPL-3.0-or-later
// Los enlaces de una página a páginas de otras KB (una documentación repartida en varias KB conserva
// los identificadores de sus páginas, así que un [[id:…]] puede llevar a otra KB).
//
// Un enlace a una página de otra KB que quien lee puede leer sale como enlace, con su título. Uno a
// una que no puede leer sale exactamente igual que uno a una página que no existe: sin enlace, sin
// título, sin extracto, y sin decir siquiera que existe. Lo
// que se ve es la descripción del enlace, si la tiene (está en la página que se lee: la escribió su
// autor), o «restringido».
//
// Quién resuelve los identificadores de otras KB es MAE: aquí solo lo puro,
// contra una respuesta que se espera así, y que se lee cerrada:
//
//   { "targets": [ { "id": "…", "kb_id": "…", "readable": true, "title": "…" | null }, … ] }
//
// Un destino vale solo si se pidió su identificador, la respuesta lo nombra una sola vez (dos, de la
// forma que sean: ninguno), trae exactamente esos cuatro campos, su KB es una kb-id válida y es la de
// la página o una de las KB de quien lee (kb/query.my_kbs), dice readable: true y su título es un
// texto o null. La de la página: un enlace al apartado de una de sus páginas ([[id:<el :ID: de un
// encabezado>]]) no está en el mapa de la KB, que es de páginas; MAE lo da con la página que lo tiene
// (su título), y la ruta de un nodo acepta el id de un apartado (ancla.ts). Que MAE diga que se puede leer no
// basta: la lista de KB de quien lee también lo tiene que decir. Todo lo demás se queda fuera, y el
// enlace sale sin resolver.
import type { Composicion, Destino, EntradaComposicion } from "../mae-org/componer.ts";
import { esKbValida } from "./parametros.ts";
import { rutaDe } from "./rutas.ts";

/** Lo que dice un enlace sin destino y sin descripción en la vista de lectura. */
export const RESTRICTED = { es: "restringido", en: "restricted" } as const;

/** Una página de otra KB que quien lee puede leer. */
export interface ForeignTarget {
  kb: string;
  title: string | null;
}

const FIELDS = ["id", "kb_id", "readable", "title"];

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Los destinos legibles de la respuesta `r` (la forma de arriba), por identificador. `asked`: los
 * identificadores que se pidieron; `readableKbs`: las KB de quien lee; `current`: la de la página.
 */
export function readForeignTargets(
  r: unknown,
  asked: readonly string[],
  readableKbs: ReadonlySet<string>,
  current: string,
): Map<string, ForeignTarget> {
  const out = new Map<string, ForeignTarget>();
  if (!isRecord(r) || !Array.isArray(r["targets"])) return out;
  const targets = r["targets"] as unknown[];
  const wanted = new Set(asked);
  const count = new Map<unknown, number>();
  for (const t of targets) if (isRecord(t)) count.set(t["id"], (count.get(t["id"]) ?? 0) + 1);
  for (const t of targets) {
    if (!isRecord(t)) continue;
    const keys = Object.keys(t);
    if (keys.length !== FIELDS.length || !FIELDS.every((f) => Object.hasOwn(t, f))) continue;
    const { id, kb_id: kb, readable, title } = t;
    if (typeof id !== "string" || !wanted.has(id) || count.get(id) !== 1) continue;
    // La KB de la página siempre se lee; las otras, solo las de la lista de quien lee.
    if (typeof kb !== "string" || !esKbValida(kb)) continue;
    if (kb !== current && !readableKbs.has(kb)) continue;
    if (readable !== true) continue;
    if (title !== null && typeof title !== "string") continue;
    out.set(id, { kb, title });
  }
  return out;
}

/**
 * El mapa de enlaces de la página: el de su KB (`own`, que gana siempre) más los destinos de otras
 * KB que quien lee puede leer, cada uno con la ruta de la página en su KB.
 */
export function withForeignTargets(
  own: Readonly<Record<string, Destino>>,
  foreign: ReadonlyMap<string, ForeignTarget>,
): Record<string, Destino> {
  const map: Record<string, Destino> = { ...own };
  for (const [id, d] of foreign) {
    if (Object.hasOwn(map, id)) continue;
    map[id] = { href: rutaDe({ vista: "nodo", kb: d.kb, nodo: id }), title: d.title };
  }
  return map;
}

/** Cómo preguntar a MAE por los destinos de otras KB, y las KB de quien lee (undefined: no se saben). */
export interface ForeignLinks {
  resolve: (ids: readonly string[]) => Promise<unknown>;
  readableKbs: () => ReadonlySet<string> | undefined;
}

/**
 * Los enlaces a otras KB de una página leída: dónde está cada destino lo dice MAE con la página
 * (kb/query.get, targets), así que no hay otra pregunta. Sin las KB de quien lee, ninguno.
 * Con `skipKb`, los destinos de esa KB no cuentan: la vista publicada solo enlaza en su KB lo que
 * está en vigor (su propio mapa), y MAE da también las páginas sin publicar de la KB de quien edita.
 */
export function foreignLinksFrom(
  targets: unknown,
  readableKbs: (() => ReadonlySet<string> | undefined) | undefined,
  skipKb?: string,
): ForeignLinks | undefined {
  if (readableKbs === undefined) return undefined;
  const kept =
    skipKb === undefined || !Array.isArray(targets)
      ? targets
      : targets.filter((t) => !(isRecord(t) && t["kb_id"] === skipKb));
  return { resolve: () => Promise.resolve({ targets: kept }), readableKbs };
}

/**
 * La página compuesta con los enlaces a otras KB que quien lee puede leer. Primero se compone con el
 * mapa de la KB, y la composición dice qué [[id:…]] no tiene; si hay alguno, se pregunta por ellos y
 * se compone otra vez con los que valgan. Sin `foreign`, sin la lista de KB de quien lee, si la
 * pregunta falla o no da ninguno, vale la primera: esos enlaces salen sin resolver.
 */
export async function composeWithForeign(
  compose: (e: EntradaComposicion) => Promise<Composicion>,
  entry: EntradaComposicion,
  current: string,
  foreign: ForeignLinks | undefined,
): Promise<Composicion> {
  const first = await compose({ ...entry, listUnresolved: foreign !== undefined });
  const ids = first.unresolved ?? [];
  const kbs = foreign?.readableKbs();
  if (foreign === undefined || ids.length === 0 || kbs === undefined) return first;
  let found: Map<string, ForeignTarget>;
  try {
    found = readForeignTargets(await foreign.resolve(ids), ids, kbs, current);
  } catch {
    return first;
  }
  if (found.size === 0) return first;
  return compose({ ...entry, enlaces: withForeignTargets(entry.enlaces, found) });
}
