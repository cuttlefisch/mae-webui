// SPDX-License-Identifier: GPL-3.0-or-later
// El marco de la vista previa del editor (src/editor/vista-previa.ts), en Chromium y Firefox:
// - lo que se pinta antes de que cargue no se pierde;
// - cada barrera, sola, para lo suyo, y un marco sin ella no (el control: así se ve que la prueba
//   podría fallar): el sandbox (scripts, formularios, ventanas) y la CSP (pedir algo, formularios);
// - los clics en sus enlaces los lleva la página: las notas, dentro; lo demás, a otra pestaña sin
//   opener; javascript:, a ninguna parte.
// Lo que sale de verdad se mira en todo el contexto (las pestañas nuevas también) y por lo que el
// servidor contesta (Chromium avisa de "request" también de lo que la CSP para antes de la red).
import { expect, test, type Page } from "@playwright/test";
import {
  CSP_MARCO,
  cspDelMarco,
  documentoVistaPrevia,
  fuenteDeImagenes,
  SANDBOX_MARCO,
} from "../../src/editor/vista-previa";
import { abrir, type Pruebas } from "./comun";
import { cabecerasDeImagen } from "../../src/servicio/bff/pasarela-revisiones";
import { TEXTOS_PAGINA } from "./editar.ts";

/** El marco, por su título (del catálogo de la página, en el idioma de las pruebas). */
const MARCO = `iframe[title="${TEXTOS_PAGINA.frameTitle}"]`;

function contestadas(page: Page): string[] {
  const rutas: string[] = [];
  page.context().on("response", (r) => rutas.push(new URL(r.url()).pathname));
  return rutas;
}

/** Un marco con `id`, `srcdoc` y, si se da, `sandbox`, ya cargado; dentro, `html`. */
async function marco(
  page: Page,
  id: string,
  srcdoc: string,
  sandbox: string | undefined,
  html: string,
) {
  await page.evaluate(
    async ({ id, srcdoc, sandbox, html }) => {
      const f = document.createElement("iframe");
      f.id = id;
      if (sandbox !== undefined) f.setAttribute("sandbox", sandbox);
      f.srcdoc = srcdoc;
      const cargado = new Promise((ok) => {
        f.addEventListener("load", ok, { once: true });
      });
      document.body.append(f);
      await cargado;
      const d = f.contentDocument;
      if (!d) throw new Error("sin documento");
      d.body.innerHTML = html;
    },
    { id, srcdoc, sandbox, html },
  );
}

const SIMPLE = "<!doctype html><html><head></head><body></body></html>";

test("lo que se pinta antes de que el marco cargue se ve al cargar", async ({ page }) => {
  await abrir(page);
  const visto = await page.evaluate(async () => {
    const { pintorDeMarco } = (globalThis as unknown as { pruebas: Pruebas }).pruebas;
    const contenedor = document.createElement("div");
    document.body.append(contenedor);
    const pintor = pintorDeMarco(contenedor, document.createElement("div"));
    // Enseguida, antes de que el marco cargue su documento.
    pintor.pintar("<p id='primero'>primero</p>");
    const f = contenedor.querySelector("iframe") as HTMLIFrameElement;
    await new Promise((ok) => {
      f.addEventListener("load", ok, { once: true });
    });
    return f.contentDocument?.getElementById("primero")?.textContent ?? "";
  });
  expect(visto).toBe("primero");
});

