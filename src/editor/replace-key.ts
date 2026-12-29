// SPDX-License-Identifier: GPL-3.0-or-later
// «Sustituir mi clave» (ADR-0017, enmienda del 2026-12-14): quien ya no tiene su clave (otro
// navegador, un equipo perdido) la cambia por una nueva creada aquí, sin pedírselo a nadie. MAE quita
// la de antes y la revoca (deja de valer en todas partes, también por mTLS, y no se puede volver a
// vincular), y después se vincula la nueva. Las dos cosas piden una entrada reciente con segundo
// factor: si es vieja, MAE lo dice (reauthentication_required, mfa_required) y la página ofrece
// «Confirmar que eres tú» (step-up.ts).
//
// Se ofrece solo cuando el demonio dice cuál es la clave de la cuenta (GET /identity/binding). Uno
// sin esa ruta (de un MAE anterior) no la dice, y la página sigue como antes: la desvincula un administrador.
import { ErrorDelDemonio } from "./sesion.ts";
import { STEP_UP_KINDS } from "./step-up.ts";

/** Lo que la página de la clave necesita del SharedWorker para sustituirla (ClienteSesion). */
export interface Replacer {
  miVinculacion(senal?: AbortSignal): Promise<string>;
  desvincular(huella: string, senal?: AbortSignal): Promise<string>;
}

export interface ReplaceState {
  /** La fase de la página: «en-otro», la cuenta tiene una clave que no está aquí. */
  phase: string;
  /** Vincular dijo binding_conflict (subject): la cuenta ya tiene otra clave. */
  conflict: boolean;
  /** La clave de la cuenta según el demonio (GET /identity/binding), si se sabe. */
  current: string | undefined;
  /** Ya se preguntó al demonio en esta visita (una vez). */
  asked: boolean;
  /** Hay sesión, SharedWorker para sustituir y dispositivo donde guardar la nueva. */
  able: boolean;
}

/** Si la cuenta tiene otra clave que no está aquí (por la fase, o porque vincular lo dijo). */
const otherKey = (s: ReplaceState): boolean => s.phase === "en-otro" || s.conflict;

/** Si hay que preguntar al demonio cuál es la clave de la cuenta: una vez, y solo si hace falta. */
export function shouldAskCurrent(s: ReplaceState): boolean {
  return s.able && !s.asked && otherKey(s);
}

/** Si se ofrece «Sustituir mi clave»: con otra clave en la cuenta, y sabiendo cuál. */
export function shouldOfferReplace(s: ReplaceState): boolean {
  return s.able && s.current !== undefined && otherKey(s);
}

/** El kind de una negativa que se arregla confirmando que se es quien está dentro, o undefined. */
export function stepUpKind(e: unknown): string | undefined {
  return e instanceof ErrorDelDemonio && e.tipo !== undefined && STEP_UP_KINDS.has(e.tipo)
    ? e.tipo
    : undefined;
}

/** Si vincular dijo que la cuenta ya tiene otra clave. */
export function isAccountConflict(e: unknown): boolean {
  return e instanceof ErrorDelDemonio && e.tipo === "binding_conflict" && e.campo === "subject";
}
