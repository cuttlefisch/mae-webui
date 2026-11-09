// SPDX-License-Identifier: GPL-3.0-or-later
// La versión del compositor que marca cada página del almacén: la huella del WASM de mae-org y la del
// formato del almacén. Si cambia, el almacén recompone todo (ADR-0002).
//
// Lo que cambia la salida sin cambiar el WASM (el cargador de mae-org, cómo se arma la petición en
// src/mae-org/componer.ts, la URL de un nodo en src/mae-org/enlaces.ts) lo vigila una prueba: compone
// una muestra fija y compara su huella con MUESTRA_SHA256. Si la salida cambia, la prueba cae hasta
// que se sube FORMATO_ALMACEN y se pone la huella nueva.
import { WASM_SHA256 } from "../mae-org/huella.ts";

/** Súbase cuando cambie lo que el almacén escribe por página o cómo compone. */
export const FORMATO_ALMACEN = 1;

/** La huella de la muestra compuesta con FORMATO_ALMACEN (ver pruebas/unidad/almacen.test.ts). */
export const MUESTRA_SHA256 = "53430c5351cea5bc2edfe556c393d2b4cac45a342d22c44e6458753d0ea9a5b3";

export const COMPOSITOR = `mae-org:${WASM_SHA256.slice(0, 16)}/almacen:${String(FORMATO_ALMACEN)}`;
