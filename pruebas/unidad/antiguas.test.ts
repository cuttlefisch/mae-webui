// SPDX-License-Identifier: GPL-3.0-or-later
// Las direcciones del sitio de antes (antiguas.ts): cada forma que servía, a su
// página del lector; lo demás, nada (el lector y su 404).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { redireccionAntigua } from "../../src/servicio/bff/antiguas.ts";
import { leerMapaAntiguas } from "../../src/servicio/bff/rutas-antiguas.ts";

const KB = "0eecc885-b0f2-49e0-982d-e3918374cded";
const OTRA = "otra-kb";
const O = { porOmision: KB, kbs: [OTRA] };
const ID = "5e1ec70a-0000-4000-8000-0000000018a2";

describe("las formas del sitio de antes", () => {
  it("/<id>, la de los enlaces compartidos (de una página o de un apartado): la KB por omisión", () => {
    expect(redireccionAntigua(`/${ID}`, O)).toBe(`/kb/${KB}/${ID}`);
    // La consulta no pasa; el fragmento no llega nunca al servidor.
    expect(redireccionAntigua(`/${ID}?utm=x`, O)).toBe(`/kb/${KB}/${ID}`);
  });

  it("/<kb>/<id> («Copiar enlace»): la de omisión y las de la lista; /<kb>/, su portada", () => {
    expect(redireccionAntigua(`/${KB}/${ID}`, O)).toBe(`/kb/${KB}/${ID}`);
    expect(redireccionAntigua(`/${OTRA}/${ID}`, O)).toBe(`/kb/${OTRA}/${ID}`);
    expect(redireccionAntigua(`/${KB}/`, O)).toBe(`/kb/${KB}/`);
    // Una KB que no está en la lista: nada (puede ser una carpeta del sitio de antes).
    expect(redireccionAntigua(`/carpeta/${ID}`, O)).toBeNull();
  });

  it("/tags y /tags/<etiqueta>: los de la KB por omisión", () => {
    expect(redireccionAntigua("/tags", O)).toBe(`/kb/${KB}/tags`);
    expect(redireccionAntigua("/tags/", O)).toBe(`/kb/${KB}/tags`);
    expect(redireccionAntigua("/tags/ejemplo", O)).toBe(`/kb/${KB}/tags/ejemplo`);
    expect(redireccionAntigua("/tags/%C3%A1mbito", O)).toBe(`/kb/${KB}/tags/%C3%A1mbito`);
  });

  it("cada tramo, codificado entero como uno solo (rutaDelLector): sin normalizar nada", () => {
    expect(redireccionAntigua("/paso%3A1", O)).toBe(`/kb/${KB}/paso%3A1`);
    expect(redireccionAntigua("/a%2Fb", O)).toBe(`/kb/${KB}/a%2Fb`);
  });
});

describe("lo que no es del sitio de antes no se toca", () => {
  it("las rutas de este servidor, la raíz y lo que no tiene forma", () => {
    for (const url of [
      "/",
      "/kb",
      `/kb/${KB}/${ID}`,
      "/_",
      "/_/entrar",
      "/site-assets",
      `/${KB}/${ID}/mas`,
      `/a/b/c`,
      "",
      "sin-barra",
    ])
      expect(redireccionAntigua(url, O), url).toBeNull();
  });

  it("un id que el lector no admite: un reservado, un control, UTF-8 roto, «..»", () => {
    for (const url of [
      "/explorer.json",
      "/index.json",
      "/site",
      "/%00",
      "/%E2%80%AE",
      "/%FF",
      "/..",
      "/.",
      `/${KB}/explorer.json`,
      `/${KB}/..`,
      "/tags/a%20b",
    ])
      expect(redireccionAntigua(url, O), url).toBeNull();
  });

  it("sin la KB por omisión, ni /<id> ni /tags; /<kb>/<id> sigue, con su lista", () => {
    const sin = { kbs: [OTRA] };
    expect(redireccionAntigua(`/${ID}`, sin)).toBeNull();
    expect(redireccionAntigua("/tags/ejemplo", sin)).toBeNull();
    expect(redireccionAntigua(`/${OTRA}/${ID}`, sin)).toBe(`/kb/${OTRA}/${ID}`);
    expect(redireccionAntigua(`/${ID}`, {})).toBeNull();
  });
});

