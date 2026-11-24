// SPDX-License-Identifier: GPL-3.0-or-later
// Qué rutas llegan al demonio y cómo se arman (src/servicio/bff/rutas.ts).
import { describe, expect, it } from "vitest";
import { esId, leerRuta, urlAlDemonio, type Ruta } from "../../src/servicio/bff/rutas.ts";

const DEMONIO = new URL("https://demonio.example:8443");
const al = (r: Ruta | null) => (r === null ? null : urlAlDemonio(DEMONIO, r).href);

describe("leerRuta: solo las formas, partidas en crudo", () => {
  it("una página, una etiqueta y la hoja", () => {
    expect(leerRuta("/kb/mi-kb/1a2b")).toEqual({ tipo: "pagina", kb: "mi-kb", id: "1a2b" });
    expect(leerRuta("/kb/mi-kb/tags/borrador")).toEqual({
      tipo: "etiqueta",
      kb: "mi-kb",
      etiqueta: "borrador",
    });
    expect(leerRuta("/site-assets/palette-0123456789abcdef.css")).toEqual({
      tipo: "hoja",
      nombre: "palette-0123456789abcdef.css",
    });
  });
  it("la portada (con su barra), el índice de etiquetas y la hoja base (MAE #988)", () => {
    expect(leerRuta("/kb/mi-kb/")).toEqual({ tipo: "portada", kb: "mi-kb" });
    expect(al(leerRuta("/kb/mi-kb/"))).toBe("https://demonio.example:8443/kb/mi-kb/");
    expect(leerRuta("/kb/mi-kb/tags")).toEqual({ tipo: "etiquetas", kb: "mi-kb" });
    expect(al(leerRuta("/kb/mi-kb/tags"))).toBe("https://demonio.example:8443/kb/mi-kb/tags");
    expect(leerRuta("/site-assets/base-0123456789abcdef.css")).toEqual({
      tipo: "hoja",
      nombre: "base-0123456789abcdef.css",
    });
  });
  it("el explorador (MAE #1007): kb/<kb-id>/explorer.json, tal cual; nunca una página que se llame así", () => {
    expect(leerRuta("/kb/mi-kb/explorer.json")).toEqual({ tipo: "explorador", kb: "mi-kb" });
    expect(al(leerRuta("/kb/mi-kb/explorer.json"))).toBe(
      "https://demonio.example:8443/kb/mi-kb/explorer.json",
    );
    for (const ruta of [
      "/kb/mi-kb/%65xplorer.json",
      "/kb/mi-kb/explorer%2Ejson",
      "/kb/mi-kb/explorer.json/",
      "/kb/mi-kb/tags/explorer.json/x",
      "/kb/MI-KB/explorer.json",
      "/kb/explorer.json",
    ])
      expect(leerRuta(ruta), ruta).toBeNull();
  });
  it("los guiones del sitio (MAE #1002): el enrutador y el de antes de pintar", () => {
    for (const nombre of ["router-0123456789abcdef.js", "prepaint-fedcba9876543210.js"]) {
      expect(leerRuta(`/site-assets/${nombre}`)).toEqual({ tipo: "hoja", nombre });
      expect(al(leerRuta(`/site-assets/${nombre}`))).toBe(
        `https://demonio.example:8443/site-assets/${nombre}`,
      );
    }
  });
  it("sin la barra, la portada no es una ruta: el demonio de antes de #988 contestaría su sonda", () => {
    expect(leerRuta("/kb/mi-kb")).toBeNull();
    expect(leerRuta("/kb/mi-kb?x=/")).toBeNull();
  });
  it("la consulta no cuenta y no se manda", () => {
    expect(al(leerRuta("/kb/k/n?x=1"))).toBe("https://demonio.example:8443/kb/k/n");
  });
  it("%2F es parte del id; una «/» de verdad es otro tramo, y la 404", () => {
    expect(leerRuta("/kb/k/a%2Fb")).toEqual({ tipo: "pagina", kb: "k", id: "a/b" });
    expect(leerRuta("/kb/k/a/b")).toBeNull();
  });
  it.each([
    ["/KB/k/n"],
    ["//kb/k/n"],
    ["/kb//k/n"],
    ["/kb/k/n/"],
    ["/kb/k"],
    ["/kb/"],
    ["kb/k/n"],
    ["/kb/K/n"],
    ["/kb/-k/n"],
    ["/kb/k_b/n"],
    [`/kb/${"a".repeat(64)}/n`],
    ["/kb/k/index.json"],
    ["/kb/k/tags/"],
    ["/kb/k/tags/a/b"],
    ["/kb/k/tags/a%20b"],
    ["/kb/k/tags/a.b"],
    ["/kb/k/."],
    ["/kb/k/.."],
    ["/kb/k/%2e%2e"],
    ["/kb/k/%2E"],
    ["/kb/k/..."],
    ["/kb/k/a%20b"],
    ["/kb/k/a%09b"],
    ["/kb/k/a%00b"],
    ["/kb/k/a%C2%A0b"],
    ["/kb/k/a%E2%80%AEb"],
    ["/kb/k/a%EF%BB%BFb"],
    ["/kb/k/%E3%80%80"],
    ["/kb/k/%ff"],
    ["/kb/k/%ED%A0%80"],
    ["/kb/k/%"],
    ["/kb/k/a b"],
    ["/kb/k/á"],
    ["/kb/K/"],
    ["/kb/-k/"],
    ["/kb//"],
    ["/kb/%2e/"],
    ["/kb/%2E%2E/"],
    ["/kb/%2e/tags"],
    ["/kb/k/%74ags"],
    ["/kb/k//"],
    ["/site-assets/palette-0123.css"],
    [`/site-assets/palette-${"0".repeat(64)}.css`],
    ["/site-assets/palette-0123456789abcdef0.css"],
    ["/site-assets/base-0123456789abcde.css"],
    ["/site-assets/router-0123456789abcdef.css"],
    ["/site-assets/palette-0123456789abcdef.js"],
    ["/site-assets/router-0123456789ABCDEF.js"],
    ["/site-assets/router-0123456789abcde.js"],
    ["/site-assets/prepaint-0123456789abcdef0.js"],
    ["/site-assets/routerx-0123456789abcdef.js"],
    ["/site-assets/router-0123456789abcdef.mjs"],
    ["/site-assets/otro-0123456789abcdef.js"],
    ["/site-assets/otro-0123456789abcdef.css"],
    ["/site-assets/palette-0123456789ABCDEF.css"],
    ["/site-assets/otra.css"],
    ["/site-assets/x/palette-0123456789abcdef.css"],
    ["/"],
    [""],
  ])("%s no es una ruta", (u) => {
    expect(leerRuta(u)).toBeNull();
  });
});

