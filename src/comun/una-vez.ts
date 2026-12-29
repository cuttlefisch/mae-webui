// SPDX-License-Identifier: GPL-3.0-or-later
// Traer algo una sola vez (el WASM, sus bytes) sin quedarse con un fallo: lo comparten el SharedWorker,
// la página de la clave y el worker de mae-org.

/**
 * `traer` una vez: las llamadas siguientes reciben la misma promesa. Si falla (un corte de red), se
 * olvida y la siguiente lo vuelve a intentar; salvo que `definitivo` diga que reintentar no lo arregla.
 */
export function unaVez<T>(
  traer: () => Promise<T>,
  definitivo: (e: unknown) => boolean = () => false,
): () => Promise<T> {
  let traido: Promise<T> | undefined;
  return () =>
    (traido ??= traer().catch((e: unknown) => {
      if (!definitivo(e)) traido = undefined;
      throw e;
    }));
}
