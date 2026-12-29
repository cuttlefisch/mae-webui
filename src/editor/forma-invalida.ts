// SPDX-License-Identifier: GPL-3.0-or-later
// El error de una respuesta de MAE con otra forma de la esperada: uno solo, para todos los lectores
// (revisiones, publicada, búsqueda, historial…), de modo que quien lo pinta (textoDeError en
// almacen.ts) lo reconozca venga de donde venga.

/** Una respuesta con otra forma de la esperada: `ruta` dice dónde (nunca el valor). */
export class FormaInvalida extends Error {
  readonly ruta: string;
  constructor(ruta: string) {
    super(`respuesta con otra forma: ${ruta}`);
    this.name = "FormaInvalida";
    this.ruta = ruta;
  }
}