describe("esId: la regla del demonio (mae_site::address::refused_in_id)", () => {
  it("admite lo que llevan los id de MAE, los de unión incluidos", () => {
    for (const id of ["kb:titulo/uno", "predicado?", "mutador!", "a+b@c#d%e", "ñandú", "a\u200Db"])
      expect(esId(id), id).toBe(true);
  });
  it("512 bytes sí, 513 no (bytes, no caracteres)", () => {
    expect(esId("é".repeat(256))).toBe(true);
    expect(esId("é".repeat(256) + "a")).toBe(false);
  });
});

describe("urlAlDemonio: cada tramo, entero, uno solo", () => {
  it.each([
    ["/kb/k/a%2Fb", "/kb/k/a%2Fb"],
    ["/kb/k/a%2F..%2Fb", "/kb/k/a%2F..%2Fb"],
    ["/kb/k/a%3Fb%23c", "/kb/k/a%3Fb%23c"],
    ["/kb/k/a%25b", "/kb/k/a%25b"],
    ["/kb/k/a%252Fb", "/kb/k/a%252Fb"],
    ["/kb/k/a%5Cb", "/kb/k/a%5Cb"],
    ["/kb/k/a%E2%88%95b", "/kb/k/a%E2%88%95b"],
    ["/kb/k/..a", "/kb/k/..a"],
    ["/kb/k/tags/%E0%A4%95%E0%A4%BF", "/kb/k/tags/%E0%A4%95%E0%A4%BF"],
  ])("%s llega como %s", (u, ruta) => {
    expect(al(leerRuta(u))).toBe(`https://demonio.example:8443${ruta}`);
  });
  it("una etiqueta en NFD llega en NFD", () => {
    const nfd = "e\u0301";
    const r = leerRuta(`/kb/k/tags/${encodeURIComponent(nfd)}`);
    expect(r).toEqual({ tipo: "etiqueta", kb: "k", etiqueta: nfd });
  });
  it("siempre al origen configurado, aunque el id parezca una URL", () => {
    const u = urlAlDemonio(DEMONIO, { tipo: "pagina", kb: "k", id: "//otro.example/x" });
    expect(u.origin).toBe("https://demonio.example:8443");
  });
  it("lanza si el analizador de URL cambiaría la ruta (un tramo de puntos)", () => {
    expect(() => urlAlDemonio(DEMONIO, { tipo: "pagina", kb: "k", id: ".." })).toThrow();
  });
  it("lanza con un origen que no es http ni https", () => {
    expect(() =>
      urlAlDemonio(new URL("file:///x"), { tipo: "pagina", kb: "k", id: "n" }),
    ).toThrow();
  });
});