describe("los peligros de una redirección (Location siempre una ruta de este origen, bajo /kb/)", () => {
  /** Lo que haría el navegador con la Location: la URL resuelta sobre este origen. */
  const resuelta = (loc: string) => new URL(loc, "https://servidor.example");

  it("«//otro» y su forma codificada: nunca una URL sin esquema (de otro origen)", () => {
    expect(redireccionAntigua("//evil.example", O)).toBeNull();
    expect(redireccionAntigua("//evil.example/x", O)).toBeNull();
    expect(redireccionAntigua("/%2F%2Fevil.example", O)).toBe(`/kb/${KB}/%2F%2Fevil.example`);
    expect(redireccionAntigua("/%5C%5Cevil.example", O)).toBe(`/kb/${KB}/%5C%5Cevil.example`);
    expect(resuelta(`/kb/${KB}/%2F%2Fevil.example`).origin).toBe("https://servidor.example");
  });

  it("un salto de línea en el id (%0d%0a): ninguna redirección, así que ninguna cabecera", () => {
    for (const url of [
      "/a%0d%0aSet-Cookie:%20x=1",
      "/%0d%0a",
      `/${KB}/a%0aLocation:%20https://evil.example`,
      "/tags/a%0d%0ab",
    ])
      expect(redireccionAntigua(url, O), url).toBeNull();
  });

  it("«..» codificado o una barra invertida: codificados en la Location, que el navegador no saca de /kb", () => {
    expect(redireccionAntigua("/..%2F..%2Fkb", O)).toBe(`/kb/${KB}/..%2F..%2Fkb`);
    expect(redireccionAntigua("/a\\b", O)).toBe(`/kb/${KB}/a%5Cb`);
    expect(redireccionAntigua("/..\\..\\_", O)).toBe(`/kb/${KB}/..%5C..%5C_`);
    for (const loc of [`/kb/${KB}/..%2F..%2Fkb`, `/kb/${KB}/a%5Cb`, `/kb/${KB}/..%5C..%5C_`])
      expect(resuelta(loc).pathname, loc).toBe(loc);
  });

  it("lo mismo desde el mapa: el destino se codifica igual", () => {
    const mapa = leerMapaAntiguas(
      JSON.stringify({ schema: 1, rutas: { "/x": { kb: KB, id: "//evil.example\\a" } } }),
    );
    expect(redireccionAntigua("/x", { mapa })).toBe(`/kb/${KB}/%2F%2Fevil.example%5Ca`);
  });

  it("propiedad: con cualquier ruta, o nada, o una Location que el navegador deja tal cual bajo /kb/<kb>/", () => {
    const tramo = fc.oneof(
      fc.string({ unit: "grapheme" }),
      fc.constantFrom("..", ".", "%2F", "%2E%2E", "%5C", "\\", "%0d%0a", "", "tags", "kb", "_", KB),
      fc.string().map((t) => encodeURIComponent(t)),
    );
    fc.assert(
      fc.property(fc.array(tramo, { maxLength: 4 }), fc.boolean(), (tramos, barra) => {
        const url = `${barra ? "/" : ""}${tramos.join("/")}`;
        const loc = redireccionAntigua(url, O);
        if (loc === null) return;
        expect(loc).toMatch(/^\/kb\/[a-z0-9-]+\/[A-Za-z0-9\-_.!~*'()%/]*$/);
        expect(loc.startsWith(`/kb/${KB}/`) || loc.startsWith(`/kb/${OTRA}/`)).toBe(true);
        expect(loc).not.toContain("//");
        const u = resuelta(loc);
        expect([u.origin, u.pathname, u.search, u.hash]).toEqual([
          "https://servidor.example",
          loc,
          "",
          "",
        ]);
      }),
      { numRuns: 2000 },
    );
  });
});
