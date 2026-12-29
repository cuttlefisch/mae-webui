// SPDX-License-Identifier: GPL-3.0-or-later
// Si una línea de la consola del navegador es un aviso de la CSP (o de Trusted Types): lo que cuentan
// las pruebas del entorno que piden «ningún aviso de la CSP» (oidc-editor.spec.ts).
//
// Por la frase entera de cada navegador, nunca por «CSP» sola: una línea cualquiera con texto al azar
// la lleva a veces. Pasó con el state de OAuth en un registro del proveedor («…Qncsp1d…», Firefox).
//   Chromium: «… violates the following Content Security Policy directive: …»
//   Firefox:  «Content-Security-Policy: The page's settings blocked …»
//   Trusted Types: «… TrustedTypePolicy …», «This document requires 'TrustedHTML' assignment.»

const AVISO = /Content[ -]Security[ -]Policy|Trusted ?Types?|Trusted(?:HTML|Script|ScriptURL)\b/i;
/** El favicon que Firefox pide solo: no es de la página (/_/ y el lector no tienen). */
const FAVICON = /favicon\.ico/;

export function esAvisoDeCsp(texto: string): boolean {
  return AVISO.test(texto) && !FAVICON.test(texto);
}
