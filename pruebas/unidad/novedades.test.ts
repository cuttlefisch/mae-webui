// SPDX-License-Identifier: GPL-3.0-or-later
// «Novedades» (src/editor/novedades.ts): la portada nombra su página de novedades en su cajón
// (:NEWS_PAGE:, un id o un enlace org a él); el enlace dice el título de esa página. Sin la propiedad,
// con una que no se entiende, o con una página que no está o no tiene título: ningún enlace (y nunca
// un identificador a la vista).
import { describe, expect, it } from "vitest";
import { NEWS_PAGE_KEY, newsLink, newsPageId, propertiesOf } from "../../src/editor/novedades.ts";

const PAGINAS = new Map([
  ["novedades", "Novedades"],
  ["2b3c-uuid", "Qué hay de nuevo"],
  ["sin-titulo", "  "],
]);

describe("newsPageId", () => {
  it.each([
    ["novedades", "novedades"],
    ["  novedades \t", "novedades"],
    ["[[id:novedades]]", "novedades"],
    ["[[id:novedades][Novedades]]", "novedades"],
    [" [[id:2b3c-uuid][Lo nuevo]] ", "2b3c-uuid"],
  ])("%j → %j", (v, id) => {
    expect(newsPageId(v)).toBe(id);
  });

  it.each([
    undefined,
    "",
    "   ",
    "dos palabras",
    "[[id:]]",
    "[[id:a b]]",
    "[[file:x.org]]",
    "[[id:novedades]] y más",
    "[novedades]",
  ])("no se entiende: %j", (v) => {
    expect(newsPageId(v)).toBeNull();
  });
});

describe("newsLink", () => {
  it("la página que nombra la portada, con su título (el del contenido, no uno de mae-web)", () => {
    expect(newsLink({ [NEWS_PAGE_KEY]: "novedades" }, PAGINAS)).toEqual({
      id: "novedades",
      titulo: "Novedades",
    });
    expect(newsLink({ [NEWS_PAGE_KEY]: "[[id:2b3c-uuid][x]]" }, PAGINAS)).toEqual({
      id: "2b3c-uuid",
      titulo: "Qué hay de nuevo",
    });
  });

  it("ninguno: sin portada, sin la propiedad, o con otra parecida", () => {
    expect(newsLink(undefined, PAGINAS)).toBeNull();
    expect(newsLink({}, PAGINAS)).toBeNull();
    expect(newsLink({ news_page: "novedades", NEWS: "novedades" }, PAGINAS)).toBeNull();
  });

  it("ninguno si la página no está en la KB, o no tiene título (nunca su id a la vista)", () => {
    expect(newsLink({ [NEWS_PAGE_KEY]: "no-esta" }, PAGINAS)).toBeNull();
    expect(newsLink({ [NEWS_PAGE_KEY]: "sin-titulo" }, PAGINAS)).toBeNull();
    expect(newsLink({ [NEWS_PAGE_KEY]: "novedades" }, new Map())).toBeNull();
  });
});

describe("propertiesOf", () => {
  it("las de texto de una respuesta de kb/query.get; lo demás, fuera", () => {
    expect(
      propertiesOf({ node_id: "index", properties: { ID: "index", NEWS_PAGE: "n", N: 3 } }),
    ).toEqual({ ID: "index", NEWS_PAGE: "n" });
  });

  it.each([null, "x", [], {}, { properties: null }, { properties: ["NEWS_PAGE"] }])(
    "sin propiedades: %j",
    (r) => {
      expect(propertiesOf(r)).toBeUndefined();
    },
  );
});
