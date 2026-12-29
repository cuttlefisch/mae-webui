// SPDX-License-Identifier: GPL-3.0-or-later
// Las imágenes de una página (src/mae-org/adjuntos.ts y su paso por componer() y la lista cerrada):
// un [[attachment:NOMBRE]] del nodo se ve como la imagen de su adjunto, pedida a este servidor en la
// ruta de su KB; uno que el nodo no tiene sale «missing»; y ninguna otra imagen (de otra KB, de otro
// sitio, data:) entra en la página.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  adjuntosDe,
  mapaDeAdjuntos,
  rutaDeAdjunto,
  type Adjuntos,
} from "../../src/mae-org/adjuntos";
import { componer } from "../../src/mae-org/componer";
import { comprobarHtml, FueraDeLista } from "../../src/mae-org/lista-cerrada";
import { maeOrg } from "./maeorg";
import { veces } from "../comun/casos.ts";

const KB = "kb-uno";
const SHA_PNG = "a".repeat(64);
const SHA_SVG = "b".repeat(64);
const SHA_PDF = "c".repeat(64);
/** Como los da kb/query.get (daemon/src/kb_query_node_fields.rs): con size y url, que no se usan. */
const DEL_DEMONIO = [
  { name: "foto.png", sha256: SHA_PNG, size: 10, media_type: "image/png", url: "/x" },
  { name: "plano.svg", sha256: SHA_SVG, size: 10, media_type: "image/svg+xml", url: "/x" },
  { name: "informe.pdf", sha256: SHA_PDF, size: 10, media_type: "application/pdf", url: "/x" },
];
const ADJUNTOS = adjuntosDe(KB, DEL_DEMONIO) as Adjuntos;

describe("los adjuntos de un nodo (kb/query.get)", () => {
  it("se leen los que tienen nombre, huella y tipo con su forma; lo demás se deja fuera", () => {
    const a = adjuntosDe(KB, [
      ...DEL_DEMONIO,
      { name: "", sha256: SHA_PNG, media_type: "image/png" },
      { name: "corta.png", sha256: "abc", media_type: "image/png" },
      { name: "mayus.png", sha256: SHA_PNG.toUpperCase(), media_type: "image/png" },
      { name: "sin-tipo.png", sha256: SHA_PNG },
      null,
      "x",
    ]);
    expect(a?.lista.map((x) => x.name)).toEqual(["foto.png", "plano.svg", "informe.pdf"]);
    expect(adjuntosDe(KB, undefined)).toEqual({ kb: KB, lista: [] });
  });

  it("una KB sin la forma de un kb-id no da adjuntos (no hay ruta para sus imágenes)", () => {
    for (const kb of ["", "KB", "../x", "a/b", "a b"])
      expect(adjuntosDe(kb, DEL_DEMONIO)).toBeNull();
    expect(() => rutaDeAdjunto("../x", SHA_PNG)).toThrow(RangeError);
    expect(() => rutaDeAdjunto(KB, "../x")).toThrow(RangeError);
  });

  it("el mapa de mae-org: una imagen o un PDF, resueltos en la ruta de su KB en este servidor; otro tipo, unsupported; uno que no está, missing", () => {
    expect(
      mapaDeAdjuntos(ADJUNTOS, [
        "attachment:foto.png",
        "attachment:plano.svg",
        "attachment:informe.pdf",
        "attachment:no-esta.png",
        "file:foto.png",
        "id:foto.png",
      ]),
    ).toEqual({
      "attachment:foto.png": {
        state: "resolved",
        url: `/_/kb/${KB}/blobs/${SHA_PNG}`,
        media_type: "image/png",
      },
      "attachment:plano.svg": {
        state: "resolved",
        url: `/_/kb/${KB}/blobs/${SHA_SVG}`,
        media_type: "image/svg+xml",
      },
      "attachment:informe.pdf": {
        state: "resolved",
        url: `/_/kb/${KB}/blobs/${SHA_PDF}`,
        media_type: "application/pdf",
      },
      "attachment:no-esta.png": { state: "missing" },
    });
  });
});

