// SPDX-License-Identifier: GPL-3.0-or-later
// La fila del estado de la revisión en la página de un documento (la revisión de
// documentos de MAE, ADR-113): su código, su condición y, si hay una versión en revisión o aprobada que
// espera, a quién o a qué. Sin DOM: lo pinta vista-fila-revision.ts; lo prueban las unitarias con los
// ejemplos de MAE (pruebas/datos/revisiones/status.json).
import { ESPERAS_APROBADA_TEXTO, ETIQUETAS_CONDICION, textoEspera } from "./almacen.ts";
import { condicionDelDocumento, type EstadoDocumento } from "./revisiones.ts";

export interface FilaRevision {
  /** El código del documento (PRO-1), si lo tiene. */
  codigo: string | null;
  /** Su condición, en palabras (la de la copia de trabajo: «Borrador», «En vigor»…). */
  condicion: string;
  /** Lo que espera, si algo espera (una versión en revisión, una aprobada que aún no está en vigor). */
  espera: string | null;
}

export function filaRevision(e: EstadoDocumento): FilaRevision {
  const espera =
    e.in_review !== null
      ? `Una versión en revisión: ${e.in_review.waiting_for.map(textoEspera).join("; ")}`
      : e.approved !== null
        ? `Aprobada la revisión ${String(e.approved.rev)}: espera ${ESPERAS_APROBADA_TEXTO[e.approved.waiting_for]}`
        : null;
  return {
    codigo: e.doc_code,
    condicion: ETIQUETAS_CONDICION[condicionDelDocumento(e)],
    espera,
  };
}
