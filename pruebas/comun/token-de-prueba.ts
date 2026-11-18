// SPDX-License-Identifier: GPL-3.0-or-later
// Un token con la forma de un JWT para las pruebas, que no es de nadie: se arma aquí, a la vista, con
// una «firma» que es una palabra. Escrito tal cual en una prueba, un escáner de secretos lo tomaría
// por una clave (y con razón no distingue).

const base64url = (texto: string): string => Buffer.from(texto, "utf8").toString("base64url");

/** Un token de mentira con ese `sub` y esa «firma» (texto, no una firma). */
export function tokenDePrueba(sub: string, firma: string): string {
  return [base64url('{"alg":"EdDSA"}'), base64url(JSON.stringify({ sub })), base64url(firma)].join(
    ".",
  );
}

/**
 * Un token de mentira con esas reclamaciones (las de un token de identidad o de acceso de OIDC) y esa
 * «firma» (texto). Como tokenDePrueba: a la vista, y sin nada que un escáner tome por una clave.
 */
export function tokenConReclamaciones(
  reclamaciones: Record<string, unknown>,
  firma: string,
): string {
  return [
    base64url('{"alg":"RS256","kid":"prueba"}'),
    base64url(JSON.stringify(reclamaciones)),
    base64url(firma),
  ].join(".");
}
