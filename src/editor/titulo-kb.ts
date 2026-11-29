// SPDX-License-Identifier: GPL-3.0-or-later
// El título de una KB a la vista (la cabecera, los grupos de las plantas): el de kb/query.my_kbs, si
// dice algo. Un título vacío, igual al identificador de la KB o con forma de UUID no lo dice: se ve el
// identificador (el 29/11, en el laboratorio, la cabecera enseñaba un UUID). Entonces, ninguno: quien lo
// pinta pone lo suyo («la KB») o nada.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The KB's title to show, or undefined if it only repeats an identifier. */
export function usableKbTitle(title: string | null | undefined, kbId: string): string | undefined {
  const t = (title ?? "").trim();
  if (t === "" || t === kbId || UUID.test(t)) return undefined;
  return t;
}