test("el sandbox del marco, solo (sin la CSP), no deja ejecutar, enviar ni abrir ventanas; un marco sin él, sí", async ({
  page,
}) => {
  await abrir(page);
  const rutas = contestadas(page);
  const cebo = (n: string) =>
    `<img src="/img-${n}.png" onerror="parent.document.body.dataset['${n}'] = '1'">` +
    `<a id="ventana" href="/ventana-${n}" target="_blank" rel="opener">v</a>` +
    `<form action="/form-${n}" method="get"><button id="enviar">x</button></form>`;
  // Primero lo del sandbox, después el control: cuando llega lo del control, lo del sandbox ya
  // habría llegado.
  for (const [n, sb] of [
    ["sandbox", SANDBOX_MARCO],
    ["control", undefined],
  ] as const) {
    await marco(page, n, SIMPLE, sb, cebo(n));
    const f = page.frameLocator(`#${n}`);
    const antes = page.context().pages().length;
    await f.locator("#ventana").click();
    if (n === "control") {
      await expect.poll(() => page.context().pages().length).toBe(antes + 1);
    }
    await f.locator("#enviar").click();
  }
  // El control: todo pasa (la prueba podría fallar).
  await expect.poll(() => rutas).toContain("/form-control");
  await expect.poll(() => rutas).toContain("/ventana-control");
  await expect(page.locator("body[data-control='1']")).toHaveCount(1);
  // Con el sandbox: nada. (El control ya llegó, y lo del sandbox se pidió antes.)
  expect(rutas).not.toContain("/form-sandbox");
  expect(rutas).not.toContain("/ventana-sandbox");
  await expect(page.locator("body[data-sandbox]")).toHaveCount(0);
  expect(
    page
      .context()
      .pages()
      .filter((p) => p.url().includes("ventana-sandbox")),
  ).toHaveLength(0);
});

test("la CSP del marco, sola (sin el sandbox), no deja pedir nada ni enviar formularios; sin ella, sí", async ({
  page,
}) => {
  await abrir(page);
  const rutas = contestadas(page);
  const conCsp = documentoVistaPrevia();
  const sinCsp = conCsp.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "");
  expect(sinCsp).not.toBe(conCsp);
  const cebo = (n: string) =>
    `<base href="/base-${n}/">` +
    `<img id="img" src="/img-${n}.png">` +
    `<form action="/form-${n}" method="get"><button id="enviar">x</button></form>`;
  // Primero lo de la CSP, después el control.
  const bases: Record<string, string> = {};
  for (const [n, doc] of [
    ["csp", conCsp],
    ["control", sinCsp],
  ] as const) {
    await marco(page, n, doc, undefined, cebo(n));
    // base-uri: con la CSP, un <base href> que llegue no cambia la base de los enlaces.
    bases[n] = await page.evaluate(
      (id) => (document.getElementById(id) as HTMLIFrameElement).contentDocument?.baseURI ?? "",
      n,
    );
    await page.frameLocator(`#${n}`).locator("#enviar").click();
  }
  expect(bases["control"]).toMatch(/\/base-control\/$/);
  expect(bases["csp"]).not.toMatch(/\/base-csp\/$/);
  await expect.poll(() => rutas).toContain("/img-control.png");
  await expect.poll(() => rutas).toContain("/form-control");
  expect(rutas).not.toContain("/img-csp.png");
  expect(rutas).not.toContain("/form-csp");
  // Y es la CSP que se exporta.
  expect(conCsp).toContain(`content="${CSP_MARCO}"`);
});

test("con imágenes, la CSP del marco deja pedir solo los adjuntos de su KB: ni los de otra, ni nada más", async ({
  page,
}) => {
  await abrir(page);
  const rutas = contestadas(page);
  const origen = await page.evaluate(() => location.origin);
  const imagenes = fuenteDeImagenes(origen, "kb-a");
  expect(imagenes).toBe(`${origen}/_/kb/kb-a/blobs/`);
  const sha = "a".repeat(64);
  const cebo = (n: string) =>
    `<img src="/_/kb/kb-a/blobs/${sha}?${n}">` +
    `<img src="/_/kb/kb-b/blobs/${sha}?${n}">` +
    `<img src="/_/kb/kb-a/otra/${sha}?${n}">` +
    `<img src="/img-${n}.png">`;
  // El control, el marco sin img-src: tampoco pide la de su KB (así se ve que la de arriba la deja
  // pedir img-src, y no otra cosa).
  await marco(page, "sin-imagenes", documentoVistaPrevia(), SANDBOX_MARCO, cebo("sin"));
  await marco(page, "con-imagenes", documentoVistaPrevia(imagenes), SANDBOX_MARCO, cebo("con"));
  await expect.poll(() => rutas).toContain(`/_/kb/kb-a/blobs/${sha}`);
  // Una sola: la del marco con img-src y su KB.
  await page.waitForTimeout(500);
  expect(rutas.filter((r) => r.startsWith("/_/kb/"))).toEqual([`/_/kb/kb-a/blobs/${sha}`]);
  expect(rutas).not.toContain("/img-con.png");
  expect(rutas).not.toContain("/img-sin.png");
  // Y es la CSP que lleva el marco del pintor de una página de esa KB.
  const csp = await page.evaluate(async () => {
    const { pintorDeMarco } = (globalThis as unknown as { pruebas: Pruebas }).pruebas;
    const contenedor = document.createElement("div");
    document.body.append(contenedor);
    pintorDeMarco(contenedor, document.createElement("div"), undefined, "kb-a");
    const f = contenedor.querySelector("iframe") as HTMLIFrameElement;
    await new Promise((ok) => {
      f.addEventListener("load", ok, { once: true });
    });
    return (
      f.contentDocument
        ?.querySelector('meta[http-equiv="Content-Security-Policy"]')
        ?.getAttribute("content") ?? ""
    );
  });
  expect(csp).toBe(cspDelMarco(imagenes));
  expect(csp).toBe(`${CSP_MARCO}; img-src ${origen}/_/kb/kb-a/blobs/`);
});

