// SPDX-License-Identifier: GPL-3.0-or-later
// Cuándo se enseña «Plantas» (el enlace de la cabecera y el del menú de la KB; incidencia #12): solo si
// lleva a un mapa. Antes se enseñaba siempre, y en una KB sin mapa, sin otra que lo tuviera, la vista
// solo decía que no había plantas.
//
// - Esta KB lleva a un mapa si tiene la página del mapa («floor-model», la que la vista lee primero:
//   vista-plantas.ts, readFloorModel) o si MAE deriva el suyo. La página se pregunta solo si hace falta.
// - Lo dice MAE: `floor_map` en kb/query.capabilities es si kb/query.floor_model le serviría a quien pide
//   un modelo de esa KB (falso para quien solo lee, a quien el modelo se le niega). La de la KB que se
//   lee viene en la respuesta que la app ya pide al cargar (solo-lectura.ts).
// - Si esta KB no tiene mapa, «Plantas» lleva al de otra (plantas-otra-kb.ts): se enseña si alguna de las
//   demás de quien lee lo tiene. La que este navegador recuerda basta; si no, se pregunta a las demás,
//   una a una (findFloorsKb), y la que lo tiene se recuerda.
// - Lo que no se sabe (un demonio que no lo dice, una negativa, la red), se enseña: la vista lo resuelve
//   y lo dice, como antes. Solo se esconde cuando consta que ninguna KB de quien lee tiene mapa.
// - Que ninguna lo tiene se recuerda en la pestaña (sessionStorage), para la misma lista de KB: así no se
//   pregunta a todas en cada carga (capabilities lee la KB entera para decirlo).

import { readStorage, writeStorage } from "./almacen-navegador.ts";
import { ErrorDeLectura } from "./pestana.ts";
import {
  findFloorsKb,
  rememberFloorsKb,
  rememberedFloorsKb,
  type OtherKb,
} from "./plantas-otra-kb.ts";

/** Dónde recuerda la pestaña que ninguna de estas KB tiene mapa (sessionStorage): sus ids, ordenados. */
export const NO_FLOORS_KEY = "mae-web-plantas-ninguna";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** La lista de KB tal como se guarda: los ids, sin repetir, ordenados. */
const listKey = (current: string, others: readonly OtherKb[]): string =>
  JSON.stringify([...new Set([current, ...others.map((o) => o.kb)])].sort());

export interface FloorsLinkInput {
  /** La KB que se lee. */
  current: string;
  /** Su `floor_map`: true, false, o null si no se sabe. */
  here: boolean | null;
  /**
   * Si esta KB tiene la página del mapa: true, false (no la tiene, o quien lee no puede leerla: sin
   * sesión con MAE, la vista tampoco), o null si no se sabe.
   */
  mapPage: () => Promise<boolean | null>;
  /** Las demás KB de quien lee (otherKbsFor). */
  others: readonly OtherKb[];
  /** El `floor_map` de otra KB, o null si no se sabe. */
  floorMap: (kb: string) => Promise<boolean | null>;
  /** Donde se recuerda la KB de las plantas (localStorage). */
  local: Store | undefined;
  /** Donde se recuerda que ninguna tiene mapa (sessionStorage). */
  session: Store | undefined;
  /** Si deja de ser cierto (otra KB, se cerró la página), se para y da undefined. */
  alive?: () => boolean;
}

/** Si «Plantas» se enseña (true) o no (false); undefined si se paró antes de saberlo. Nunca lanza. */
export async function floorsLinkShown(o: FloorsLinkInput): Promise<boolean | undefined> {
  const alive = o.alive ?? (() => true);
  if (o.here !== false) return true;
  const page = await o.mapPage().catch(() => null);
  if (page !== false) return true;
  if (!alive()) return undefined;
  if (o.others.length === 0) return false;
  const remembered = rememberedFloorsKb(o.local);
  if (remembered !== undefined && o.others.some((k) => k.kb === remembered)) return true;
  const key = listKey(o.current, o.others);
  if (readStorage(o.session, NO_FLOORS_KEY) === key) return false;
  const search = await findFloorsKb(
    o.others,
    async (kb) => {
      const m = await o.floorMap(kb).catch(() => null);
      // findFloorsKb: no_map_type es «esta no»; cualquier otro fallo, «sin preguntar».
      if (m === false) throw new ErrorDeLectura("", "no_map_type");
      if (m !== true) throw new Error("floor_map desconocido");
    },
    alive,
  );
  if (search === undefined) return undefined;
  if (search.kind === "found") {
    rememberFloorsKb(o.local, search.kb.kb);
    return true;
  }
  if (search.unasked.length > 0) return true;
  writeStorage(o.session, NO_FLOORS_KEY, key);
  return false;
}
