// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que la lista de paridad pide de la salida (§3.1, §3.8, §3.9): las páginas y sus direcciones, los
// enlaces, lo que no se publica, las etiquetas, las carpetas y el mapa del sitio, comprobado contra lo
// que dice la fijación (fijacion.ts). Se pide cada página por HTTP, como un visitante, y se sigue cada
// /<id> como un navegador sigue un refresco. Se analiza con el DOMParser del navegador, que es el
// algoritmo de HTML de verdad (no hay un analizador de HTML entre las dependencias): una sola página,
// sin navegar, y solo en Chromium (analizar no cambia de un navegador a otro).
//
//   PARIDAD_FIJACION=<repositorio de la fijación> PARIDAD_SITIO_DIR=<su sitio construido> \
//     [PARIDAD_CANDIDATO=1] [PARIDAD_MAPA=/sitemap.xml] [PARIDAD_CANAL=/index.xml] npx playwright test -c playwright.paridad.config.ts pruebas/paridad/salida.spec.ts
//
// Lo que la lista marca «new: not guaranteed by today's site» se exige solo al candidato
// (PARIDAD_CANDIDATO=1); contra la referencia, queda anotado («nuevo»), como en hostil.spec.ts.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import {
  esRelativa,
  leerFijacion,
  ordenDelCanal,
  refresco,
  rutaSegura,
  type Fijacion,
} from "./fijacion.ts";
import { direcciones, rutaEtiqueta } from "./direcciones.ts";
import { exigir, pendiente, soloExportacion } from "./nuevos.ts";
import { sitio } from "./sitio.ts";

const DIR_FIJACION = process.env["PARIDAD_FIJACION"];
// Dónde están el mapa del sitio y el canal: la lista no fija sus rutas (por omisión, las de la referencia).
const MAPA = process.env["PARIDAD_MAPA"] ?? "/sitemap.xml";
const CANAL = process.env["PARIDAD_CANAL"] ?? "/index.xml";
/** Cuántas entradas lleva el canal (P-75): de la configuración del motor; la referencia, 10. */
const CANAL_N = Number(process.env["PARIDAD_CANAL_N"] ?? "10");
/** Las direcciones del motor: las etiquetas, lo que es solo de la exportación y lo pendiente. */
const DIR = direcciones();

let fij: Fijacion;
let origen = "";
let dirSitio: string | undefined;
let parar: () => Promise<void> = () => Promise.resolve();
let pagina: Page | undefined;

test.beforeAll(async ({ browser }) => {
  if (!DIR_FIJACION) return;
  fij = leerFijacion(DIR_FIJACION);
  const s = await sitio();
  if (s === null) throw new Error("falta PARIDAD_SITIO_DIR o PARIDAD_SITIO_URL");
  origen = s.origen;
  parar = s.parar;
  dirSitio = process.env["PARIDAD_SITIO_DIR"];
  pagina = await browser.newPage();
});
test.afterAll(async () => {
  await pagina?.close();
  await parar();
});
test.beforeEach(({ browserName }) => {
  test.skip(!DIR_FIJACION, "solo con PARIDAD_FIJACION");
  test.skip(browserName !== "chromium", "analizar la salida no depende del navegador");
});

/** Lo que se mira de un documento. */
interface Analisis {
  lang: string;
  titulo: string;
  h1: string[];
  encabezados: { etiqueta: string; texto: string }[];
  refresco: string | null;
  canonical: string | null;
  robots: string | null;
  ids: string[];
  /** Del contenido (article, o main): los href, y si cada uno está en un bloque de código. */
  enlaces: { href: string; texto: string }[];
  imagenes: string[];
  textoContenido: string;
  textoCuerpo: string;
}

