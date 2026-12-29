// SPDX-License-Identifier: GPL-3.0-or-later
// Si quien entró puede escribir en la KB, por su papel en ella, y lo que la carcasa enseña según eso:
// «New page» en la columna de las páginas y la clave en la cabecera. Quien solo lee (como "viewer")
// no crea páginas ni firma nada: ni lo uno ni la otra le sirven. Lo que se puede hacer lo decide el
// demonio; esto solo no enseña lo que no se puede usar.

/** Los papeles que pueden escribir (los demás, como "viewer", solo leen): los del proveedor y la carcasa. */
export const WRITING_ROLES: ReadonlySet<string> = new Set(["owner", "editor"]);

/**
 * Si se puede escribir en `kb`, por el papel que da kb/query.my_kbs, o undefined mientras no hay lista.
 * Si la lista no trae la KB, no se es miembro: no.
 */
export function writesKb(
  kbs: readonly { kb_id: string; role: string }[] | undefined,
  kb: string,
): boolean | undefined {
  if (kbs === undefined) return undefined;
  const k = kbs.find((x) => x.kb_id === kb);
  return k !== undefined && WRITING_ROLES.has(k.role);
}

/** Si se es propietario de `kb` (kb/query.my_kbs), o undefined mientras no hay lista. */
export function ownsKb(
  kbs: readonly { kb_id: string; role: string }[] | undefined,
  kb: string,
): boolean | undefined {
  if (kbs === undefined) return undefined;
  return kbs.find((x) => x.kb_id === kb)?.role === "owner";
}

/**
 * La política de revisión (politica-vista.ts): con la sesión del servidor, solo a quien se sabe que es
 * el propietario. Leerla (kb/review.policy) ya no es un acto y la puede leer cualquier miembro; a quién
 * más se le enseña lo decide el diseño de la interfaz. Sin la sesión (los tokens de
 * desarrollo) no hay papel que mirar: sale, como «New page».
 */
export function policyShown(serverSession: boolean, owns: boolean | undefined): boolean {
  return !serverSession || owns === true;
}

/**
 * «New page»: con la sesión del servidor, solo cuando se sabe que se puede escribir (hasta saberlo,
 * no: a quien solo lee no le aparece para desaparecer después). Sin ella (los tokens de desarrollo) no
 * hay papel que mirar: sale, como siempre.
 */
export function newPageShown(serverSession: boolean, writes: boolean | undefined): boolean {
  return !serverSession || writes === true;
}

/**
 * La clave en la cabecera: donde el editor firma (o aún no se sabe: como si sí), salvo a quien se
 * sabe que solo lee. Mientras no se sabe el papel, como antes: a quien edita no le cambia nada.
 */
export function keyControlShown(signs: boolean | undefined, writes: boolean | undefined): boolean {
  return signs !== false && writes !== false;
}
