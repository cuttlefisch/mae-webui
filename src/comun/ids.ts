// SPDX-License-Identifier: GPL-3.0-or-later
// Las formas de los identificadores, cada una escrita una sola vez: las miran igual el navegador y el
// servidor. Sin imports, DOM ni Node. Lo prueba pruebas/unidad/ids.test.ts.

/** La forma de un kb-id, sin anclas: para meterla en la expresión de una ruta. */
export const PATRON_KB_ID = "[a-z0-9][a-z0-9-]{0,62}";
const KB_ID = new RegExp(`^${PATRON_KB_ID}$`);

/** El kb-id que acepta el demonio (MAE shared/site/src/address.rs, valid_kb_id). */
export const esKbId = (kb: string): boolean => KB_ID.test(kb);

/** Lo que no puede llevar un id: controles, espacios de Unicode, los de dirección y U+FEFF. */
const FUERA_DE_ID = /[\p{Cc}\p{White_Space}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/u;
/** El tope de mae-web, en bytes de UTF-8 (MAE no pone ninguno). */
const ID_MAX_BYTES = 512;

/**
 * Un id de nodo: la regla de MAE (address.rs, valid_id: no vacío, no todo puntos y sin lo de
 * refused_in_id), hasta 512 bytes. Los reservados no entran aquí: son direcciones del demonio, y los
 * mira quien sirve páginas (src/servicio/bff/rutas.ts, esId).
 */
export const esIdNodo = (v: unknown): v is string =>
  typeof v === "string" &&
  v !== "" &&
  !/^\.+$/.test(v) &&
  new TextEncoder().encode(v).length <= ID_MAX_BYTES &&
  !FUERA_DE_ID.test(v);

/** Un identificador de MAE (una clase de error, un campo, un tipo). */
export const IDENTIFICADOR_MAE = /^[a-z][a-z0-9_]{0,63}$/;
export const esIdentificadorMae = (v: string): boolean => IDENTIFICADOR_MAE.test(v);

/** La huella de una clave de MAE: "SHA256:" y la base64 sin relleno de 32 bytes. */
const HUELLA = /^SHA256:[A-Za-z0-9+/]{43}$/;
export const esHuella = (v: string): boolean => HUELLA.test(v);
