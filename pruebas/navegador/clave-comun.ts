// SPDX-License-Identifier: GPL-3.0-or-later
// La sesión y el demonio de las pruebas de la página de la clave: los usan la página de pruebas
// (pagina-clave.ts, en el navegador) y la prueba (clave.spec.ts, en Node).
export const SESION = { iss: "https://idp.example/application/o/mae-web/", sub: "sujeto-prueba" };
export const AUDIENCIA = "https://mae.example:9475";
