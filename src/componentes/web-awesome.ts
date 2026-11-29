// SPDX-License-Identifier: GPL-3.0-or-later
// Los componentes de Web Awesome (3.15.0, MIT; elegido el 29/11/2026) que usa el editor, uno a uno: solo
// los que se importan aquí entran en el paquete. Su tema, con nuestra paleta: src/editor/tema-wa.css.
//
// Lo que se cuida al añadir uno:
// - Trusted Types (src/editor/confianza.ts): Lit escribe sus plantillas por su política «lit-html», la
//   única que la CSP del editor le admite además de las nuestras. Un componente que pinte HTML de un
//   texto (unsafeHTML, como las etiquetas de wa-select con `multiple`) no se usa, y nuestro código nunca
//   importa unsafeHTML ni unsafeSVG (pruebas/unidad/web-awesome.test.ts).
// - Los iconos: wa-icon pide el SVG de su biblioteca (por defecto, a la CDN de Font Awesome; los del
//   sistema, como data:) y lo escribe con innerHTML. La CSP no deja ni lo uno ni lo otro, y la página no
//   pide nada fuera de su origen. Por eso las dos bibliotecas se sustituyen por una que no da ninguna
//   dirección (wa-icon se queda vacío, sin pedir nada), y los iconos que se ven son los nuestros
//   (src/componentes/iconos.ts) en la ranura del componente (expand-icon, collapse-icon…).
//
// Se importa una vez, desde app.ts: define los elementos (customElements) antes de que se pinte la vista.
import { registerIconLibrary } from "@awesome.me/webawesome/dist/components/icon/library.js";
import "@awesome.me/webawesome/dist/translations/es.js";
import "@awesome.me/webawesome/dist/components/badge/badge.js";
import "@awesome.me/webawesome/dist/components/button/button.js";
import "@awesome.me/webawesome/dist/components/callout/callout.js";
import "@awesome.me/webawesome/dist/components/details/details.js";
import "@awesome.me/webawesome/dist/components/dialog/dialog.js";
import "@awesome.me/webawesome/dist/components/divider/divider.js";
import "@awesome.me/webawesome/dist/components/dropdown/dropdown.js";
import "@awesome.me/webawesome/dist/components/dropdown-item/dropdown-item.js";
import "@awesome.me/webawesome/dist/components/input/input.js";
import "@awesome.me/webawesome/dist/components/radio/radio.js";
import "@awesome.me/webawesome/dist/components/radio-group/radio-group.js";
import "@awesome.me/webawesome/dist/components/tag/tag.js";
import "@awesome.me/webawesome/dist/components/tooltip/tooltip.js";
import "@awesome.me/webawesome/dist/components/tree/tree.js";
import "@awesome.me/webawesome/dist/components/tree-item/tree-item.js";

/** The icon libraries Web Awesome's components ask for: replaced by one that resolves nothing. */
export const ICON_LIBRARIES = ["default", "system"] as const;

/** No address for any icon: wa-icon then draws nothing and fetches nothing. */
export const resolveNoIcon = (): string => "";

for (const name of ICON_LIBRARIES) registerIconLibrary(name, { resolver: resolveNoIcon });