function analizar(html: string): Promise<Analisis> {
  if (!pagina) throw new Error("sin página para analizar");
  return pagina.evaluate((h) => {
    const d = new DOMParser().parseFromString(h, "text/html");
    const meta = (sel: string, at: string) => d.querySelector(sel)?.getAttribute(at) ?? null;
    // La región del contenido: main, o [role=main]; si no hay (la referencia no tiene), lo que
    // contiene al artículo, que lleva también los listados de etiquetas y de carpetas. Nunca el
    // explorador ni la cabecera.
    const c =
      d.querySelector("main") ??
      d.querySelector('[role="main"]') ??
      d.querySelector("article")?.parentElement ??
      d.body;
    return {
      lang: d.documentElement.getAttribute("lang") ?? "",
      titulo: d.title,
      h1: [...d.querySelectorAll("h1")].map((e) => e.textContent.trim()),
      encabezados: [...d.querySelectorAll("h1,h2,h3,h4,h5,h6")].map((e) => ({
        etiqueta: e.tagName.toLowerCase(),
        texto: e.textContent.trim(),
      })),
      refresco: meta('meta[http-equiv="refresh" i]', "content"),
      canonical: meta('link[rel="canonical"]', "href"),
      robots: meta('meta[name="robots"]', "content"),
      ids: [...d.querySelectorAll("[id]")].map((e) => e.id),
      enlaces: [...c.querySelectorAll("a[href]")].map((a) => ({
        href: a.getAttribute("href") ?? "",
        texto: a.textContent.trim(),
      })),
      imagenes: [...c.querySelectorAll("img[src]")].map((i) => i.getAttribute("src") ?? ""),
      textoContenido: c.textContent.replace(/\s+/g, " "),
      textoCuerpo: d.body.textContent.replace(/\s+/g, " "),
    };
  }, html);
}

const cache = new Map<string, { estado: number; analisis: Analisis | null }>();
async function pedir(request: APIRequestContext, url: string) {
  const sinAncla = url.split("#")[0] ?? url;
  let r = cache.get(sinAncla);
  if (!r) {
    const res = await request.get(sinAncla, { maxRedirects: 0 });
    const tipo = res.headers()["content-type"] ?? "";
    r = {
      estado: res.status(),
      analisis:
        res.status() === 200 && tipo.includes("html") ? await analizar(await res.text()) : null,
    };
    cache.set(sinAncla, r);
  }
  return r;
}

/**
 * Sigue `ruta` por sus refrescos (como mucho 5) hasta una página que no lo es. `ruta` es una URL
 * entera (un enlace ya resuelto) o un camino desde la base del sitio, con su «/»: la base es
 * /kb/<kb-id> en el candidato, y new URL("/x", base) la perdería.
 */
async function seguir(request: APIRequestContext, ruta: string) {
  let url = new URL(ruta.startsWith("/") ? origen + ruta : ruta).href;
  const saltos: { url: string; analisis: Analisis }[] = [];
  for (let i = 0; i < 6; i++) {
    // Nunca se pide nada fuera del sitio: un refresco a otro origen es un fallo, no un salto.
    if (new URL(url).origin !== new URL(origen).origin)
      return { url, estado: -1, analisis: null, saltos };
    const r = await pedir(request, url);
    if (r.estado !== 200 || !r.analisis) return { url, estado: r.estado, analisis: null, saltos };
    const f = r.analisis.refresco ? refresco(r.analisis.refresco) : null;
    if (!f) return { url, estado: 200, analisis: r.analisis, saltos };
    saltos.push({ url, analisis: r.analisis });
    url = new URL(f.url, url).href;
  }
  throw new Error(`${ruta}: más de 5 refrescos`);
}

const sinAncla = (u: string) => u.split("#")[0] ?? u;
/** El camino de una URL del sitio, sin .html, sin «index» ni «/» final: como lo da un mapa del sitio. */
const camino = (u: string) =>
  new URL(u, origen).pathname
    .replace(/\.html$/, "")
    .replace(/(^|\/)index$/, "$1")
    .replace(/\/$/, "") || "/";
const ancla = (u: string) => (u.includes("#") ? u.slice(u.indexOf("#") + 1) : "");

test("P-01, P-02: cada ID de fichero lleva a una página suya, y cada sección a su ancla", async ({
  request,
}) => {
  const finales = new Map<string, string>();
  for (const n of fij.nodos) {
    const r = await seguir(request, `/${n.id}`);
    if (!n.seccion) {
      expect(r.analisis, `/${n.id} (${n.archivo}) lleva a una página`).not.toBeNull();
      expect(r.analisis?.h1, `/${n.id}: su título`).toContain(n.titulo);
      const otro = finales.get(sinAncla(r.url));
      expect(otro, `/${n.id} y /${String(otro)} llevan a la misma página`).toBeUndefined();
      finales.set(sinAncla(r.url), n.id);
    } else {
      // El ID de una sección lleva a su página, con el ancla de la sección, que existe.
      const a = ancla(r.url);
      const ok = r.analisis !== null && a !== "" && r.analisis.ids.includes(decodeURIComponent(a));
      pendiente("P-02 secciones", ok, `/${n.id} (${n.archivo}) lleva a su ancla (#${a})`);
    }
  }
  expect(finales.size).toBe(fij.paginas.length);
});

