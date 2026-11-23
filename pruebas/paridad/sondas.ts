// SPDX-License-Identifier: GPL-3.0-or-later
// El contrato de las sondas: los componentes de prueba del contrato de componentes de la lista de
// paridad (§3.18, P-153 a P-159). Cada motor los pone con su propio mecanismo de componentes (su
// adaptador de construcción); la batería (componentes.spec.ts) solo mira lo que salen.
//
// - Una sonda por ranura de RANURAS, que pinta un elemento con data-paridad-sonda="<ranura>" y estos
//   atributos de la página (P-154): data-id (el ID de fichero), data-titulo, data-etiquetas (separadas
//   por comas), data-url (su dirección, sin «/» delante), data-locale, data-base (la ruta base),
//   data-kb (el identificador de la KB), data-estado (:STATE: en el vocabulario de la fijación, o
//   vacío), data-actualizada (:UPDATED: si es una fecha válida, o vacío) y data-propiedades (el cajón
//   de propiedades de fichero, un objeto JSON: cada clave en mayúsculas, con su valor tal cual).
// - La de la cabeza del documento es un <meta name="paridad-sonda" content="cabeza" data-id="…">.
// - La de antes del cuerpo intenta además un <script> que pone window.__paridadSondaHostil = 1 y un
//   <img> con un onerror que lo pone a 2 (P-155: el saneado los quita).
// - Cada una, en el navegador, tras cada navegación (y al cargar): suma 1 a
//   window.__paridadSondaNav[<ranura>] y añade dentro de su elemento un
//   <span data-paridad-sonda-js="<ranura>">, que quita antes de la siguiente (P-156).
// - En el modo «vacía» (otra construcción), cada sonda es una caja de tamaño cero, sin márgenes
//   (P-158: una ranura ocupada por algo vacío no mueve nada).
//
// PARIDAD_SITIO_DIR_SONDAS y PARIDAD_SITIO_DIR_SONDAS_VACIAS: la fijación construida con las sondas,
// llenas y vacías; PARIDAD_SITIO_DIR, sin ellas.

export const RANURAS = [
  "cabecera",
  "antesDelCuerpo",
  "despuesDelCuerpo",
  "pieIzquierdo",
  "panelDerecho",
  "pie",
] as const;
export type Ranura = (typeof RANURAS)[number];