test("una imagen de la página se ve en el marco con las cabeceras del servidor (también un SVG, servido como descarga), y el navegador la pide como espera el servidor: mismo origen, para pintarla, sin Origin", async ({
  page,
}) => {
  await abrir(page);
  // Un PNG de 1×1 y un SVG de 3×2 con un guion (que en un <img> no corre).
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="3" height="2"><script>parent.parent.document.body.dataset.svg="1"</script><rect width="3" height="2"/></svg>',
  );
  const [shaPng, shaSvg] = ["a".repeat(64), "b".repeat(64)];
  // La tercera no se intercepta: llega al servidor de las pruebas, y Firefox da las cabeceras que
  // mandó. Chromium pone Sec-Fetch-* por debajo de lo que ve Playwright (no las da); medido aparte
  // contra un servidor propio (2026-12-07), manda las mismas: same-origin e image, sin Origin.
  const shaSinInterceptar = "c".repeat(64);
  const sinInterceptar = page.waitForRequest((r) => r.url().endsWith(shaSinInterceptar));
  await page.route(/\/_\/kb\/kb-a\/blobs\/[ab]{64}$/, async (route) => {
    const esSvg = route.request().url().endsWith(shaSvg);
    const cuerpo = esSvg ? svg : png;
    await route.fulfill({
      status: 200,
      headers: cabecerasDeImagen(
        esSvg ? "image/svg+xml" : "image/png",
        esSvg ? shaSvg : shaPng,
        String(cuerpo.length),
      ),
      body: cuerpo,
    });
  });
  const medidas = await page.evaluate(
    async ({ shaPng, shaSvg }) => {
      const { pintorDeMarco } = (globalThis as unknown as { pruebas: Pruebas }).pruebas;
      const contenedor = document.createElement("div");
      document.body.append(contenedor);
      const pintor = pintorDeMarco(contenedor, document.createElement("div"), undefined, "kb-a");
      const f = contenedor.querySelector("iframe") as HTMLIFrameElement;
      await new Promise((ok) => {
        f.addEventListener("load", ok, { once: true });
      });
      pintor.pintar(
        `<p><img src="/_/kb/kb-a/blobs/${shaPng}" alt="a"> <img src="/_/kb/kb-a/blobs/${shaSvg}" alt="b"> ` +
          `<img src="/_/kb/kb-a/blobs/${"c".repeat(64)}" alt="c"></p>`,
      );
      const imgs = [...(f.contentDocument?.querySelectorAll("img") ?? [])].slice(0, 2);
      await Promise.all(imgs.map((i) => i.decode().catch(() => undefined)));
      return imgs.map((i) => [i.naturalWidth, i.naturalHeight]);
    },
    { shaPng, shaSvg },
  );
  expect(medidas).toEqual([
    [1, 1],
    [3, 2],
  ]);
  await expect(page.locator("body[data-svg]")).toHaveCount(0);
  const pedida = await sinInterceptar;
  await pedida.response();
  const h = await pedida.allHeaders();
  expect(h["origin"]).toBeUndefined();
  expect(h["x-mae-web"]).toBeUndefined();
  if (test.info().project.name !== "firefox") return;
  expect(h["sec-fetch-site"]).toBe("same-origin");
  expect(h["sec-fetch-dest"]).toBe("image");
});

