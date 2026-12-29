// SPDX-License-Identifier: GPL-3.0-or-later
// El valor de una propiedad que es un enlace (src/editor/valor-enlace.ts): id: a una página de
// la KB, repo:PROYECTO:RUTA@REF[:LINEA] al fichero en la forja (con la base de la configuración; sin
// ella, texto), desnudos o como enlace org con texto; lo demás, texto.
import { describe, expect, it } from "vitest";
import {
  META_PROPERTIES_KEY,
  baseRepoValida,
  MAX_VALOR,
  hrefRepo,
  lineaMeta,
  metaKeys,
  valorEnlace,
} from "../../src/editor/valor-enlace.ts";

const BASE = "https://forja.example/grupo";
const op = { hrefDe: (n: string) => `/editor/k/nodo/${encodeURIComponent(n)}`, baseRepo: BASE };
const UUID = "0b8c5d0e-3f4a-4c61-9d2e-5a7b8c9d0e1f";

describe("metaKeys", () => {
  it("las claves que pide la portada, en su orden, sin repetir (sin mirar mayúsculas)", () => {
    expect(metaKeys({ [META_PROPERTIES_KEY]: "FUENTE, VIGENCIA  fuente" })).toEqual([
      "FUENTE",
      "VIGENCIA",
    ]);
  });
  it("ninguna sin la propiedad, vacía, o con lo que no es una clave", () => {
    expect(metaKeys(undefined)).toEqual([]);
    expect(metaKeys({})).toEqual([]);
    expect(metaKeys({ [META_PROPERTIES_KEY]: "  " })).toEqual([]);
    expect(metaKeys({ [META_PROPERTIES_KEY]: "<b> a.b [[x]] BUENA" })).toEqual(["BUENA"]);
  });
});

describe("baseRepoValida", () => {
  it.each([
    ["https://forja.example", "https://forja.example"],
    ["https://forja.example/", "https://forja.example"],
    [" https://forja.example/grupo/ ", "https://forja.example/grupo"],
  ])("%j → %j", (v, b) => {
    expect(baseRepoValida(v)).toBe(b);
  });
  it.each([
    undefined,
    "",
    "http://forja.example",
    "javascript:alert(1)",
    "https://user:pw@forja.example",
    "https://forja.example/?a=1",
    "https://forja.example/#x",
    "forja.example",
  ])("no vale: %j", (v) => {
    expect(baseRepoValida(v)).toBeNull();
  });
});

describe("hrefRepo", () => {
  it("el fichero en su versión, y la línea si la hay", () => {
    expect(hrefRepo("repo:proyecto/config:guiones/run.sh@1456e69", BASE)).toBe(
      `${BASE}/proyecto/config/-/blob/1456e69/guiones/run.sh`,
    );
    expect(hrefRepo("repo:a/b/c:x/y.org@v1.2.3:42", BASE)).toBe(
      `${BASE}/a/b/c/-/blob/v1.2.3/x/y.org#L42`,
    );
  });
  it.each([
    "repo:solo:x@1456e69", // un proyecto de un segmento
    "repo:a/b:x@1456e6", // REF corta
    "repo:a/b:x@1456E69", // REF en mayúsculas
    "repo:a/b:x@main", // una rama: no es una versión fija
    "repo:a/b:x@1456e69:0", // línea 0
    "repo:a/b:../x@1456e69",
    "repo:a/b:x/./y@1456e69",
    "repo:a/..:x@1456e69",
    "repo:A/b:x@1456e69", // proyecto en mayúsculas
    "repo:a/b:/x@1456e69", // ruta absoluta
    "repo:a/b:x y@1456e69",
    "repo:a/b:x@1456e69 ",
  ])("no se entiende: %j", (v) => {
    expect(hrefRepo(v, BASE)).toBeNull();
  });
});

describe("valorEnlace", () => {
  it("id: una página de la KB, en la app; con texto, el texto", () => {
    expect(valorEnlace(`id:${UUID}`, op)).toEqual({
      texto: `id:${UUID}`,
      href: `/editor/k/nodo/${UUID}`,
    });
    expect(valorEnlace(`[[id:${UUID}][La prueba]]`, op)).toEqual({
      texto: "La prueba",
      href: `/editor/k/nodo/${UUID}`,
    });
  });

  it("repo: el fichero en la forja, aparte; con texto, el texto", () => {
    expect(
      valorEnlace("[[repo:proyecto/config:guiones/run.sh@1456e69:7][La ejecución]]", op),
    ).toEqual({
      texto: "La ejecución",
      href: `${BASE}/proyecto/config/-/blob/1456e69/guiones/run.sh#L7`,
      externo: true,
    });
  });

  it("repo: sin base en la configuración, o mal escrito: texto, sin enlace", () => {
    expect(valorEnlace("repo:a/b:x@1456e69", { ...op, baseRepo: null })).toEqual({
      texto: "repo:a/b:x@1456e69",
    });
    expect(valorEnlace("[[repo:a/b:../x@1456e69][Mal]]", op)).toEqual({ texto: "Mal" });
  });

  it("lo demás, texto: ni https: ni file: ni javascript: se siguen", () => {
    expect(valorEnlace("[[https://otra.example][Fuera]]", op)).toEqual({ texto: "Fuera" });
    expect(valorEnlace("[[javascript:alert(1)]]", op)).toEqual({ texto: "javascript:alert(1)" });
    expect(valorEnlace("  probado  ", op)).toEqual({ texto: "probado" });
    expect(valorEnlace("id:dos palabras", op)).toEqual({ texto: "id:dos palabras" });
  });
});

describe("lineaMeta", () => {
  const pagina = {
    ID: UUID,
    VIGENCIA: "en-vigor",
    fuente: "[[repo:proyecto/config:guiones/run.sh@1456e69][La ejecución]]",
    VACIA: "   ",
    OTRA: "no se pide",
  };

  it("las que pide la portada, en su orden y sin mirar mayúsculas; cada valor, enlace si lo es", () => {
    expect(lineaMeta(pagina, ["FUENTE", "VIGENCIA", "VACIA", "NO_ESTA"], op)).toEqual([
      {
        clave: "fuente",
        valor: {
          texto: "La ejecución",
          href: `${BASE}/proyecto/config/-/blob/1456e69/guiones/run.sh`,
          externo: true,
        },
      },
      { clave: "VIGENCIA", valor: { texto: "en-vigor" } },
    ]);
  });

  it("sin claves, ninguna (la portada no pide nada: no hay línea)", () => {
    expect(lineaMeta(pagina, [], op)).toEqual([]);
  });

  it("un valor largo se lee solo hasta MAX_VALOR", () => {
    const largo = "x".repeat(MAX_VALOR + 50);
    expect(lineaMeta({ A: largo }, ["A"], op)[0]?.valor.texto).toHaveLength(MAX_VALOR);
  });
});