test("P-03: las redirecciones de /<id> son estáticas: canónica, noindex, refresco a 0 y relativo", async ({
  request,
}) => {
  soloExportacion("P-03");
  for (const n of fij.nodos) {
    const r = await seguir(request, `/${n.id}`);
    const primera = r.saltos[0]?.analisis;
    expect(primera, `/${n.id} es una redirección`).toBeDefined();
    if (!primera) continue;
    const f = refresco(primera.refresco ?? "");
    expect(f?.retraso, `/${n.id}: refresco a 0`).toBe(0);
    expect(esRelativa(f?.url ?? "/"), `/${n.id}: destino relativo (${String(f?.url)})`).toBe(true);
    expect(primera.canonical, `/${n.id}: <link rel=canonical>`).not.toBeNull();
    expect(primera.robots ?? "", `/${n.id}: noindex`).toMatch(/noindex/i);
  }
});

test("P-04: con un identificador de KB, /<kb>/<id> lleva a la misma página que /<id>", async ({
  request,
}) => {
  soloExportacion("P-04");
  const kb = fij.sitio.kb_id;
  test.skip(!kb, "la fijación no configura kb_id");
  for (const n of fij.nodos) {
    const a = await seguir(request, `/${n.id}`);
    const b = await seguir(request, `/${String(kb)}/${n.id}`);
    expect(b.analisis, `/${String(kb)}/${n.id}`).not.toBeNull();
    expect(b.url, `/${String(kb)}/${n.id}`).toBe(a.url);
  }
});

test("P-05, P-06, P-08: el historial lleva a la página de hoy, nunca pisa una viva, y salta lo inseguro", async ({
  request,
}) => {
  soloExportacion("P-05", "P-06", "P-08");
  const vivas = new Set(fij.paginas.map((p) => p.archivo));
  let comprobadas = 0;
  for (const [ruta, id] of Object.entries(fij.historial)) {
    const pag = fij.paginas.find((p) => p.id === id);
    if (!rutaSegura(ruta)) {
      // P-08: ni dentro del sitio ni junto a él.
      if (dirSitio) {
        const nombre = (ruta.split("/").pop() ?? "").replace(/\.org$/, "");
        const dentro = readdirSync(dirSitio, { recursive: true }).map(String);
        expect(
          dentro.filter((f) => f.split(/[\\/]/).pop()?.startsWith(`${nombre}.`)),
          `P-08: ${ruta}`,
        ).toEqual([]);
        expect(
          existsSync(join(dirname(dirSitio), `${nombre}.html`)),
          `P-08: ${ruta}, junto al sitio`,
        ).toBe(false);
      }
      comprobadas++;
      continue;
    }
    const url = `/${ruta.replace(/\.org$/, "")}`;
    const r = await seguir(request, url);
    if (vivas.has(ruta)) {
      // P-06: la página viva gana: se sirve ella, sin refresco.
      const viva = fij.paginas.find((p) => p.archivo === ruta);
      expect(r.saltos, `P-06: ${url} es la página viva, sin refresco`).toEqual([]);
      expect(r.analisis?.h1, `P-06: ${url}`).toContain(viva?.titulo);
    } else if (pag) {
      expect(r.analisis?.h1, `P-05: ${url} lleva a ${id}`).toContain(pag.titulo);
    }
    comprobadas++;
  }
  expect(comprobadas).toBe(Object.keys(fij.historial).length);
});