test("un PDF de la página ([[attachment:x.pdf]]) se abre en otra pestaña sin opener, y el navegador lo pide como el servidor lo deja pasar (mismo origen, document, sin X-Mae-Web)", async ({
  page,
}) => {
  await abrir(page);
  const sha = "d".repeat(64);
  const ruta = `/_/kb/kb-a/blobs/${sha}`;
  await page.evaluate((ruta) => {
    const { pintorDeMarco } = (globalThis as unknown as { pruebas: Pruebas }).pruebas;
    const contenedor = document.createElement("div");
    document.body.append(contenedor);
    pintorDeMarco(contenedor, document.createElement("div")).pintar(
      `<p><a id="pdf" class="org-link" href="${ruta}">informe.pdf</a></p>`,
    );
  }, ruta);
  const f = page.frameLocator(MARCO);
  await expect(f.locator("#pdf")).toHaveCount(1);
  // No se intercepta: llega al servidor de las pruebas (que no la tiene), y Firefox da lo que mandó.
  // Chromium no da Sec-Fetch-* a Playwright; medido aparte contra un servidor propio (2026-12-14,
  // Chromium 158, el mismo marco y window.open con noopener): same-origin, document, sin Origin.
  const pedida = page.context().waitForEvent("request", (r) => r.url().endsWith(ruta));
  const nueva = page.context().waitForEvent("page");
  await f.locator("#pdf").click();
  const p = await nueva;
  const r = await pedida;
  expect(r.isNavigationRequest()).toBe(true);
  expect(r.frame().page()).toBe(p);
  expect(await p.evaluate(() => window.opener === null)).toBe(true);
  // La página no se fue a ninguna parte.
  await expect(f.locator("#pdf")).toHaveCount(1);
  const h = await r.allHeaders();
  expect(h["x-mae-web"]).toBeUndefined();
  expect(h["origin"]).toBeUndefined();
  await p.close();
  if (test.info().project.name !== "firefox") return;
  expect(h["sec-fetch-site"]).toBe("same-origin");
  expect(h["sec-fetch-dest"]).toBe("document");
});

