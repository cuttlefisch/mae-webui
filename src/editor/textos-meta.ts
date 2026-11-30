// SPDX-License-Identifier: GPL-3.0-or-later
// Los textos de lo de la página bajo su título (meta-pagina.ts: las fechas, las propiedades clave, las
// etiquetas y «Copiar enlace») y del índice de contenidos de la columna derecha, en los dos idiomas de
// la interfaz (un catálogo por área; el inglés, por omisión). El inglés tiene el tipo del
// español: no se puede olvidar un texto en uno de los dos.
import type { Language } from "./idioma.ts";

export interface MetaText {
  /** The block under the title, for a screen reader. */
  regionLabel: string;
  /** Before each date, in the quiet line under the title. */
  created: string;
  modified: string;
  /** The page's own date (its ACTUALIZADO property), as the docs site shows it. */
  updated: string;
  /** The tag chips' list, for a screen reader. */
  tagsLabel: string;
  /** The title of a tag chip: where it goes. */
  tagTitle: (tag: string) => string;
  copyLink: string;
  /** The button's accessible name (what it copies). */
  copyLinkLabel: string;
  copied: string;
  /** No clipboard and no copy command: the address is left selected for the person to copy. */
  copyByHand: string;
  /** The address field of that fallback, for a screen reader. */
  addressLabel: string;
  /** The right column's table of contents. */
  contents: string;
}

const es: MetaText = {
  regionLabel: "Sobre esta página",
  created: "Creada",
  modified: "Modificada",
  updated: "Actualizada",
  tagsLabel: "Etiquetas",
  tagTitle: (tag) => `Las páginas con la etiqueta «${tag}»`,
  copyLink: "Copiar enlace",
  copyLinkLabel: "Copiar el enlace de esta página",
  copied: "Copiado",
  copyByHand: "No se pudo copiar: el enlace está seleccionado, cópialo con Ctrl+C.",
  addressLabel: "El enlace de esta página",
  contents: "Contenido",
};

const en: MetaText = {
  regionLabel: "About this page",
  created: "Created",
  modified: "Modified",
  updated: "Updated",
  tagsLabel: "Tags",
  tagTitle: (tag) => `Pages tagged “${tag}”`,
  copyLink: "Copy link",
  copyLinkLabel: "Copy this page's link",
  copied: "Copied",
  copyByHand: "Couldn't copy: the link is selected, copy it with Ctrl+C.",
  addressLabel: "This page's link",
  contents: "Contents",
};

export const META_TEXT: Readonly<Record<Language, MetaText>> = { es, en };
