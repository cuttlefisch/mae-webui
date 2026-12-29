// SPDX-License-Identifier: GPL-3.0-or-later
// La frontera de seguridad de la página del lector: el cuerpo que compone mae-org entra
// en la página sin el marco aislado de la vista previa, así que lo que sale de componer() tiene que
// quedarse dentro de una lista cerrada de etiquetas, atributos y destinos, venga lo que venga en el
// texto del nodo o en el mapa de enlaces (identificadores y títulos, que escribe cualquier editor).
//
// La lista y su comprobación están en src/mae-org/lista-cerrada.ts (la usa también componer()).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { componer } from "../../src/mae-org/componer";
import { mapaDeEnlaces } from "../../src/mae-org/enlaces";
import { comprobarHtml } from "../../src/mae-org/lista-cerrada";
import { maeOrg } from "./maeorg";
import { veces } from "../comun/casos.ts";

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
  // Los parámetros de un bloque especial salen en data-org-params (mae-org v0.6.0).
  "#+begin_details \"><script>alert(1)</script> onclick=alert(1) 'x\n<b>x</b>\n#+end_details\n",
  // [[id:X::#C]] va al ancla de C en la página de X (mae-org v0.10.0).
  '[[id:hostil::#"><script>]] [[id:hostil::#a b][d]] [[id:javascript:alert(1)::#c]]\n',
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

  it("un enlace a un nodo que la KB no tiene (no publicado) sale como texto: ni enlace ni su identificador", () => {
    // Un enlace a un nodo que la KB no tiene no puede decir ni cómo se llama. El demonio compone sus páginas con el mismo compositor de MAE.
    const ocultos = ["nota:reservada", "nota:hueco-7", "idea:contexto", "lista:otra"];
    const texto = ocultos
      .map((id, i) => (i % 2 === 0 ? `[[id:${id}][texto ${String(i)}]]` : `[[id:${id}]]`))
      .join(" ");
    const { html } = componer(maeOrg, { texto: `* T\n${texto}\n`, enlaces: ENLACES });
    for (const id of ocultos) {
      expect(html).not.toContain(id);
      expect(html).not.toContain(encodeURIComponent(id));
    }
    expect(html).not.toContain("<a ");
    expect(html.match(/class="org-unresolved"/g)).toHaveLength(ocultos.length);
    expect(html).toContain("texto 0");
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

  it("una nota llamada dos veces (fnr-1-2) y un bloque con parámetros (data-org-params) caben en la lista", () => {
    const { html } = componer(maeOrg, {
      texto:
        "Uno[fn:1] y dos[fn:1].\n\n#+begin_details En Windows\nx\n#+end_details\n\n[fn:1] La nota.\n",
      enlaces: ENLACES,
    });
    expect(html).toContain('id="fnr-1-2"');
    expect(html).toContain('data-org-params="En Windows"');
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
      // Sin semilla fija: una mezcla hostil nueva en cada vuelta (FC_SEED repite una).
      { numRuns: veces(300) },
    );
  });

  // mae-org v0.15.0 (ADR-125 B3 de MAE): un enlace a una página en la papelera, con el título que
  // tenía (kb/query.titles, deleted; desde MAE v0.14.291 lo da componer(), con `borradas`). Cualquier
  // editor escribe ese título y cualquier identificador: lo que sale tiene que caber en la lista.
  const BORRADA = "5f0c2a9e-8d1b-4c3e-9a7f-2b6d4e8c1a03";
  it("un enlace a una página en la papelera: span.org-unresolved con data-state=deleted y su último título, escapado", () => {
    const { html } = componer(maeOrg, {
      texto: `Ver [[id:${BORRADA}]] y [[id:${BORRADA}][la otra]].\n`,
      enlaces: {},
      borradas: { [BORRADA]: '<script>alert("x")</script> & más' },
    });
    expect(html).toContain(
      // Texto, no un atributo: < > & escapados; las comillas no hace falta.
      '<span class="org-unresolved" data-state="deleted">&lt;script&gt;alert("x")&lt;/script&gt; &amp; más</span>',
    );
    expect(html).toContain('<span class="org-unresolved" data-state="deleted">la otra</span>');
  });

  it("sin borradas, el mismo enlace sale sin resolver, sin data-state (como antes de la papelera)", () => {
    const { html } = componer(maeOrg, { texto: `[[id:${BORRADA}][d]]\n`, enlaces: {} });
    expect(html).not.toContain("data-state");
    expect(html).toContain('class="org-unresolved"');
  });

  it("una página que está en el mapa de enlaces está viva aunque también venga en la papelera", () => {
    const { html } = componer(maeOrg, {
      texto: `[[id:${BORRADA}]]\n`,
      enlaces: { [BORRADA]: { href: "/kb/x/p", title: "Viva" } },
      borradas: { [BORRADA]: "Borrada" },
    });
    expect(html).toContain('href="/kb/x/p"');
    expect(html).not.toContain("deleted");
  });

  it("un identificador y un título cualquiera en la papelera salen dentro de la lista", () => {
    const texto = fc.oneof(fc.constantFrom(...HOSTILES), fc.string({ maxLength: 80 }));
    const id = fc.oneof(
      fc.constant(BORRADA),
      fc.constant("__proto__"),
      fc.string({ minLength: 1, maxLength: 40 }),
    );
    fc.assert(
      fc.property(id, texto, fc.boolean(), (i, t, conDescripcion) => {
        const enlace = conDescripcion ? `[[id:${i}][d]]` : `[[id:${i}]]`;
        const { html } = componer(maeOrg, {
          texto: `${enlace}\n`,
          enlaces: {},
          borradas: Object.fromEntries([[i, t]]),
        });
        comprobarHtml(html);
      }),
      { numRuns: veces(300) },
    );
  });

  it("un mapa de la papelera mal formado es un error de mae-org, no un mapa vacío", () => {
    expect(() =>
      maeOrg.renderHtml({
        text: `[[id:${BORRADA}]]\n`,
        resolver: { deleted: { [BORRADA]: 7 } as unknown as Record<string, string> },
      }),
    ).toThrow();
  });
});
