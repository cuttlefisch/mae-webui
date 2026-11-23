// SPDX-License-Identifier: GPL-3.0-or-later
// Las páginas propias del servidor (src/servicio/html.ts): la 404, el 502, entrar y salir. Como se
// hace una página de error: el título con el nombre del sitio, la lengua, la cabecera del sitio fuera
// de <main>, un h1 y fuera de los índices. El nombre del sitio es el del paquete, nunca el de una KB.
import { describe, expect, it } from "vitest";
import { NO_EXISTE, paginaPropia, SITIO } from "../../src/servicio/html.ts";

/** Un trozo del HTML de paginaPropia, por una expresión (no hay analizador de HTML entre las dependencias). */
const en = (h: string, re: RegExp) => re.exec(h)?.[1];

describe("paginaPropia", () => {
  it("«<título> — mae-web», lang=es, la cabecera del sitio antes de <main>, un h1 y noindex", () => {
    const h = paginaPropia("No existe");
    expect(SITIO).toBe("mae-web");
    expect(h.startsWith("<!doctype html>")).toBe(true);
    expect(en(h, /<html lang="([^"]*)"/)).toBe("es");
    expect(en(h, /<title>([^<]*)<\/title>/)).toBe("No existe — mae-web");
    expect(en(h, /<body><header>([^<]*)<\/header><main>/)).toBe("mae-web");
    expect(h.match(/<h1>/g)).toHaveLength(1);
    expect(en(h, /<h1>([^<]*)<\/h1>/)).toBe("No existe");
    expect(h).toContain('<meta name="robots" content="noindex">');
    expect(h).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
  });
  it("el título se escapa, en <title> y en el h1", () => {
    const h = paginaPropia(`<script>"x"&'y'`);
    expect(h).not.toContain("<script>");
    expect(en(h, /<title>([^<]*)<\/title>/)).toBe(
      "&lt;script&gt;&quot;x&quot;&amp;&#39;y&#39; — mae-web",
    );
  });
});

describe("lo que ya viene escapado", () => {
  it("el cuerpo y la cabeza pasan tal cual, en su sitio; el título, escapado, no los toca", () => {
    const h = paginaPropia(
      "<b>",
      "<p>cuerpo</p>",
      '<meta http-equiv="refresh" content="0;url=/x">',
    );
    expect(h).toContain('<meta name="robots" content="noindex"><meta http-equiv="refresh"');
    expect(h).toContain("<h1>&lt;b&gt;</h1><p>cuerpo</p></main>");
    expect(h).not.toContain("<b>");
  });
});

describe("la 404", () => {
  it("una sola, con el nombre del sitio y una línea que vale para todos los casos", () => {
    expect(en(NO_EXISTE, /<title>([^<]*)<\/title>/)).toBe("No existe — mae-web");
    expect(NO_EXISTE).toContain("<p>Esta página no existe, o no la puedes leer.</p>");
    // Ni un enlace ni un script: nada que dependa de quién pregunta ni de qué.
    expect(NO_EXISTE).not.toMatch(/<a\b|<script\b|<link\b/i);
  });
});
