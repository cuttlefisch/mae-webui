// SPDX-License-Identifier: GPL-3.0-or-later
// Página de pruebas de la vista publicada (vista-publicada.ts): el índice o la página de un documento,
// montados en un <main id="vista"> con estilos.css. Las peticiones van con fetch a /_/kb/query, que la
// prueba contesta (page.route). El compositor es uno de prueba que pone el cuerpo tal cual, escapado,
// en un <pre>: lo que se prueba aquí es QUÉ cuerpo llega al marco (el en vigor, entero), no mae-org
// (que tiene sus pruebas).
import type { Composicion, EntradaComposicion } from "../../src/mae-org/componer";
import { montarIndicePublicado, montarPaginaPublicada } from "../../src/editor/vista-publicada";

const vista = document.createElement("main");
vista.id = "vista";
document.body.replaceChildren(vista);

const escapar = (t: string): string =>
  t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Lo que la prueba hace con la página. */
export interface PruebasPublicada {
  indice(kb: string): void;
  /** Con `legibles`, las KB de quien lee (los enlaces a otras KB). */
  pagina(
    kb: string,
    nodo: string,
    revision?: string,
    legibles?: string[],
    desdeElEditor?: boolean,
  ): void;
  /** Lo que el compositor recibió, en orden. */
  compuestos: EntradaComposicion[];
}

const compuestos: EntradaComposicion[] = [];
const componer = (e: EntradaComposicion): Promise<Composicion> => {
  compuestos.push(e);
  // Como mae-org con listUnresolved: los [[id:…]] del texto que no están en el mapa de enlaces.
  const sinResolver = [...e.texto.matchAll(/\[\[id:([^\]]+)\]/g)]
    .map((m) => m[1] ?? "")
    .filter((id) => !Object.hasOwn(e.enlaces, id));
  return Promise.resolve({
    html: `<pre id="cuerpo">${escapar(e.texto)}</pre>`,
    diagnosticos: [],
    ...(e.listUnresolved === true ? { unresolved: sinResolver } : {}),
  });
};
const hrefDe = (nodo: string, revision?: string): string =>
  `/editor/k/${nodo}${revision === undefined ? "" : `?revision=${revision}`}`;
const listo = (): void => {
  document.body.dataset["listo"] = "1";
};

const pruebas: PruebasPublicada = {
  indice(kb) {
    montarIndicePublicado(vista, { kb, hrefDe, alListo: listo, language: "es" });
  },
  pagina(kb, nodo, revision, legibles, desdeElEditor) {
    montarPaginaPublicada(vista, {
      kb,
      nodo,
      ...(revision === undefined ? {} : { revision }),
      ...(desdeElEditor === true ? { desdeElEditor } : {}),
      ...(legibles === undefined ? {} : { readableKbs: () => new Set(legibles) }),
      hrefDe,
      componer,
      alListo: listo,
      language: "es",
    });
  },
  compuestos,
};
(globalThis as unknown as { pruebasPublicada: PruebasPublicada }).pruebasPublicada = pruebas;
document.body.dataset["preparada"] = "1";
