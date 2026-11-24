// SPDX-License-Identifier: GPL-3.0-or-later
// Las cabeceras que el demonio tiene que mandar, con su valor exacto. Si una falta, va repetida (fetch las junta con «, ») o tiene otro valor, el servidor
// no sirve la respuesta: 502. Se fijan aquí, por versión del demonio, y se cambian a propósito cuando
// cambia el demonio (MAE avisa); el modo candidato de la batería de paridad las compara con el de
// verdad.

/** mae_daemon::site::CSP (MAE 873c9456: con Trusted Types y la política del guion del sitio, #1002). */
export const CSP_DEMONIO =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'; " +
  "require-trusted-types-for 'script'; trusted-types mae-router";

/** Las de una página, de una vista de etiqueta y de una negativa del demonio. */
export const DE_PAGINA: Readonly<Record<string, string>> = {
  "content-security-policy": CSP_DEMONIO,
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "private, no-store",
};

/** Las de la hoja de estilo (/site-assets/): pública e inmutable, sin Referrer-Policy. */
export const DE_HOJA: Readonly<Record<string, string>> = {
  "content-security-policy": CSP_DEMONIO,
  "x-content-type-options": "nosniff",
  "cache-control": "public, max-age=31536000, immutable",
};

/** Si `h` lleva cada una de `esperadas` con su valor exacto. */
export function cabecerasFijadas(h: Headers, esperadas: Readonly<Record<string, string>>): boolean {
  return Object.entries(esperadas).every(([k, v]) => h.get(k) === v);
}
