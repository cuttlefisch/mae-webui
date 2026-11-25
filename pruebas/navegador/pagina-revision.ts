// SPDX-License-Identifier: GPL-3.0-or-later
// Página de pruebas de la página de la revisión (src/editor/revision.html y revision-vista.ts): su
// <main> de verdad, con estilos.css, montado con la KB que diga la prueba. Las peticiones van con
// fetch a /_/kb/review, que la prueba contesta con los ejemplos de MAE (page.route): sin servidor,
// sin demonio.
import revisionHtml from "../../src/editor/revision.html?raw";
import {
  montarHistoria,
  montarListaMaestra,
  montarRevision,
} from "../../src/editor/revision-vista";

const main = new DOMParser().parseFromString(revisionHtml, "text/html").querySelector("main");
if (main === null) throw new Error("revision.html no tiene <main>");
document.body.replaceChildren(document.adoptNode(main));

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
