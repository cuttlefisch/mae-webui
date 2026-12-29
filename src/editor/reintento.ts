// SPDX-License-Identifier: GPL-3.0-or-later
// Qué negativas de MAE a un kb/node_update son pasajeras, y cada cuánto se reintenta. Las demás paran
// la página (proveedor.ts). Se decide por error.data.kind, nunca por el texto.

/**
 * Los tipos pasajeros de MAE 0.14.343 (3249a006) al escribir un nodo: no dicen nada de quien escribe
 * ni de lo escrito.
 * - internal: MAE falló (almacén, disco, lectura de un ajuste; protocol.rs, internal_fault).
 * - collection_unavailable: la colección existe pero no se pudo leer (mod.rs, load_collection).
 * - activity_record_unavailable: el registro de actividad no admite el apunte («retry»,
 *   write_record.rs; puede llegar con el cambio ya aplicado: mandarlo otra vez no duplica nada).
 * - tenant_quota_exceeded: cupo de peticiones o de conexiones del inquilino (quota.rs).
 * Uno desconocido, o sin tipo, es permanente.
 */
const PASAJEROS: ReadonlySet<string> = new Set([
  "internal",
  "collection_unavailable",
  "activity_record_unavailable",
  "tenant_quota_exceeded",
]);

export function esPasajero(tipo: string | undefined): boolean {
  return tipo !== undefined && PASAJEROS.has(tipo);
}

/** La primera espera: de sobra para un almacén ocupado, y corta para quien está escribiendo. */
export const ESPERA_INICIAL_MS = 2_000;
/** La más larga: un reintento por minuto y nodo no carga a un demonio que está mal. */
export const ESPERA_MAXIMA_MS = 60_000;
/**
 * Diez reintentos: 2+4+8+16+32 s y cinco de 60 s, unos 6 min. Cubre un reinicio o un tropiezo del
 * demonio; lo que dura más pide que alguien mire, y se dice. El tope vale igual con la pestaña oculta
 * (esto corre en el SharedWorker, que no sabe si se ve). Después, ver proveedor.ts (mandar).
 */
export const MAX_REINTENTOS_GUARDADO = 10;

/** La espera antes del reintento `n` (1, 2, …): se dobla, con hasta un 20 % menos al azar. */
export function esperaDeReintento(n: number, azar: () => number = Math.random): number {
  const base = Math.min(ESPERA_INICIAL_MS * 2 ** (n - 1), ESPERA_MAXIMA_MS);
  return Math.round(base * (0.8 + 0.2 * azar()));
}
