// SPDX-License-Identifier: GPL-3.0-or-later
// Al volver a traer de MAE un documento (un nodo abierto, o la colección de la KB): ¿sigue teniendo lo
// que aquí ya se le tenía confirmado? Siempre, salvo que se haya sustituido debajo. Seguir escribiendo
// entonces no vale: lo nuevo se apoyaría en lo que MAE ya no tiene.
//
// Se compara el contenido además de los contadores de Yjs: el identificador de cliente sale de la huella
// y la época, y con los contadores iguales el texto puede ser otro.
import * as Y from "yjs";

/** Lo que se tenía del documento al pedir el estado a MAE. */
export interface HeldState {
  /** El Y.Doc entero (v1), con lo no enviado. */
  readonly state: Uint8Array;
  /** De eso, lo que MAE aún no ha confirmado. */
  readonly unsent: readonly Uint8Array[];
}

/** Las dos raíces que puede tener (mae_sync): la de un nodo y la de una colección. */
const contenido = (d: Y.Doc): string =>
  JSON.stringify([d.getMap("node"), d.getMap("collection")].map((m) => sorted(m.toJSON())));

/** Las claves en orden: el de un Y.Map depende de cómo llegaron los cambios. */
function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted);
  if (typeof v !== "object" || v === null) return v;
  return Object.fromEntries(
    Object.entries(v)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, x]) => [k, sorted(x)]),
  );
}

/**
 * Si el estado que da MAE (`fetched`, v1), con lo no enviado encima, ya tiene todo lo de `held`. Solo
 * vale con un `fetched` pedido después de tomar `held`: lo que llegó de MAE mientras tanto no cuenta.
 * Lo que Yjs no puede leer, lo lanza.
 */
export function holdsConfirmed(fetched: Uint8Array, held: HeldState): boolean {
  const suyo = new Y.Doc();
  const unido = new Y.Doc();
  try {
    Y.applyUpdate(suyo, fetched);
    for (const u of held.unsent) Y.applyUpdate(suyo, u);
    // Primero lo de la página, como en ella: de dos cambios con el mismo número, Yjs se queda el
    // primero. Al revés, saldría siempre lo de MAE, y no se vería la diferencia.
    Y.applyUpdate(unido, held.state);
    Y.applyUpdate(unido, fetched);
    return (
      Y.equalSnapshots(Y.snapshot(suyo), Y.snapshot(unido)) && contenido(suyo) === contenido(unido)
    );
  } finally {
    suyo.destroy();
    unido.destroy();
  }
}
