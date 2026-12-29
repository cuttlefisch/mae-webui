// SPDX-License-Identifier: GPL-3.0-or-later
// El servidor contestó a una lectura de esta pestaña que no hay sesión (401): quien la lleva (app.ts)
// la mira otra vez (/_/yo, por el SharedWorker), y si terminó, lo dice con el camino para entrar. Aparte
// de las lecturas (revisiones.ts, enviar) para que no sepan nada de la barra ni del SharedWorker.

const listeners = new Set<() => void>();

/** Llama a `f` cada vez que una lectura vuelve sin sesión; devuelve cómo dejar de oír. */
export function onNoSession(f: () => void): () => void {
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
}

/** Una lectura volvió con 401. */
export function noteNoSession(): void {
  for (const f of listeners) f();
}
