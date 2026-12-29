// SPDX-License-Identifier: GPL-3.0-or-later
// Página de pruebas de la vista de una KB de solo lectura (vista-solo-lectura.ts): el índice o una
// página, montados en un <main id="vista"> con las hojas de estilo de app.html. Las peticiones van con fetch a /_/kb/query,
// que la prueba contesta (page.route). El compositor es uno de prueba que pone el cuerpo tal cual,
// escapado, en un <pre>: lo que se prueba aquí es QUÉ cuerpo llega al marco, no mae-org.
import appHtml from "../../src/editor/app.html?raw";
import { ponerEstilosDe } from "./estilos-app";
import type { Composicion, EntradaComposicion } from "../../src/mae-org/componer";
import {
  montarIndiceSoloLectura,
  montarPaginaSoloLectura,
} from "../../src/editor/vista-solo-lectura";

const vista = document.createElement("main");
vista.id = "vista";
document.body.replaceChildren(vista);

const escapar = (t: string): string =>
  t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Lo que la prueba hace con la página. */
export interface PruebasSoloLectura {
  /** Pone la vista en el marco de la carcasa (app.html: la cabecera y las columnas), como la app. */
  enElMarco(): void;
  indice(kb: string): void;
  pagina(kb: string, nodo: string): void;
  /** Lo que el compositor recibió, en orden. */
  compuestos: EntradaComposicion[];
}

const compuestos: EntradaComposicion[] = [];
const componer = (e: EntradaComposicion): Promise<Composicion> => {
  compuestos.push(e);
  return Promise.resolve({ html: `<pre id="cuerpo">${escapar(e.texto)}</pre>`, diagnosticos: [] });
};
const hrefDe = (nodo: string): string => `/editor/k/${nodo}`;
const listo = (): void => {
  document.body.dataset["listo"] = "1";
};

const pruebas: PruebasSoloLectura = {
  enElMarco() {
    const marco = new DOMParser().parseFromString(appHtml, "text/html").querySelector(".marco");
    const centro = marco?.querySelector("#vista");
    if (!marco || !centro) throw new Error("app.html no tiene .marco con #vista");
    vista.className = centro.className;
    centro.replaceWith(vista);
    document.body.replaceChildren(document.adoptNode(marco));
  },
  indice(kb) {
    montarIndiceSoloLectura(vista, { kb, hrefDe, alListo: listo, language: "es" });
  },
  pagina(kb, nodo) {
    montarPaginaSoloLectura(vista, { kb, nodo, hrefDe, componer, alListo: listo, language: "es" });
  },
  compuestos,
};
(globalThis as unknown as { pruebasSoloLectura: PruebasSoloLectura }).pruebasSoloLectura = pruebas;
// Las hojas de estilo de app.html, todas cargadas, antes de que la prueba mida nada.
await ponerEstilosDe(appHtml);
document.body.dataset["preparada"] = "1";
