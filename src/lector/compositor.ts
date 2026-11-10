// SPDX-License-Identifier: GPL-3.0-or-later
// La versión del compositor que marca cada página del almacén: la huella del WASM de mae-org y la del
// formato del almacén. Si cambia, el almacén recompone todo (ADR-0002).
//
// Lo que cambia la salida sin cambiar el WASM (el cargador de mae-org, cómo se arma la petición en
// src/mae-org/componer.ts, la URL de un nodo en src/mae-org/enlaces.ts) lo vigila una prueba: compone
// una muestra fija y compara su huella con la de MUESTRAS para FORMATO_ALMACEN. Si la salida cambia,
// la prueba cae: lo que toca es subir FORMATO_ALMACEN y apuntar la huella nueva con el número nuevo
// (sin borrar las de antes). La prueba no puede impedir que se cambie la huella sin subir el número:
// eso lo ve la revisión, porque las huellas de antes se quedan escritas.
import { WASM_SHA256 } from "../mae-org/huella.ts";

/** Súbase cuando cambie lo que el almacén escribe por página o cómo compone. */
export const FORMATO_ALMACEN = 2;

/** La huella de la muestra con cada formato (ver pruebas/unidad/almacen.test.ts). Solo se añade. */
export const MUESTRAS: Readonly<Record<number, string>> = {
  1: "53430c5351cea5bc2edfe556c393d2b4cac45a342d22c44e6458753d0ea9a5b3",
  // 2: "." y ".." sin URL (fuera del mapa de enlaces); la muestra enlaza a "..".
  2: "4754715a3f3616ae9b7bb8c4e8ca0f05880c129f46f2cc7ccfe8e69006509ff5",
};

export const COMPOSITOR = `mae-org:${WASM_SHA256.slice(0, 16)}/almacen:${String(FORMATO_ALMACEN)}`;
