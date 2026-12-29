// SPDX-License-Identifier: GPL-3.0-or-later
// Las plantas están en una KB, no en todas: la del mapa (la que tiene un tipo con :MAP: in, ADR-121 D16).
// «Plantas» se abre en la KB que se está leyendo; si esa no tiene mapa (no_map_type), la vista busca la
// KB que lo tiene entre las demás de quien lee y va a ella, sin que haya que saber cuál es.
//
// - Cuál tiene mapa, MAE no lo dice sin derivarlo (kb/query.floor_model lee la KB entera antes de mirar
//   sus tipos): se pregunta a las demás KB una a una, en el orden del menú, y la primera que da un mapa
//   es la buena. Solo una respuesta con mapa lleva a otra KB: así nunca se va y se vuelve.
// - La que se encontró se recuerda en este navegador (una comodidad): la próxima vez se va a ella sin
//   preguntar. Si allí ya no hay mapa, se olvida y se busca otra vez.
// - Al llegar, una línea dice de qué KB se venía (lo deja la de origen en sessionStorage).
// Todo el almacenamiento, sin errores (almacen-navegador.ts): sin él (privado, bloqueado) se busca cada vez y no hay línea.

import { ErrorDeLectura } from "./pestana.ts";
import { readStorage, removeStorage, writeStorage } from "./almacen-navegador.ts";

/** Una KB de quien lee (kb/query.my_kbs), lo que de ella hace falta aquí. */
export interface ReaderKb {
  kb_id: string;
  title: string | null;
  /** «directory» si la lee por un grupo del directorio (MAE; directory-reader.ts). */
  via?: string;
}

/** Otra KB de quien lee: su id y su nombre como lo enseña el menú de las KB (sesion.ts). */
export interface OtherKb {
  kb: string;
  label: string;
}

/** Las KB de quien lee salvo `current`, en el orden de MAE (el del menú), con su nombre del menú. */
export function otherKbsFor(kbs: readonly ReaderKb[], current: string): OtherKb[] {
  return kbs
    .filter((k) => k.kb_id !== current)
    .map((k) => ({ kb: k.kb_id, label: k.title ?? k.kb_id }));
}

/** Lo que dio la búsqueda: la KB con mapa, o ninguna y a cuáles no se pudo preguntar. */
export type FloorsSearch = { kind: "found"; kb: OtherKb } | { kind: "none"; unasked: OtherKb[] };

/**
 * Pregunta a `candidates`, una a una, por su mapa (`probe`: el derivado, requestDerivedModel). La
 * primera que lo da es la buena. Un no_map_type es «esta no»; cualquier otro fallo (sin permiso, la
 * red, demasiadas peticiones) deja esa KB «sin preguntar», para enseñarla. Si `alive` deja de ser
 * cierto (se cerró la vista), para y da undefined.
 */
export async function findFloorsKb(
  candidates: readonly OtherKb[],
  probe: (kb: string) => Promise<unknown>,
  alive: () => boolean = () => true,
): Promise<FloorsSearch | undefined> {
  const unasked: OtherKb[] = [];
  for (const c of candidates) {
    if (!alive()) return undefined;
    try {
      await probe(c.kb);
    } catch (e) {
      if (!(e instanceof ErrorDeLectura && e.kind === "no_map_type")) unasked.push(c);
      continue;
    }
    return alive() ? { kind: "found", kb: c } : undefined;
  }
  return alive() ? { kind: "none", unasked } : undefined;
}

/** Dónde recuerda este navegador la KB de las plantas (localStorage). */
export const FLOORS_KB_KEY = "mae-web-plantas-kb";
/** De qué KB se venía al llegar a las plantas de otra (sessionStorage): {"from","to"}. */
export const FLOORS_FROM_KEY = "mae-web-plantas-desde";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Lo que puede ser el id de una KB guardado: texto corto sin espacios, barras ni «.»/«..»; si no, nada. */
const kbId = (v: unknown): string | undefined =>
  typeof v === "string" && /^[^\s/?#]{1,200}$/.test(v) && v !== "." && v !== ".." ? v : undefined;

/** La KB de las plantas que recuerda este navegador, o undefined (nada, algo que no es un id, sin almacén). */
export function rememberedFloorsKb(storage: Store | undefined): string | undefined {
  return kbId(readStorage(storage, FLOORS_KB_KEY));
}

/** Recuerda `kb` como la de las plantas, o lo olvida con undefined. Nunca lanza. */
export function rememberFloorsKb(storage: Store | undefined, kb: string | undefined): void {
  // Una comodidad: si no se puede, se busca otra vez.
  if (kb === undefined) removeStorage(storage, FLOORS_KB_KEY);
  else writeStorage(storage, FLOORS_KB_KEY, kb);
}

/** Deja dicho, antes de ir a `to`, que se venía de `from`. Nunca lanza. */
export function leaveArrival(storage: Store | undefined, from: string, to: string): void {
  // Si no se puede guardar, falta la línea de llegada, nada más.
  writeStorage(storage, FLOORS_FROM_KEY, JSON.stringify({ from, to }));
}

/**
 * De qué KB se venía, si lo dejó dicho una que fue a `current`; se borra al leerlo (una sola vez). Lo
 * que no es eso (otra KB de destino, algo que no se lee) se borra también y da undefined.
 */
export function takeArrival(storage: Store | undefined, current: string): string | undefined {
  try {
    const raw = storage?.getItem(FLOORS_FROM_KEY);
    if (raw === null || raw === undefined) return undefined;
    storage?.removeItem(FLOORS_FROM_KEY);
    const v: unknown = JSON.parse(raw);
    if (typeof v !== "object" || v === null) return undefined;
    const o = v as Record<string, unknown>;
    const from = kbId(o["from"]);
    return kbId(o["to"]) === current && from !== current ? from : undefined;
  } catch {
    return undefined;
  }
}