test("los clics en enlaces del marco los lleva la página: las notas, dentro; una página de la app, en esta pestaña (con Ctrl, en otra); lo demás, a otra pestaña sin opener; javascript:, a ninguna parte", async ({
  page,
}) => {
  await abrir(page);
  await page.evaluate(() => {
    const { pintorDeMarco } = (globalThis as unknown as { pruebas: Pruebas }).pruebas;
    const contenedor = document.createElement("div");
    document.body.append(contenedor);
    pintorDeMarco(contenedor, document.createElement("div")).pintar(
      `<a id="nota" href="#fn-1">1</a><div style="height: 5000px"></div><p id="fn-1">la nota</p>` +
        `<a id="fuera" href="/otra-pagina" rel="opener">fuera</a>` +
        `<a id="app" href="/_/editor/kb-a/nodo/n2#h-uno">app</a>` +
        `<a id="js" href="javascript:parent.document.body.dataset.js = '1'">js</a>` +
        `<a id="datos" href="data:text/html,hola">datos</a>` +
        // Lo que no es un <a href> de HTML: un enlace de SVG con xlink:href y un <area>, los dos a
        // este marco (target=_self), y un href de MathML (Firefox lo sigue): sin llevarlos, el marco
        // se iría a otra parte.
        `<svg width="60" height="20"><a id="svg" xlink:href="/svg-x" target="_self">` +
        `<text x="0" y="15">svg</text></a></svg>` +
        `<map name="m"><area id="area" shape="rect" coords="0,0,10,10" href="/area-x" target="_self"></map>` +
        `<math><mrow id="mrow" href="/mrow-x"><mi>x</mi></mrow></math>`,
    );
  });
  const f = page.frameLocator(MARCO);
  await expect(f.locator("#fn-1")).toHaveCount(1);
  // Cada pestaña que se abre, por su URL (no "la siguiente": Firefox abre y cierra una vacía con el
  // botón central en data:, y esa no es ninguna de las que se esperan).
  const nuevas: Page[] = [];
  page.context().on("page", (p) => nuevas.push(p));
  const abierta = async (url: RegExp) => {
    const viva = () => nuevas.find((p) => !p.isClosed() && url.test(p.url()));
    await expect.poll(() => viva() !== undefined).toBe(true);
    const p = viva() as Page;
    expect(await p.evaluate(() => window.opener === null)).toBe(true);
    await p.close();
  };
  const enSuDocumento = () =>
    page.evaluate(
      (sel) => (document.querySelector(sel) as HTMLIFrameElement).contentDocument?.URL,
      MARCO,
    );
  // La nota: el marco se desplaza, y no se abre nada.
  await f.locator("#nota").click();
  await expect
    .poll(() =>
      page.evaluate(
        (sel) => (document.querySelector(sel) as HTMLIFrameElement).contentWindow?.scrollY ?? 0,
        MARCO,
      ),
    )
    .toBeGreaterThan(0);
  expect(nuevas).toHaveLength(0);
  // Una página de la app: por el enrutador de la carcasa (un clic en un enlace propio de la página, que
  // aquí se anota y no se sigue), en esta pestaña; con Ctrl, en otra, a la misma dirección.
  await page.evaluate(() => {
    const vistos: string[] = [];
    (globalThis as unknown as { alEnrutador: string[] }).alEnrutador = vistos;
    document.addEventListener("click", (e) => {
      const a = (e.target as Element | null)?.closest("a");
      if (!a) return;
      e.preventDefault();
      vistos.push(a.getAttribute("href") ?? "");
    });
  });
  // La consulta de la vista (la del editor de pruebas, si la página la trae) va con la ruta.
  const editorDeLaPagina = new URL(page.url()).searchParams.get("editor");
  const conEditor = (ruta: string, ancla: string) =>
    `${ruta}${editorDeLaPagina === null ? "" : `?editor=${encodeURIComponent(editorDeLaPagina)}`}${ancla}`;
  await f.locator("#app").click();
  await expect
    .poll(() =>
      page.evaluate(() => (globalThis as unknown as { alEnrutador: string[] }).alEnrutador),
    )
    .toEqual([conEditor("/_/editor/kb-a/nodo/n2", "#h-uno")]);
  expect(nuevas).toEqual([]);
  await f.locator("#app").click({ modifiers: ["Control"] });
  await abierta(
    new RegExp(`${conEditor("/_/editor/kb-a/nodo/n2", "#h-uno").replace(/[?]/g, "\\?")}$`),
  );
  expect(
    await page.evaluate(() => (globalThis as unknown as { alEnrutador: string[] }).alEnrutador),
  ).toHaveLength(1);
  // javascript:: nada.
  await f.locator("#js").click();
  // Lo demás, a otra pestaña, sin opener aunque el enlace lo pida: el <a>, el <area> (sin imagen
  // donde pulsar, el clic se manda al elemento), el de SVG y el de MathML; también con el botón
  // central, que no pasa por la página (el navegador abre la pestaña por su cuenta).
  await f.locator("#fuera").click();
  await abierta(/\/otra-pagina$/);
  await f.locator("#area").dispatchEvent("click");
  await abierta(/\/area-x$/);
  await f.locator("#svg text").click();
  await abierta(/\/svg-x$/);
  await f.locator("#mrow").click();
  await abierta(/\/mrow-x$/);
  await f.locator("#fuera").click({ button: "middle" });
  await abierta(/\/otra-pagina$/);
  // El botón central en data: y javascript:: no carga ni ejecuta nada. Después, uno que sí abre: lo
  // de antes ya habría llegado.
  await f.locator("#datos").click({ button: "middle" });
  await f.locator("#js").click({ button: "middle" });
  await f.locator("#fuera").click();
  await abierta(/\/otra-pagina$/);
  expect(nuevas.filter((p) => !p.isClosed() && /^(data|javascript):/.test(p.url()))).toEqual([]);
  await expect(page.locator("body[data-js]")).toHaveCount(0);
  expect(await enSuDocumento()).toBe("about:srcdoc");
});

