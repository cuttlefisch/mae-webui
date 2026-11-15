// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que una prueba del transporte C escribe en un mensaje de fallo (una trama, una respuesta, unas
// cabeceras), con las credenciales tapadas: un token (un JWT) o un ticket (43 caracteres base64url)
// que el demonio devolviera nunca llega a la salida de las pruebas. Tapa de más (una huella también
// tiene 43 caracteres), nunca de menos.

/** Un JWT: tres trozos base64url separados por puntos. */
const JWT = /[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
/** Un ticket: 43 caracteres base64url o más seguidos (uno más largo, entero). */
const TICKET = /[A-Za-z0-9_-]{43,}/g;

/** `s` con los tokens y los tickets cambiados por «<jwt>» y «<ticket>». */
export function tapar(s: string): string {
  return s.replace(JWT, "<jwt>").replace(TICKET, "<ticket>");
}

/**
 * Un valor (una trama, unas cabeceras; un texto tal cual) para un mensaje de fallo: en JSON, tapado
 * y, con `max`, cortado. Se tapa antes de cortar: un corte por en medio de un token dejaría un trozo
 * que ya no parece un token.
 */
export function mostrar(v: unknown, max = Infinity): string {
  // JSON.stringify(undefined) da undefined, aunque su tipo diga string.
  const json = JSON.stringify(v) as string | undefined;
  const s = typeof v === "string" ? v : (json ?? String(v));
  return tapar(s).slice(0, max);
}
