// SPDX-License-Identifier: GPL-3.0-or-later
// Página de pruebas de la vista de la revisión (la plantilla t-revisiones de la carcasa, app.html, y
// revision-vista.ts): su marcado de verdad, con estilos.css, montado con la KB que diga la prueba. Las peticiones van con
// fetch a /_/kb/review, que la prueba contesta con los ejemplos de MAE (page.route): sin servidor,
// sin demonio.
import appHtml from "../../src/editor/app.html?raw";
import {
  montarHistoria,
  montarListaMaestra,
  montarRevision,
} from "../../src/editor/revision-vista";

const plantilla = new DOMParser()
  .parseFromString(appHtml, "text/html")
  .querySelector<HTMLTemplateElement>("template#t-revisiones");
if (plantilla === null) throw new Error("app.html no tiene la plantilla t-revisiones");
const vista = document.createElement("main");
vista.id = "vista";
vista.append(document.importNode(plantilla.content, true));
document.body.replaceChildren(vista);
const main = document.getElementById("revision");
if (main === null) throw new Error("la plantilla t-revisiones no tiene #revision");

/** Lo que la prueba hace con la página. */
export interface PruebasRevision {
  /** Monta la página para la KB `kb` y pide la primera página de pendientes. */
  montar(kb: string): void;
  /** Monta la lista maestra para la KB `kb` y pide su primera página. */
  montarListaMaestra(kb: string): void;
  /** Monta la historia de una solicitud para la KB `kb` (pide al enviarla). */
  montarHistoria(kb: string): void;
}

const pruebasRevision: PruebasRevision = {
  montar(kb) {
    montarRevision(main, { kb });
  },
  montarListaMaestra(kb) {
    montarListaMaestra(main, { kb });
  },
  montarHistoria(kb) {
    montarHistoria(main, { kb });
  },
};

Object.assign(globalThis, { pruebasRevision });
document.body.dataset["preparada"] = "1";