test("lo que se pinta mientras el marco carga su documento (aún sin cuerpo) no falla, y se ve al cargar", async ({
  page,
}) => {
  await abrir(page);
  const r = await page.evaluate(async () => {
    const { pintorDeMarco } = (globalThis as unknown as { pruebas: Pruebas }).pruebas;
    const contenedor = document.createElement("div");
    document.body.append(contenedor);
    const pintor = pintorDeMarco(contenedor, document.createElement("div"));
    const f = contenedor.querySelector("iframe") as HTMLIFrameElement;
    await new Promise((ok) => {
      f.addEventListener("load", ok, { once: true });
    });
    // Su documento, sin cuerpo todavía (como mientras se carga).
    const doc = f.contentDocument as Document;
    doc.documentElement.removeChild(doc.body);
    let error = "";
    try {
      pintor.pintar("<p id='luego'>luego</p>");
    } catch (e) {
      error = String(e);
    }
    // Y al cargar otra vez (como al acabar de cargar), se ve.
    const cargado = new Promise((ok) => {
      f.addEventListener("load", ok, { once: true });
    });
    const documento = f.srcdoc;
    f.srcdoc = documento;
    await cargado;
    return { error, visto: f.contentDocument?.getElementById("luego")?.textContent ?? "" };
  });
  expect(r).toEqual({ error: "", visto: "luego" });
});

test("si el marco se va de su documento, lo de mae-org no se escribe allí: vuelve al suyo, con su CSP", async ({
  page,
}) => {
  await abrir(page);
  const rutas = contestadas(page);
  await page.evaluate(() => {
    const { pintorDeMarco } = (globalThis as unknown as { pruebas: Pruebas }).pruebas;
    const contenedor = document.createElement("div");
    document.body.append(contenedor);
    const pintor = pintorDeMarco(contenedor, document.createElement("div"));
    Object.assign(globalThis, { pintor });
    pintor.pintar("<p id='antes'>antes</p>");
  });
  const marco = () => page.locator(MARCO);
  const f = page.frameLocator(MARCO);
  await expect(f.locator("#antes")).toHaveCount(1);
  // Como si un enlace hubiera escapado: el marco, a otra página del mismo origen (sin la CSP). Lo
  // siguiente se pinta cuando el marco ya está allí (en la carga de esa página), con una imagen que,
  // sin la CSP, se pediría. Pintar sin esperar a que se vaya no vale: la navegación se confirma más
  // tarde, lo pintado cae en su documento de antes y la prueba lo vería allí (también sin la guarda),
  // y con la máquina cargada, la página de fuera llegaba entre una comprobación y la siguiente.
  const fuera = await marco().evaluate(async (m: HTMLIFrameElement) => {
    const alli = await new Promise<Document>((ok) => {
      const alCargar = () => {
        const d = m.contentDocument;
        if (!d?.URL.endsWith("?fuera")) return;
        m.removeEventListener("load", alCargar);
        ok(d);
      };
      m.addEventListener("load", alCargar);
      (m.contentWindow as Window).location.href = "/pruebas/navegador/pagina.html?fuera";
    });
    (globalThis as unknown as { pintor: { pintar(h: string): void } }).pintor.pintar(
      "<p id='despues'>después</p><img src='/img-tras-irse.png'>",
    );
    return {
      // Que de verdad se pintó con el marco allí (si no, la prueba no probaría nada).
      seguiaAlli: m.contentDocument === alli,
      escrito: alli.getElementById("despues") !== null,
    };
  });
  expect(fuera).toEqual({ seguiaAlli: true, escrito: false });
  // Y vuelve a su documento, con su CSP y lo último: de una vez, para que no cambie entre una cosa y
  // otra (el de antes ya no puede ser: lo de "después" se pintó cuando el marco ya se había ido).
  await expect
    .poll(() =>
      marco().evaluate((m: HTMLIFrameElement) => {
        const d = m.contentDocument;
        return {
          url: d?.URL,
          csp:
            d
              ?.querySelector('meta[http-equiv="Content-Security-Policy"]')
              ?.getAttribute("content") ?? "",
          despues: d?.getElementById("despues")?.textContent ?? null,
        };
      }),
    )
    .toEqual({ url: "about:srcdoc", csp: CSP_MARCO, despues: "después" });
  expect(rutas).not.toContain("/img-tras-irse.png");
});