describe("un adjunto que no es una imagen ni un PDF", () => {
  it("sale unsupported: ni enlace ni ruta (el servidor tampoco lo daría)", () => {
    const zip = adjuntosDe(KB, [
      { name: "datos.zip", sha256: "d".repeat(64), media_type: "application/zip" },
      { name: "pagina.html", sha256: "e".repeat(64), media_type: "text/html" },
    ]) as Adjuntos;
    expect(mapaDeAdjuntos(zip, ["attachment:datos.zip", "attachment:pagina.html"])).toEqual({
      "attachment:datos.zip": { state: "unsupported" },
      "attachment:pagina.html": { state: "unsupported" },
    });
  });
});

describe("una página con imágenes (componer)", () => {
  const texto =
    "* T\nUna [[attachment:foto.png]], otra que no está [[attachment:no-esta.png]] y un PDF [[attachment:informe.pdf]].\n";

  it("la imagen sale con su src en este servidor; la que el nodo no tiene, missing; y pasa la lista cerrada", () => {
    const { html } = componer(maeOrg, { texto, enlaces: {}, adjuntos: ADJUNTOS });
    expect(html).toContain(`<img src="/_/kb/${KB}/blobs/${SHA_PNG}" alt="foto.png">`);
    expect(html).toContain('<span class="org-attachment" data-state="missing">no-esta.png</span>');
    // El PDF, un enlace con su nombre a la descarga en este servidor.
    expect(html).toContain(
      `<a class="org-link" href="/_/kb/${KB}/blobs/${SHA_PDF}">informe.pdf</a>`,
    );
    expect(comprobarHtml(html, KB)).toBeGreaterThan(0);
  });

  it("sin los adjuntos (aún no llegaron), como antes: sin resolver y sin ninguna imagen", () => {
    const { html } = componer(maeOrg, { texto, enlaces: {} });
    expect(html).not.toContain("<img");
    expect(html).not.toContain("org-attachment");
    expect(html).toContain("org-unresolved");
  });

  it("ninguna imagen entra como data: (base64): ni del texto del nodo ni del mapa de adjuntos", () => {
    const b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk";
    const conData =
      `[[data:image/png;base64,${b64}]] [[attachment:data:image/png;base64,${b64}]]\n` +
      `#+HTML: <img src="data:image/png;base64,${b64}">\n[[attachment:foto.png]]\n`;
    const adjuntos = adjuntosDe(KB, [
      ...DEL_DEMONIO,
      { name: `data:image/png;base64,${b64}`, sha256: SHA_PNG, media_type: "image/png" },
    ]) as Adjuntos;
    const { html } = componer(maeOrg, { texto: conData, enlaces: {}, adjuntos });
    for (const m of html.matchAll(/src="([^"]*)"/g))
      expect(m[1]).toMatch(new RegExp(`^/_/kb/${KB}/blobs/[0-9a-f]{64}$`));
    expect(html).not.toMatch(/src="data:/);
    // Y la lista cerrada no deja pasar una, aunque la composición sea de esa KB.
    expect(() => comprobarHtml(`<img src="data:image/png;base64,${b64}" alt="x">`, KB)).toThrow(
      FueraDeLista,
    );
  });

  it("nombres y tipos hostiles: cada src es de la KB que se compone, y todo pasa la lista cerrada", () => {
    const nombre = fc.oneof(
      fc.constantFrom('"><script>', "a b.png", "../x.png", "&#x3c;.svg", "x.png::y", "]]", "[["),
      fc.string({ minLength: 1, maxLength: 12 }),
    );
    const tipo = fc.constantFrom("image/png", "image/svg+xml", "text/html", "IMAGE/GIF", "");
    fc.assert(
      fc.property(
        fc.array(fc.record({ name: nombre, media_type: tipo }), { maxLength: 6 }),
        fc.array(nombre, { maxLength: 6 }),
        (lista, enTexto) => {
          const adjuntos = adjuntosDe(
            KB,
            lista.map((a) => ({ ...a, sha256: SHA_PNG })),
          ) as Adjuntos;
          const texto = [...lista.map((a) => a.name), ...enTexto]
            .map((n) => `[[attachment:${n}]]`)
            .join(" ");
          const { html } = componer(maeOrg, { texto, enlaces: {}, adjuntos });
          for (const m of html.matchAll(/src="([^"]*)"/g))
            expect(m[1]).toBe(`/_/kb/${KB}/blobs/${SHA_PNG}`);
          comprobarHtml(html, KB);
        },
      ),
      { numRuns: veces(200) },
    );
  });
});

describe("la lista cerrada, con imágenes", () => {
  const bien = `<img src="/_/kb/${KB}/blobs/${SHA_PNG}" alt="x" width="10" height="20">`;

  it("admite exactamente la imagen de un adjunto de la KB que se compone y los estados de mae-org", () => {
    expect(comprobarHtml(bien, KB)).toBe(1);
    for (const e of ["missing", "forbidden", "too_large", "unsupported"])
      expect(comprobarHtml(`<span class="org-attachment" data-state="${e}">x</span>`, KB)).toBe(2);
    // Un enlace a una página en la papelera (mae-org v0.15.0, resolver.deleted).
    expect(comprobarHtml('<span class="org-unresolved" data-state="deleted">x</span>', KB)).toBe(2);
  });

  it("rechaza cualquier otro src, medida o estado", () => {
    const malos = [
      // Sin KB (una composición sin adjuntos), ningún src.
      [bien, undefined],
      [`<img src="/_/kb/otra-kb/blobs/${SHA_PNG}" alt="x">`, KB],
      [`<img src="/_/kb/${KB}/blobs/${SHA_PNG.toUpperCase()}" alt="x">`, KB],
      [`<img src="/_/kb/${KB}/blobs/${SHA_PNG.slice(1)}" alt="x">`, KB],
      [`<img src="/_/kb/${KB}/blobs/${SHA_PNG}/x" alt="x">`, KB],
      [`<img src="/_/kb/${KB}/blobs/${SHA_PNG}?a=1" alt="x">`, KB],
      [`<img src="//x.example/_/kb/${KB}/blobs/${SHA_PNG}" alt="x">`, KB],
      [`<img src="https://x.example/_/kb/${KB}/blobs/${SHA_PNG}" alt="x">`, KB],
      [`<img src="&#47;_/kb/${KB}/blobs/${SHA_PNG}" alt="x">`, KB],
      [`<img src="/_/kb/${KB}/blobs/${SHA_PNG}" alt="x">`, "../x"],
      [`<img src="data:image/svg+xml,x" alt="x">`, KB],
      [`<a src="/_/kb/${KB}/blobs/${SHA_PNG}">x</a>`, KB],
      [`<img src="/_/kb/${KB}/blobs/${SHA_PNG}" alt="x" width="10px">`, KB],
      [`<img src="/_/kb/${KB}/blobs/${SHA_PNG}" alt="x" height="1e9">`, KB],
      [`<img src="/_/kb/${KB}/blobs/${SHA_PNG}" alt="x" onerror="x">`, KB],
      ['<span class="org-attachment" data-state="otro">x</span>', KB],
      ['<span class="org-unresolved" data-state="Deleted">x</span>', KB],
      ['<span class="org-unresolved" data-state="deleted ">x</span>', KB],
      ['<span class="org-unresolved" data-state="">x</span>', KB],
      ['<a href="/x" data-state="deleted">x</a>', KB],
      ['<p data-state="missing">x</p>', KB],
    ] as const;
    for (const [html, kb] of malos)
      expect(() => comprobarHtml(html, kb), `${html} (${String(kb)})`).toThrow(FueraDeLista);
  });
});
