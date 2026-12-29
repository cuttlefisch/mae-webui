// SPDX-License-Identifier: GPL-3.0-or-later
import { nombreTrabajador, type Parametros } from "./parametros.ts";

/**
 * El SharedWorker de la pestaña: uno para la carcasa (todas sus vistas) y la página de la clave, con
 * el mismo nombre (nombreTrabajador), así la clave que se vincula en la página de la clave es la que
 * usa la carcasa. Las dos páginas lo abren por aquí: no hay dos sitios que lo puedan nombrar distinto.
 */
export function abrirTrabajador(parametros: Parametros): SharedWorker {
  return new SharedWorker(new URL("./trabajador-compartido.ts", import.meta.url), {
    type: "module",
    name: nombreTrabajador(parametros),
  });
}
