// SPDX-License-Identifier: GPL-3.0-or-later
// Las páginas de una KB que están en su papelera, de =kb/query.titles= (MAE 0.14.291, ADR-125 D6): su
// lista `deleted`, cada una [id, el título que tenía]. Quien lee la vista publicada no la recibe, y un
// demonio anterior tampoco la da: entonces no hay ninguna, y un enlace a una página borrada sale sin
// resolver, como antes. Lo que llega se comprueba antes de usarlo: una lista mal formada es un error,
// no una lista a medias.

/** `deleted` de una respuesta de kb/query.titles: identificador → el título que tenía (sin espacios
 * alrededor; vacío en una KB E2E, y entonces mae-org pone su marcador). */
export function borradasDeTitulos(r: unknown): Record<string, string> {
  if (typeof r !== "object" || r === null || Array.isArray(r)) {
    throw new Error("kb/query.titles: no es un objeto");
  }
  const deleted = (r as Record<string, unknown>)["deleted"];
  if (deleted === undefined) return {};
  if (!Array.isArray(deleted)) throw new Error("kb/query.titles: deleted no es una lista");
  return Object.fromEntries(
    deleted.map((e: unknown) => {
      if (
        !Array.isArray(e) ||
        e.length !== 2 ||
        typeof e[0] !== "string" ||
        e[0] === "" ||
        typeof e[1] !== "string"
      ) {
        throw new Error("kb/query.titles: una entrada de deleted mal formada");
      }
      return [e[0], e[1].trim()];
    }),
  );
}

/**
 * Cómo pedir las páginas en la papelera una y otra vez (con cada índice: borrar o restaurar una lo
 * cambia) sin que una respuesta vieja pise a una nueva: solo se aplica la de la última petición, y
 * solo mientras `sigue()`. Si una falla o llega mal formada no se aplica nada: se quedan las que
 * había (sin ninguna, un enlace a una página borrada sale sin resolver, como antes).
 */
export function pedidorDeBorradas(
  leer: (metodo: string, params: Record<string, unknown>) => Promise<unknown>,
  aplicar: (borradas: Record<string, string>) => void,
  sigue: () => boolean = () => true,
): () => Promise<void> {
  let ultima = 0;
  return async () => {
    const n = ++ultima;
    let borradas: Record<string, string>;
    try {
      borradas = borradasDeTitulos(await leer("kb/query.titles", {}));
    } catch {
      return;
    }
    if (n === ultima && sigue()) aplicar(borradas);
  };
}
