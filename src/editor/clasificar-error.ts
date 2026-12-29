// SPDX-License-Identifier: GPL-3.0-or-later
// Qué hacer ante un error de MAE, según su tipo (error.data.kind; nunca su texto) y la fase en que
// llega: en un solo sitio, para que ningún camino se quede sin una negativa que otro sí trata
// (proveedor.ts hace lo que diga). La tabla entera está en clasificar-error.test.ts.
import { SesionRechazada } from "./conexion.ts";
import type { Motivo } from "./mensajes.ts";
import { NOT_MEMBER, NO_ACCESS_TEXT } from "./no-access.ts";
import { PUBLISHED_VIEW_ONLY, PUBLISHED_VIEW_ONLY_TEXT } from "./published-view.ts";
import { KB_WITHDRAWN, KB_WITHDRAWN_TEXT } from "./retirada.ts";
import { esPasajero } from "./reintento.ts";

/**
 * - connect: abrir la conexión (ticket, session/hello).
 * - join: el saludo (kb/join, suscripción, estado de los nodos abiertos).
 * - open: kb/node_fetch al abrir un nodo.
 * - refetch: kb/node_fetch de un nodo ya abierto.
 * - rejoin: volver a unirse con la sesión abierta.
 * - doc_closed: la razón de session/doc_closed.
 * - save: kb/node_update.
 */
export type Phase = "connect" | "join" | "open" | "refetch" | "rejoin" | "doc_closed" | "save";

export type Decision =
  /** Otra vez lo mismo (con su espera y su tope), o traer lo cerrado. */
  | { action: "retry" }
  /** Una conexión nueva. */
  | { action: "reconnect" }
  /** Mirar la colección al día antes de decidir sobre el nodo. */
  | { action: "check" }
  /** Falla o para solo ese nodo. */
  | { action: "stop-node"; cause: "tope" | "kb-solo-lectura" | "documentos" }
  /** La sesión de la KB termina; `text` es lo que se dice y `motivo` lo que la interfaz mira. */
  | { action: "terminate"; text: string; motivo?: Motivo }
  /** Termina, pero se arregla fuera de aquí (ProveedorMae.reanudable). */
  | { action: "resumable"; text: string; motivo: Motivo };

function kindOf(error: unknown): string | undefined {
  const tipo = (error as { tipo?: unknown } | null | undefined)?.tipo;
  return typeof tipo === "string" ? tipo : undefined;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Las dos negativas que valen para toda la sesión: volver a pedir daría lo mismo. */
function terminalForKb(kind: string | undefined): Decision | undefined {
  if (kind === PUBLISHED_VIEW_ONLY)
    return { action: "terminate", text: PUBLISHED_VIEW_ONLY_TEXT, motivo: "solo-publicada" };
  if (kind === KB_WITHDRAWN)
    return { action: "terminate", text: KB_WITHDRAWN_TEXT, motivo: "retirada" };
  return undefined;
}

/** `unsent`: hay texto sin mandar (solo cambia not_member al unirse). */
export function clasificar(error: unknown, phase: Phase, { unsent = false } = {}): Decision {
  const kind = kindOf(error);
  switch (phase) {
    case "connect":
      // Solo una negativa de NEGATIVAS_TERMINALES (SesionRechazada) no se arregla reconectando. Sin
      // clave vinculada se arregla vinculándola (la página de la clave): reanudable.
      if (!(error instanceof SesionRechazada)) return { action: "reconnect" };
      return kind === "identity_not_bound"
        ? { action: "resumable", text: error.message, motivo: "sin-vincular" }
        : { action: "terminate", text: error.message };
    case "join":
      // La sesión no puede abrir más documentos.
      if (kind === "too_many_open_docs")
        return {
          action: "terminate",
          text: `MAE no deja abrir la KB en esta sesión: ${messageOf(error)}`,
        };
      // No access (or no such KB: MAE answers both alike): retrying on its own would not fix it.
      // Access given meanwhile does, so it is resumable (the page's «try again», Despachador). Not
      // with text still to send: MAE can answer not_member for a while to someone who is a member (a
      // directory reader whose renewed token lacks the group, an op-log it could not read: access.rs,
      // member_role, 0.14.340), and stopping would leave that text unsent. Then it reconnects.
      if (kind === NOT_MEMBER)
        return unsent
          ? { action: "reconnect" }
          : { action: "resumable", text: NO_ACCESS_TEXT, motivo: "sin-acceso" };
      // Cualquier otro puede ser pasajero: se reconecta.
      return terminalForKb(kind) ?? { action: "reconnect" };
    case "open":
      // La sesión no puede abrir más documentos: reintentar no lo arregla.
      if (kind === "too_many_open_docs") return { action: "stop-node", cause: "documentos" };
      return terminalForKb(kind) ?? { action: "retry" };
    case "refetch":
      return terminalForKb(kind) ?? { action: "retry" };
    case "rejoin":
      return terminalForKb(kind) ?? { action: "reconnect" };
    case "doc_closed":
      // Solo la versión publicada (le bajaron el rol, o se encendió la revisión). Lo demás
      // (not_member, slow_consumer) se recupera uniéndose otra vez, y kb/join dirá si no se puede.
      return kind === PUBLISHED_VIEW_ONLY
        ? { action: "terminate", text: PUBLISHED_VIEW_ONLY_TEXT, motivo: "solo-publicada" }
        : { action: "retry" };
    case "save":
      // El tope del documento (ADR-109 D6).
      if (kind === "quota_exceeded") return { action: "stop-node", cause: "tope" };
      if (esPasajero(kind)) return { action: "retry" };
      // La KB pasó a solo lectura (su operador).
      if (kind === "kb_read_only") return { action: "stop-node", cause: "kb-solo-lectura" };
      return { action: "check" };
  }
}
