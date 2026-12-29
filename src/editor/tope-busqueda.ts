// SPDX-License-Identifier: GPL-3.0-or-later
// El tope de lo buscado, el mismo en el buscador (buscar.ts) y en el servidor (pasarela.ts).

/**
 * Lo más largo que se busca, sin los espacios de los extremos (unidades UTF-16, como el maxlength del
 * campo). Un buscador necesita mucho menos; MAE no limita los términos (Query::parse) y cada persona
 * puede pedir 120 veces por minuto: el servidor niega lo que pase de aquí sin preguntar al demonio.
 */
export const SEARCH_MAX_CHARS = 500;
