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
import { CSP_MARCO, documentoVistaPrevia, SANDBOX_MARCO } from "../../src/editor/vista-previa";
import { abrir, type Pruebas } from "./comun";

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
    `<img id="img" src="/img-${n}.png">` +
    `<form action="/form-${n}" method="get"><button id="enviar">x</button></form>`;
  // Primero lo de la CSP, después el control.
  for (const [n, doc] of [
    ["csp", conCsp],
    ["control", sinCsp],
  ] as const) {
    await marco(page, n, doc, undefined, cebo(n));
    await page.frameLocator(`#${n}`).locator("#enviar").click();
  }
  await expect.poll(() => rutas).toContain("/img-control.png");
  await expect.poll(() => rutas).toContain("/form-control");
  expect(rutas).not.toContain("/img-csp.png");
  expect(rutas).not.toContain("/form-csp");
  // Y es la CSP que se exporta.
  expect(conCsp).toContain(`content="${CSP_MARCO}"`);
});

test("los clics en enlaces del marco los lleva la página: las notas, dentro; lo demás, a otra pestaña sin opener; javascript:, a ninguna parte", async ({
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
        `<a id="js" href="javascript:parent.document.body.dataset.js = '1'">js</a>`,
    );
  });
  const f = page.frameLocator('iframe[title="vista previa"]');
  await expect(f.locator("#fn-1")).toHaveCount(1);
  const antes = page.context().pages().length;
  // La nota: el marco se desplaza, y no se abre nada.
  await f.locator("#nota").click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (document.querySelector('iframe[title="vista previa"]') as HTMLIFrameElement)
            .contentWindow?.scrollY ?? 0,
      ),
    )
    .toBeGreaterThan(0);
  expect(page.context().pages()).toHaveLength(antes);
  // javascript:: nada.
  await f.locator("#js").click();
  await expect(page.locator("body[data-js]")).toHaveCount(0);
  expect(page.context().pages()).toHaveLength(antes);
  // Fuera: otra pestaña, sin opener aunque el enlace lo pida.
  const [otra] = await Promise.all([
    page.context().waitForEvent("page"),
    f.locator("#fuera").click(),
  ]);
  await expect.poll(() => otra.url()).toMatch(/\/otra-pagina$/);
  expect(await otra.evaluate(() => window.opener === null)).toBe(true);
  await otra.close();
});