test("P-10, P-11, P-13, P-14, P-18: los enlaces de la portada", async ({ request }) => {
  const portada = fij.paginas.find((p) => p.archivo === "index.org");
  if (!portada) throw new Error("la fijación no tiene index.org");
  const r = await seguir(request, `/${portada.id}`);
  const a = r.analisis;
  if (!a) throw new Error("la portada no se sirve");
  // P-11: el ID que no está, sin <a> y con su texto.
  expect(
    a.enlaces.filter((e) => e.href.includes("999999999999")),
    "P-11: sin enlace al ID ausente",
  ).toEqual([]);
  expect(a.textoContenido, "P-11: su descripción, como texto").toContain("a missing note");
  expect(
    a.enlaces.map((e) => e.texto),
    "P-11: no dentro de un <a>",
  ).not.toContain("a missing note");
  // P-13: el espacio de nombres visible, sí.
  expect(a.textoContenido, "P-13: public:glossary-7").toContain("public:glossary-7");
  // P-18: ninguna imagen de fuera; un enlace a ella.
  expect(
    a.imagenes.filter((s) => /^(https?:)?\/\//i.test(s)),
    "P-18: sin <img> remota",
  ).toEqual([]);
  expect(
    a.enlaces.map((e) => e.href),
    "P-18: la imagen remota, un enlace",
  ).toContain("https://example.org/diagram.png");
  // P-14: solo nodos publicados, http(s), mailto y anclas de la página.
  for (const e of a.enlaces) {
    if (/^(https?:|mailto:|#)/i.test(e.href)) continue;
    const destino = await seguir(request, new URL(e.href, r.url).href);
    expect(
      destino.analisis,
      `P-14: «${e.texto}» (${e.href}) lleva a una página publicada`,
    ).not.toBeNull();
  }
  // P-10: el enlace a una sección lleva a su ancla, que existe.
  const sec = a.enlaces.find((e) => e.texto === "the folded target section");
  expect(sec, "P-10: el enlace a la sección").toBeDefined();
  const d = await seguir(request, new URL(sec?.href ?? "", r.url).href);
  const fr = ancla(sec?.href ?? "") || ancla(d.url);
  expect(fr, "P-10: con su ancla").not.toBe("");
  expect(d.analisis?.ids, `P-10: #${fr} existe`).toContain(decodeURIComponent(fr));
});

test("P-12, P-13, P-78: lo no publicado no sale en ningún fichero del sitio", () => {
  test.skip(!dirSitio, "solo con PARIDAD_SITIO_DIR: se mira cada fichero");
  const prohibidos = [
    "1a000000-0000-4000-8000-999999999999", // un ID que no está (P-12)
    "/etc/hosts", // el destino de un enlace file: (P-12)
    ...(fij.sitio.hidden_namespaces ?? []).map((ns) => `${ns}:`), // P-13
  ];
  const hallados: string[] = [];
  for (const f of readdirSync(String(dirSitio), { recursive: true }).map(String)) {
    const ruta = join(String(dirSitio), f);
    if (!/\.(html|xml|json|txt)$/.test(f)) continue;
    const t = readFileSync(ruta, "utf8");
    for (const p of prohibidos) if (t.includes(p)) hallados.push(`${f}: ${p}`);
  }
  expect(hallados).toEqual([]);
});

test("P-16, P-17, P-19: el idioma, el título del sitio, un h1 por página y sin cajones", async ({
  request,
}) => {
  for (const p of fij.paginas) {
    const r = await seguir(request, `/${p.id}`);
    const a = r.analisis;
    if (!a) throw new Error(`/${p.id}`);
    if (fij.sitio.locale)
      exigir(
        "P-16",
        a.lang.toLowerCase() === fij.sitio.locale.toLowerCase(),
        `lang de ${p.archivo}: «${a.lang}», no «${fij.sitio.locale}»`,
      );
    if (fij.sitio.title)
      expect(a.textoCuerpo, `P-16: el título del sitio en ${p.archivo}`).toContain(fij.sitio.title);
    expect(a.h1, `P-17: un h1 en ${p.archivo}, su título`).toEqual([p.titulo]);
    expect(a.textoCuerpo, `P-19: sin cajón en ${p.archivo}`).not.toMatch(
      /:PROPERTIES:|:ID:\s|:END:/,
    );
  }
  // P-17: un encabezado de primer nivel de org es un h2.
  const portada = fij.paginas.find((p) => p.archivo === "index.org");
  const r = await seguir(request, `/${String(portada?.id)}`);
  expect(r.analisis?.encabezados, "P-17: «Where to go», un h2").toContainEqual({
    etiqueta: "h2",
    texto: "Where to go",
  });
});

test("P-20 (nuevo): una página de no encontrado, con el idioma y la cabecera del sitio", async ({
  request,
}) => {
  const res = await request.get(`${origen}/no-existe-${String(Date.now())}`, { maxRedirects: 0 });
  const a = res.status() === 404 ? await analizar(await res.text()) : null;
  // La lengua y el título del sitio: los de la fijación, o los que da el motor (direcciones.ts).
  const idioma = DIR.noEncontrado?.idioma ?? fij.sitio.locale ?? "";
  const titulo = DIR.noEncontrado?.titulo ?? fij.sitio.title ?? "";
  const ok =
    a !== null &&
    a.lang.toLowerCase() === idioma.toLowerCase() &&
    a.textoCuerpo.includes(titulo) &&
    a.titulo.includes(titulo);
  exigir("P-20", ok, `una 404 en ${idioma}, con «${titulo}»`);
});

test("P-71, P-73: el índice de etiquetas tiene cada etiqueta válida y ninguna que no lo sea", async ({
  request,
}) => {
  const r = await seguir(request, DIR.etiquetas);
  expect(r.analisis, `P-71: ${DIR.etiquetas}`).not.toBeNull();
  // Cada enlace del índice, resuelto: una etiqueta es un enlace a su página.
  const sinFinal = (u: string) =>
    decodeURIComponent(new URL(u).pathname).replace(/(\.html|\/)$/, "");
  const caminos = (r.analisis?.enlaces ?? []).map((e) => sinFinal(new URL(e.href, r.url).href));
  const validas = [...new Set(fij.paginas.flatMap((p) => p.etiquetas))];
  for (const t of validas)
    expect(caminos.includes(sinFinal(origen + rutaEtiqueta(DIR, t))), `P-71: #${t}`).toBe(true);
  for (const t of fij.paginas.flatMap((p) => p.noEtiquetas))
    expect(
      caminos.some((c) => c.includes(t)),
      `P-73: «${t}» no es una etiqueta`,
    ).toBe(false);
});

test("P-70 (nuevo para org): una página por etiqueta, con las páginas que la llevan", async ({
  request,
}) => {
  const validas = [...new Set(fij.paginas.flatMap((p) => p.etiquetas))];
  for (const t of validas) {
    const ruta = rutaEtiqueta(DIR, t);
    const r = await seguir(request, ruta);
    const conElla = fij.paginas.filter((p) => p.etiquetas.includes(t)).map((p) => p.titulo);
    const a = r.analisis;
    const ok = a !== null && conElla.every((x) => a.textoContenido.includes(x));
    exigir("P-70", ok, `${ruta}: ${conElla.join(", ")}`);
  }
});

test("P-72: cada carpeta tiene su listado, con sus páginas y sus subcarpetas", async ({
  request,
}) => {
  soloExportacion("P-72");
  for (const [c, v] of fij.carpetas) {
    if (c === "") continue;
    const r = await seguir(request, `/${c}/`);
    const titulos = v.paginas.map((id) => fij.paginas.find((p) => p.id === id)?.titulo ?? id);
    const texto = r.analisis?.textoContenido ?? "";
    const ok =
      r.analisis !== null && [...titulos, ...v.subcarpetas].every((x) => texto.includes(x));
    exigir("P-72", ok, `/${c}/: ${[...titulos, ...v.subcarpetas].join(", ")}`);
  }
});

test("P-75 (nuevo para org), P-76: el canal y el mapa del sitio", async ({ request }) => {
  soloExportacion("P-75", "P-76");
  const paginas = new Map<string, string>();
  const caminoDe = new Map<string, string>();
  for (const p of fij.paginas) {
    const r = await seguir(request, `/${p.id}`);
    paginas.set(camino(r.url), p.titulo);
    caminoDe.set(p.id, camino(r.url));
  }
  const sm = await request.get(origen + MAPA);
  expect(sm.status(), `P-76: ${MAPA}`).toBe(200);
  const locs = [...(await sm.text()).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) =>
    camino(m[1] ?? ""),
  );
  for (const [c, t] of paginas)
    expect(locs, `P-76: «${t}» (${c}) en el mapa del sitio`).toContain(c);
  for (const l of locs) {
    const r = await pedir(request, new URL(l, origen).href);
    expect(r.analisis?.refresco ?? null, `P-76: ${l} no es una redirección`).toBeNull();
  }
  const rss = await request.get(origen + CANAL);
  const items =
    rss.status() === 200
      ? [
          ...(await rss.text()).matchAll(
            /<item>[\s\S]*?<link>\s*([^<\s]+)\s*<\/link>[\s\S]*?<\/item>/g,
          ),
        ].map((m) => camino(m[1] ?? ""))
      : [];
  // P-75: las N más recientes por :UPDATED: (N, de la configuración; la referencia tiene 10 fijas):
  // exactamente min(N, páginas), sin repetir, todas páginas de la fijación, y en ese orden (la de
  // fecha mal formada, al final).
  const n = Math.min(CANAL_N, paginas.size);
  const deLaFijacion = items.filter((c) => paginas.has(c));
  exigir(
    "P-75",
    items.length === n,
    `${String(items.length)} entradas en el canal, no ${String(n)}`,
  );
  exigir("P-75", new Set(items).size === items.length, "sin entradas repetidas");
  exigir(
    "P-75",
    deLaFijacion.length === items.length,
    `solo páginas: ${items.filter((c) => !paginas.has(c)).join(", ")}`,
  );
  const esperado = ordenDelCanal(fij.paginas)
    .slice(0, n)
    .map((id) => caminoDe.get(id) ?? id);
  exigir(
    "P-75",
    JSON.stringify(items) === JSON.stringify(esperado),
    `el orden: ${JSON.stringify(items)}, no ${JSON.stringify(esperado)}`,
  );
});

test("P-136, P-137, P-139: ningún id del texto del autor, nada de otro origen que cargar, ninguna ruta de la máquina", () => {
  test.skip(!dirSitio, "solo con PARIDAD_SITIO_DIR: se mira cada fichero");
  const dir = String(dirSitio);
  // P-136: las palabras de los encabezados de la fijación (de 6 letras o más) no salen en ningún id.
  const palabras = new Set(
    fij.nodos
      .filter((n) => n.seccion)
      .concat(
        fij.paginas.flatMap((p) =>
          p.texto
            .split("\n")
            .filter((l) => /^\*+\s/.test(l))
            .map((l) => ({ titulo: l, id: "", archivo: "", seccion: true, cuerpo: "" })),
        ),
      )
      .flatMap((n) => n.titulo.toLowerCase().match(/\p{L}{6,}/gu) ?? []),
  );
  const conTexto: string[] = [];
  const fuera: string[] = [];
  const rutas: string[] = [];
  const ficheros = readdirSync(dir, { recursive: true }).map(String);
  // Las hojas que alguna página carga (<link rel=stylesheet href>), relativas a esa página.
  const cargadas = new Set<string>();
  for (const f of ficheros) {
    if (!/\.(html|css|xml|json|js)$/.test(f)) continue;
    const t = readFileSync(join(dir, f), "utf8");
    // P-139: rutas de la máquina que construye.
    for (const m of t.matchAll(
      /(?:\/home\/[\w.-]+|\/Users\/[\w.-]+|\/tmp\/[\w.-]+|[A-Z]:\\\\Users)/g,
    ))
      rutas.push(`${f}: ${m[0]}`);
    if (f.endsWith(".html")) {
      for (const m of t.matchAll(/\bid="([^"]+)"/g)) {
        const id = (m[1] ?? "").toLowerCase();
        for (const w of palabras)
          if (id.includes(w)) conTexto.push(`${f}: id="${m[1] ?? ""}" (${w})`);
      }
      // Cada <link> entero: rel y href, en el orden que sea.
      for (const m of t.matchAll(/<link\b[^>]*>/gi)) {
        if (!/\brel="[^"]*\bstylesheet\b/i.test(m[0])) continue;
        const h = /\bhref="([^"]+)"/i.exec(m[0])?.[1] ?? "";
        if (/^(https?:)?\/\//.test(h)) continue;
        cargadas.add(join(dirname(f), h.split(/[?#]/)[0] ?? "").replace(/^\/+/, ""));
      }
      // P-137: lo que una página carga (no los enlaces que se siguen): src, link href, srcset.
      for (const m of t.matchAll(
        /<(?:script|img|iframe|source|video|audio|embed|link)\b[^>]*?\b(?:src|href|srcset)="(https?:)?\/\/([^/"]+)/gi,
      )) {
        const etiqueta = m[0].slice(1, m[0].search(/\s/)).toLowerCase();
        if (
          etiqueta === "link" &&
          !/rel="(?:stylesheet|preload|modulepreload|icon|manifest|prefetch)/i.test(m[0])
        )
          continue;
        if (m[2] !== new URL(origen).host) fuera.push(`${f}: ${m[2] ?? ""}`);
      }
    }
  }
  for (const f of cargadas) {
    if (!existsSync(join(dir, f))) continue;
    const t = readFileSync(join(dir, f), "utf8");
    if (f.endsWith(".css"))
      for (const m of t.matchAll(/(?:url\(\s*['"]?|@import\s+['"])(?:https?:)?\/\/([^/'")\s]+)/gi))
        fuera.push(`${f}: ${m[1] ?? ""}`);
  }
  expect.soft(conTexto.slice(0, 10), "P-136: id con texto del autor").toEqual([]);
  expect.soft([...new Set(fuera)].slice(0, 10), "P-137: recursos de otro origen").toEqual([]);
  expect.soft(rutas.slice(0, 10), "P-139: rutas de la máquina").toEqual([]);
});
