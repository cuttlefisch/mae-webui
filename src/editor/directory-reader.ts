// SPDX-License-Identifier: GPL-3.0-or-later
// Quien lee una KB por un grupo del directorio (MAE v0.14.302): no es miembro ni tiene clave;
// lee por HTTPS (kb/query.*), nunca por /ws (/ws/ticket le dice identity_not_bound), y
// kb/query.my_kbs lo dice con `"via": "directory"` y el papel viewer.
//
// Lo que cambia en la app: «Termina de preparar tu cuenta» no le sirve (vincular una clave no la hace
// miembro: no le daría nada más que lo que ya lee), así que no se le pone; y en una KB que no es de
// solo lectura lee la versión publicada, como quien solo lee (el aviso «Solo la versión publicada»).
// En una KB de solo lectura ya lee la copia de trabajo por HTTP (solo-lectura.ts): nada que cambiar.
//
// Puro: lo prueba pruebas/unidad/directory-reader.test.ts, con lo que da MAE (pruebas/datos/directory-readers/).

/** Si la KB `kb` se lee por un grupo del directorio, según la última lista de kb/query.my_kbs. */
export function viaDirectory(
  kbs: readonly { kb_id: string; via?: string }[] | undefined,
  kb: string,
): boolean {
  return kbs?.find((k) => k.kb_id === kb)?.via === "directory";
}

/** Lo que se sabe para decidir qué se lee y qué aviso se pone. */
export interface ReadAccess {
  /** MAE dijo published_view_only al unirse (motivo «solo-publicada»). */
  publishedOnlyByMae: boolean;
  /** /ws negó la entrada con identity_not_bound. */
  noKey: boolean;
  /** kb/query.my_kbs: via "directory" en esta KB. */
  viaDirectory: boolean;
  /** kb/query.capabilities: read_only (solo-lectura.ts). */
  readOnly: boolean;
}

/** Si se lee la versión publicada (y se dice con su aviso). */
export function readsPublishedOnly(l: ReadAccess): boolean {
  if (l.publishedOnlyByMae) return true;
  return l.noKey && l.viaDirectory && !l.readOnly;
}

/** Si se pone «Termina de preparar tu cuenta». */
export function showsKeyNotice(l: ReadAccess): boolean {
  return l.noKey && !l.readOnly && !l.viaDirectory;
}
