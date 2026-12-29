// SPDX-License-Identifier: GPL-3.0-or-later
// La fila del estado de la revisión en la página de un documento (la revisión de
// documentos de MAE, ADR-113): su código, su condición y, si hay una versión en revisión o aprobada que
// espera, a quién o a qué; y si desde ella se puede pedir la revisión. Sin DOM: lo pinta
// vista-fila-revision.ts; lo prueban las unitarias con los ejemplos de MAE
// (pruebas/datos/revisiones/status.json). Los textos, del catálogo (textos-revision.ts), en el idioma
// de la interfaz.
import {
  CAMPO_REVISAR,
  condicionDelDocumento,
  type Espera,
  type EstadoDocumento,
  textoDeEjecutor,
} from "./revisiones.ts";
import { REVISION_TEXT, type RevisionText } from "./textos-revision.ts";

export interface FilaRevision {
  /** El código del documento (PRO-1), si lo tiene. */
  codigo: string | null;
  /** Su condición, en palabras (la de la copia de trabajo: «Draft», «In force»…). */
  condicion: string;
  /** La línea entera: «Review: PRO-1 · Draft». */
  linea: string;
  /** Lo que espera, si algo espera (una versión en revisión, una aprobada que aún no está en vigor). */
  espera: string | null;
  /** Que ha cambiado alguna nota de la que depende, con cuántas; null si ninguna o no se sabe. */
  revisar: string | null;
}

/** «approve: quality-approvers or alice»: la capacidad y todos los que pueden (de MAE). */
export function waitText(e: Espera, t: RevisionText): string {
  const quienes = (e.performers.length > 0 ? e.performers : [e.performer]).map(textoDeEjecutor);
  return `${t.capacities[e.capacity] ?? e.capacity}: ${quienes.join(t.or)}`;
}

export function filaRevision(e: EstadoDocumento, t: RevisionText = REVISION_TEXT.es): FilaRevision {
  const espera =
    e.in_review !== null
      ? t.row.inReview(e.in_review.waiting_for.map((w) => waitText(w, t)))
      : e.approved !== null
        ? t.row.approved(e.approved.rev, t.approvedWaits[e.approved.waiting_for])
        : null;
  const cambiadas = e[CAMPO_REVISAR] ?? 0;
  const condicion = t.conditions[condicionDelDocumento(e)];
  return {
    codigo: e.doc_code,
    condicion,
    linea: t.row.review(e.doc_code, condicion),
    espera,
    revisar: cambiadas >= 1 ? t.row.needsReview(cambiadas) : null,
  };
}

/**
 * Si desde la página se puede pedir su revisión: es un borrador que se sabe (draft true: quien solo
 * lee la versión publicada no recibe draft, ADR-113 enmienda 5) y no tiene ninguna versión en revisión
 * ni aprobada esperando. Quién puede pedirla lo decide MAE (role_forbidden, not_member): aquí solo se
 * ofrece cuando tiene sentido.
 */
export function canRequestReview(e: EstadoDocumento): boolean {
  return e.draft === true && e.in_review === null && e.approved === null;
}

/** Lo que se dice de una negativa de MAE al pedir la revisión: su texto, o el genérico y el kind. */
export function requestRefusal(kind: string, t: RevisionText): { texto: string; codigo: string } {
  const texto = t.request.refusals[kind];
  return texto === undefined ? { texto: t.request.refusedAs, codigo: kind } : { texto, codigo: "" };
}
