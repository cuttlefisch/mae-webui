// SPDX-License-Identifier: GPL-3.0-or-later
// La frontera de seguridad de la página del lector: el cuerpo que compone mae-org entra
// en la página sin el marco aislado de la vista previa, así que lo que sale de componer() tiene que
// quedarse dentro de una lista cerrada de etiquetas, atributos y destinos, venga lo que venga en el
// texto del nodo o en el mapa de enlaces (identificadores y títulos, que escribe cualquier editor).
//
// La comprobación es estricta a propósito: un "<" que no abre una etiqueta conocida, bien formada,
// es un fallo, aunque fuera inofensivo. Así una salida que no se entiende no pasa nunca.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { componer } from "../../src/mae-org/componer";
import { mapaDeEnlaces } from "../../src/mae-org/enlaces";
import { maeOrg } from "./maeorg";

// mae-org v0.3.0, shared/org/src/render/tree.rs: Tag, ATTRIBUTES y CLASSES; hasta v0.5.1 (la fijada)
// solo cambia el ancla de un encabezado sin título, h--untitled (vendor/mae-org/PROCEDENCIA.org). Si mae-org añade algo, esta prueba cae y
// se revisa antes de que llegue a la página.
const ETIQUETAS = new Set(
  (
    "a blockquote br caption code dd del div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr img li " +
    "ol p pre section span strong sub sup table tbody td th thead time tr ul"
  ).split(" "),
);
const ATRIBUTOS: Record<string, readonly string[]> = {
  "*": ["class", "id"],
  a: ["href", "data-org-rel", "data-org-w", "data-org-c"],
  // Sin imágenes en la composición (componer() no las pide): ni src.
  img: ["alt"],
  li: ["value"],
  th: ["scope"],
  div: ["data-org-block"],
};
const CLASE = /^(org-[a-z0-9-]+|language-[A-Za-z0-9_+#.-]+)$/;
// Los id que da mae-org (mae-org.d.ts, Rendered.nodes[].anchor): id-…, cid-… y h-… (de un nodo o
// un encabezado), t-N, r-N, fn-N y fnr-N. Con prefijo fijo, un id del cuerpo nunca coincide con el
// de un elemento de la página ni tapa una variable global (window.fetchData, por ejemplo). Un
// encabezado sin título es h--untitled, y los que se repiten h--untitled--2… (mae-org 0.5.0; antes,
// "h" a secas).
const ID = /^(?:(?:id|cid|h)-.+|(?:t|r|fn|fnr)-[0-9]+)$/;
// Una ruta propia o un ancla, en CRUDO: solo lo que deja encodeURIComponent más "/" y "#", sin
// entidades. Una entidad que el navegador entiende y esta prueba no ("/&sol;x", "/&Tab;/x",
// "/&#47x" sin punto y coma) haría de "/…" un "//…" de otro sitio.
const RUTA_PROPIA = /^[/#][A-Za-z0-9%._~!$'()*+,;=:@/-]*$/;
const ETIQUETA = /<(\/?)([a-z][a-z0-9]*)((?:\s+[a-z][a-z0-9-]*="[^"<>]*")*)\s*(\/?)>/y;
const ATRIBUTO = /\s+([a-z][a-z0-9-]*)="([^"<>]*)"/g;

function desescapar(v: string): string {
  return v
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#([0-9]+);/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Un href que la página puede llevar: http, https, mailto, #ancla o una ruta propia (/…, no //). */
function hrefSeguro(crudo: string): boolean {
  const v = desescapar(crudo);
  // El navegador quita espacios y controles de los extremos y tabuladores y saltos de dentro.
  // eslint-disable-next-line no-control-regex
  const limpio = v.replace(/^[\u0000- ]+|[\u0000- ]+$/g, "").replace(/[\t\n\r]/g, "");
  if (/^(https?:|mailto:)/i.test(limpio)) return true;
  // Lo demás solo si es una ruta propia o un ancla tal cual, sin nada que el navegador traduzca, y
  // sin un tramo "." o ".." (también %2E): el navegador lo quita, y "/.." es la raíz.
  if (!RUTA_PROPIA.test(crudo) || crudo.startsWith("//")) return false;
  if (crudo.startsWith("#")) return true;
  return (
    crudo
      .split(/[?#]/)[0]
      ?.split("/")
      .every((t) => !/^(?:\.|%2e){1,2}$/i.test(t)) === true
  );
}

/** Lanza si el HTML se sale de la lista; si no, devuelve cuántas etiquetas vio. */
export function comprobarHtml(html: string): number {
  let etiquetas = 0;
  let i = html.indexOf("<");
  while (i !== -1) {
    ETIQUETA.lastIndex = i;
    const m = ETIQUETA.exec(html);
    if (!m) throw new Error(`"<" que no abre una etiqueta conocida: ${html.slice(i, i + 40)}`);
    const [, , nombre = "", attrs = ""] = m;
    if (!ETIQUETAS.has(nombre)) throw new Error(`etiqueta fuera de la lista: ${nombre}`);
    for (const [, a = "", valor = ""] of attrs.matchAll(ATRIBUTO)) {
      const permitidos = [...(ATRIBUTOS["*"] ?? []), ...(ATRIBUTOS[nombre] ?? [])];
      if (!permitidos.includes(a)) throw new Error(`atributo fuera de la lista: ${nombre}[${a}]`);
      if (a === "href" && !hrefSeguro(valor)) throw new Error(`href no seguro: ${valor}`);
      if (a === "id" && !ID.test(valor)) throw new Error(`id fuera de los de mae-org: ${valor}`);
      if (a === "class") {
        for (const c of valor.split(" ")) if (!CLASE.test(c)) throw new Error(`clase: ${c}`);
      }
    }
    etiquetas++;
    i = html.indexOf("<", ETIQUETA.lastIndex);
  }
  return etiquetas;
}

// Enlaces a los nodos de identificador o título hostil (ENLACES, abajo), con el identificador tal
// cual: el de las comillas también.
const ENLACES_HOSTILES = '[[id:titulo-hostil]] [[id:nodo-raro"><script>]] [[id:.]] [[id:..][d]]\n';

// Trozos hostiles: HTML crudo en todas las formas que org conoce, esquemas peligrosos, atributos
// de evento, entidades, controles, y enlaces a nodos con identificadores y títulos hostiles.
const HOSTILES = [
  "#+HTML: <script>alert(1)</script>\n",
  "#+html: <img src=x onerror=alert(1)>\n",
  "#+BEGIN_EXPORT html\n<script>alert(1)</script>\n#+END_EXPORT\n",
  "#+begin_export HTML\n<iframe src=//x></iframe>\n#+end_export\n",
  "texto @@html:<b onclick=alert(1)>x</b>@@ y\n",
  "#+ATTR_HTML: :onclick alert(1) :style color:red\nUn párrafo.\n",
  "#+ATTR_HTML: :src javascript:alert(1)\n[[https://x.example/a.png]]\n",
  "[[https://x.example/a.png]]\n",
  "[[javascript:alert(1)][x]]\n",
  "[[JaVaScRiPt:alert(1)][x]]\n",
  "[[ javascript:alert(1)][x]]\n",
  "[[java\tscript:alert(1)][x]]\n",
  "[[data:text/html,<script>alert(1)</script>][x]]\n",
  "[[vbscript:msgbox(1)][x]]\n",
  "[[file:/etc/passwd][x]]\n",
  "[[//x.example/][x]]\n",
  '[[https://x.example/"onmouseover="alert(1)][x]]\n',
  "[[https://x.example/<script>][x]]\n",
  "[[mailto:a@x.example?body=<script>][x]]\n",
  '[[#"><script>alert(1)</script>][x]]\n',
  "<script>alert(1)</script> en el texto\n",
  "&lt;script&gt; &#60;script&#62; &#x3c;b&#x3e;\n",
  "* Título <b onclick=alert(1)>x</b> :etiqueta<i>:\n",
  "| <script> | celda |\n|---+---|\n| a | b |\n",
  "#+BEGIN_SRC html\n<script>alert(1)</script>\n#+END_SRC\n",
  "#+BEGIN_SRC javascript\nalert('</code></pre><script>')\n#+END_SRC\n",
  "~<script>~ =<b>= src_html{<script>}\n",
  "[fn:1] nota con <script>\n\nRef[fn:1] y [fn::<b>en línea</b>]\n",
  "#+BEGIN_QUOTE\n<script>\n#+END_QUOTE\n#+BEGIN_<b>\nx\n#+END_<b>\n",
  "{{{x(<script>)}}} {{{time(<b>)}}}\n",
  "[[id:hostil][d]] [[id:hostil]] [[id:javascript:alert(1)]] [[id:/\\x.example]]\n",
  ENLACES_HOSTILES,
  '[cite:@<script>] <<<radio <b>>>> <<objetivo"x>>\n',
  "- [ ] <b>casilla</b>\n- [@5] <i>uno</i>\n",
  ":PROPERTIES:\n:ID: <script>\n:END:\n",
  "\u0000\u0001\u001b[31m controles ‮ invertido\n",
  // Una macro que se expande a HTML crudo, el bloque HTML antiguo y atributos HTML de org.
  "#+MACRO: crudo @@html:<script>alert(1)</script>@@\n{{{crudo}}} y {{{crudo()}}}\n",
  "#+BEGIN_HTML\n<script>alert(1)</script>\n#+END_HTML\n",
  "#+ATTR_HTML: :class x :id y\nUn párrafo.\n",
  "#+ATTR_HTML: :id fetchData\n| a |\n",
];

// Identificadores y títulos que escribe cualquiera con permiso de edición.
const ENLACES = mapaDeEnlaces([
  { id: "hostil", titulo: '<script>alert(1)</script>"' },
  { id: "javascript:alert(1)", titulo: "x" },
  { id: "/\\x.example", titulo: "y" },
  { id: "titulo-hostil", titulo: "<img src=x onerror=alert(1)>" },
  { id: 'nodo-raro"><script>', titulo: "&amp;&lt;" },
  // Sin URL posible: como tramo de ruta, el navegador los quita ("/.." sería la raíz).
  { id: ".", titulo: "Punto" },
  { id: "..", titulo: "Dos puntos" },
]);

describe("componer() no deja salir nada fuera de la lista (la frontera de la página del lector)", () => {
  it("la comprobación sí rechaza lo que tiene que rechazar (si no, la prueba no probaría nada)", () => {
    const malos = [
      "<script>alert(1)</script>",
      '<a href="javascript:alert(1)">x</a>',
      '<a href=" JAVASCRIPT:alert(1)">x</a>',
      '<a href="java&#x9;script:alert(1)">x</a>',
      '<a href="//x.example/">x</a>',
      '<a href="data:text/html,x">x</a>',
      '<p onclick="alert(1)">x</p>',
      '<img src="https://x.example/a.png" alt="">',
      '<p style="color:red">x</p>',
      '<p class="x onmouseover">x</p>',
      "<p>a < b</p>",
      "<iframe></iframe>",
      "<a href=x>sin comillas</a>",
      // Entidades que el navegador entiende y harían de la ruta "//x.example".
      '<a href="/&sol;x.example">x</a>',
      '<a href="/&bsol;x.example">x</a>',
      '<a href="/&Tab;/x.example">x</a>',
      '<a href="/&#47x.example">x</a>',
      // Tramos que el navegador quita: "/.." es la raíz.
      '<a href="/.">x</a>',
      '<a href="/..">x</a>',
      '<a href="/%2E%2e">x</a>',
      '<a href="/a/../b">x</a>',
      // Un id fuera de los prefijos de mae-org.
      '<p id="fetchData">x</p>',
      '<p id="id">x</p>',
      // "h" a secas era el de un encabezado sin título hasta mae-org 0.4.0: ya no se admite.
      '<p id="h">x</p>',
    ];
    for (const m of malos) expect(() => comprobarHtml(m), m).toThrow();
    expect(comprobarHtml('<p class="org-link"><a href="/n01">x</a> &lt;b&gt;</p>')).toBe(4);
    expect(comprobarHtml('<p id="fn-1"><a href="#fnr-1">1</a> <a href="/a%22b">y</a></p>')).toBe(6);
    expect(
      comprobarHtml('<a href="/...">x</a> <a href="/a.b">y</a> <h1 id="h--untitled"></h1>'),
    ).toBe(6);
  });

  it("cada trozo hostil, solo, sale dentro de la lista", () => {
    for (const texto of HOSTILES) {
      const { html } = componer(maeOrg, { texto, enlaces: ENLACES });
      expect(() => comprobarHtml(html), `${texto}\n→ ${html}`).not.toThrow();
    }
  });

  it("los enlaces a nodos con identificador o título hostil salen, y con su ruta propia", () => {
    const texto = `[[id:hostil][d]] [[id:javascript:alert(1)]] ${ENLACES_HOSTILES}`;
    const { html } = componer(maeOrg, { texto, enlaces: ENLACES });
    expect(comprobarHtml(html)).toBeGreaterThan(0);
    expect(html).toContain(`href="/hostil"`);
    expect(html).toContain(`href="/javascript%3Aalert(1)"`);
    expect(html).toContain(`href="/titulo-hostil"`);
    expect(html).toContain(`href="/nodo-raro%22%3E%3Cscript%3E"`);
    // "." y ".." no tienen URL: sus enlaces salen sin resolver, nunca hacia la raíz.
    expect(html).not.toMatch(/href="\/\.\.?"/);
    expect(html).not.toContain("<script");
  });

  it("los encabezados sin título salen con id h--untitled, h--untitled--2…, y la comprobación los admite", () => {
    const { html } = componer(maeOrg, { texto: "* \n* \n", enlaces: {} });
    expect(html).toContain('<h1 id="h--untitled">');
    expect(html).toContain('<h1 id="h--untitled--2">');
    expect(() => comprobarHtml(html)).not.toThrow();
  });

  it("sin imágenes: un enlace a una imagen sale como enlace, nunca con src", () => {
    const { html } = componer(maeOrg, { texto: "[[https://x.example/a.png]]\n", enlaces: {} });
    expect(html).toContain('href="https://x.example/a.png"');
    expect(html).not.toContain("src=");
  });

  it("cualquier mezcla de trozos hostiles sale dentro de la lista", () => {
    const trozo = fc.constantFrom(
      ...HOSTILES,
      "texto ",
      "\n",
      "* ",
      "[[",
      "]]",
      "<",
      ">",
      '"',
      "&",
    );
    fc.assert(
      fc.property(fc.array(trozo, { maxLength: 30 }), (trozos) => {
        const { html } = componer(maeOrg, { texto: trozos.join(""), enlaces: ENLACES });
        comprobarHtml(html);
      }),
      { numRuns: 300, seed: 2026_11_09 },
    );
  });
});
