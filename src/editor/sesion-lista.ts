// SPDX-License-Identifier: GPL-3.0-or-later
// Cuándo hay sesión con MAE para leer: una vista que lee al abrirse (las plantas) no lee hasta que la
// sesión está en línea o sincronizando, lee una sola vez cuando lo está, y nunca después de cerrarse.
// Antes de la sesión, una lectura del SharedWorker contesta «sin conexión con MAE» (el flujo 15 cayó
// así). Quien nunca tendrá sesión (lee por un grupo del directorio, o solo lo publicado) no puede
// esperarla: las plantas, que tienen camino por HTTP, leen en cuanto se sabe (settled). Sin DOM ni
// SharedWorker: se prueba con la sucesión de estados.

/** El estado de la conexión, como lo da ClientePestana.alCambiarEstado. */
export interface SessionState {
  estado: string;
}

/** Hay sesión para leer: en línea o sincronizando (el proveedor del SharedWorker ya existe). */
export function hasSession(e: SessionState): boolean {
  return e.estado === "en-linea" || e.estado === "sincronizando";
}

export class SessionGate {
  private ready: boolean;
  /** Ya no está conectando: se sabe si hay sesión o no. */
  private known: boolean;
  private readonly undecided = new Set<() => void>();
  private readonly waiting = new Set<() => void>();

  constructor(initial: SessionState) {
    this.ready = hasSession(initial);
    this.known = initial.estado !== "conectando";
  }

  /** Cada estado nuevo; al haber sesión, corre lo que esperaba (una vez cada cosa). */
  update(e: SessionState): void {
    this.ready = hasSession(e);
    this.known = e.estado !== "conectando";
    if (this.known) {
      const settled = [...this.undecided];
      this.undecided.clear();
      for (const run of settled) run();
    }
    if (!this.ready) return;
    const due = [...this.waiting];
    this.waiting.clear();
    for (const run of due) run();
  }

  /**
   * Corre `act` una sola vez, cuando se sabe si hay sesión (ya, o al dejar de estar conectando), y se lo
   * dice. Devuelve con qué cancelarlo, como once.
   */
  settled(act: (session: boolean) => void): () => void {
    if (this.known) {
      act(this.ready);
      return () => undefined;
    }
    const run = () => {
      act(this.ready);
    };
    this.undecided.add(run);
    return () => {
      this.undecided.delete(run);
    };
  }

  /**
   * Corre `act` una sola vez, cuando hay sesión (ya, o en cuanto la haya). Devuelve con qué cancelarlo:
   * cancelado antes de correr, no corre nunca.
   */
  once(act: () => void): () => void {
    if (this.ready) {
      act();
      return () => undefined;
    }
    let done = false;
    const run = () => {
      if (done) return;
      done = true;
      act();
    };
    this.waiting.add(run);
    return () => {
      done = true;
      this.waiting.delete(run);
    };
  }
}
