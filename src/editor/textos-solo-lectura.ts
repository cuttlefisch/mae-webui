// SPDX-License-Identifier: GPL-3.0-or-later
// Los textos de la vista de una KB de solo lectura (vista-solo-lectura.ts), en los idiomas de la
// interfaz.
import type { Language } from "./idioma.ts";

export interface ReadOnlyText {
  locale: string;
  index: {
    heading: string;
    none: string;
    incomplete: string;
  };
  page: {
    /** «Actualizado»: when the page's content last changed (in a mirror, its commit date). */
    updated: string;
    notFoundHeading: string;
    notFoundText: string;
    tooLarge: string;
    reading: string;
  };
}

const es: ReadOnlyText = {
  locale: "es-ES",
  index: {
    heading: "Páginas",
    none: "Esta KB no tiene páginas.",
    incomplete: "La lista es más larga de lo que se puede mostrar aquí: faltan páginas.",
  },
  page: {
    updated: "Actualizado",
    notFoundHeading: "No hay tal página",
    notFoundText:
      "Esta página no está en la KB: puede que se haya quitado o que el enlace esté mal.",
    tooLarge:
      "Esta página es demasiado grande para mostrarla entera aquí, y no se muestra a medias.",
    reading: "Leyendo…",
  },
};

const en: ReadOnlyText = {
  locale: "en-GB",
  index: {
    heading: "Pages",
    none: "This KB has no pages.",
    incomplete: "The list is longer than can be shown here: some pages are missing.",
  },
  page: {
    updated: "Updated",
    notFoundHeading: "No such page",
    notFoundText: "This page is not in the KB: it may have been removed, or the link is wrong.",
    tooLarge: "This page is too large to show whole here, and it is not shown in part.",
    reading: "Reading…",
  },
};

export const READ_ONLY_TEXT: Readonly<Record<Language, ReadOnlyText>> = { es, en };
