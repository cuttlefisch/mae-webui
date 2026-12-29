// SPDX-License-Identifier: GPL-3.0-or-later
// Los componentes de los documentos (componentes/documentos; docs/despliegue.org, «Los componentes de los documentos»;
// npm run test:navegador:oidc), por el lector, contra un demonio del lector propio con esos componentes
// y tres documentos de ejemplo (paginasDocumentos). En cada clase de página (una página, la portada de la
// KB, la de una etiqueta), el aviso de la copia en la cabecera, con el texto de su aviso-copia.json
// escapado; encima del cuerpo de un documento, su código, revisión, estado y fecha de vigor, «—» lo que
// falta y «Estado no reconocido» una VIGENCIA que no es del vocabulario; nada en una página que no es
// un documento; y el navegador no dice nada de la CSP.
import { leerRuta } from "../../../src/editor/rutas.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { expect, test, type Page } from "@playwright/test";
import { origenLector } from "../../../desarrollo/bff.ts";
import {
  arrancarDemonioLector,
  componentesDe,
  cuentaLector,
  DOCUMENTOS_EJEMPLO,
  ETIQUETA_LECTOR,
  KB_LECTOR,
  PAGINAS_LECTOR,
  paginasDocumentos,
  vincular,
  type DemonioLector,
} from "../../../desarrollo/demonio-lector.ts";
import { RAIZ } from "../../../desarrollo/entorno.ts";
import { AUTHENTIK, irAEntrar, rellenarEntrada } from "./oidc-comun.ts";

/** El texto del aviso: con lo que hay que escapar, para ver que sale como texto. */
const AVISO =
  "Copia de prueba: no es la oficial. La vigente, en <el sitio> & la carpeta «Oficial».";

// Cada prueba se prepara sola (vincula, desvincula, entra): una que falla no deja sin correr a las
// demás. De una en una lo hace la configuración (workers: 1 con OIDC), no el modo.
test.describe.configure({ mode: "default", timeout: 120_000 });
// El certificado del servidor es autofirmado, nuevo en cada arranque.
test.use({ ignoreHTTPSErrors: true });

const ORIGEN = origenLector();
let demonio: DemonioLector | undefined;
let servidor: ChildProcess | undefined;
function elDemonio(): DemonioLector {
  if (demonio === undefined) throw new Error("el demonio del lector no arrancó");
  return demonio;
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  demonio = await arrancarDemonioLector({
    componentes: {
      ...componentesDe("componentes/documentos"),
      "aviso-copia.json": JSON.stringify({ texto: AVISO }),
    },
    paginasExtra: paginasDocumentos(),
  });
  servidor = spawn(process.execPath, ["desarrollo/bff.ts"], {
    cwd: RAIZ,
    env: { ...process.env, NODE_EXTRA_CA_CERTS: demonio.ca },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const h = servidor;
  await new Promise<void>((bien, mal) => {
    h.once("exit", (c) => {
      mal(new Error(`el servidor del lector salió (${String(c)})`));
    });
    if (!h.stdout) {
      mal(new Error("sin salida del servidor"));
      return;
    }
    createInterface({ input: h.stdout }).on("line", (l) => {
      if (l.startsWith("lector: ")) bien();
    });
  });
});
test.afterAll(async () => {
  const h = servidor;
  if (h && h.exitCode === null) {
    await new Promise<void>((bien) => {
      h.once("exit", () => {
        bien();
      });
      h.kill("SIGTERM");
    });
  }
  await demonio?.cerrar();
});

/** Entra con la cuenta de usuario1, vinculada a la huella lectora (la página queda en /_/). */
async function lectoraDentro(page: Page): Promise<void> {
  await vincular(elDemonio(), await cuentaLector("usuario1"), elDemonio().lectora);
  await irAEntrar(page, ORIGEN);
  await expect(page).toHaveURL(new RegExp(`^${AUTHENTIK}/`), { timeout: 30_000 });
  await rellenarEntrada(page, "usuario1", true);
  await expect(page).toHaveURL(`${ORIGEN}/_/`, { timeout: 30_000 });
}

/**
 * Lo que el navegador diga de la CSP o de Trusted Types: los avisos de la consola y los
 * securitypolicyviolation de cada documento (un guion de inicio, que la CSP de la página no para).
 */
async function avisosDeCsp(page: Page): Promise<() => Promise<string[]>> {
  const consola: string[] = [];
  page.on("console", (m) => {
    if (/Content[- ]Security[- ]Policy|TrustedHTML|Trusted ?Type/i.test(m.text()))
      consola.push(m.text());
  });
  await page.addInitScript(() => {
    const w = window as unknown as { violacionesCsp: string[] };
    w.violacionesCsp = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      w.violacionesCsp.push(`${e.effectiveDirective} ${e.blockedURI}`);
    });
  });
  return async () => [
    ...consola,
    ...(await page.evaluate(
      () => (window as unknown as { violacionesCsp?: string[] }).violacionesCsp ?? [],
    )),
  ];
}

const KB = `${ORIGEN}/kb/${KB_LECTOR}`;

test("el aviso de la copia en cada clase de página, como texto, y sin avisos de la CSP", async ({
  page,
}) => {
  await lectoraDentro(page);
  const avisos = await avisosDeCsp(page);
  for (const ruta of [
    `${KB}/${PAGINAS_LECTOR.portada.id}`,
    `${KB}/${PAGINAS_LECTOR.otra.id}`,
    `${KB}/${DOCUMENTOS_EJEMPLO.vigente.id}`,
    `${KB}/`,
    `${KB}/tags/${ETIQUETA_LECTOR}`,
  ]) {
    const r = await page.goto(ruta);
    expect(r?.status(), ruta).toBe(200);
    const aviso = page.locator("#mae-header .site-aviso-copia");
    await expect(aviso, ruta).toHaveCount(1);
    await expect(aviso, ruta).toHaveText(AVISO);
    await expect(aviso, ruta).toHaveAttribute("role", "note");
    await expect(aviso, ruta).toBeVisible();
    // Como texto: nada de lo que lleva se hace marcado.
    expect(await aviso.locator("*").count(), ruta).toBe(0);
  }
  expect(await avisos()).toEqual([]);
});

test("«Editar» en la página de un nodo (también la portada de la KB), con su KB y su nodo; en una etiqueta, no", async ({
  page,
}) => {
  await lectoraDentro(page);
  // La portada de la KB (/kb/<kb>/) es su nodo de portada (oauth.site_home): también se edita.
  for (const [ruta, id] of [
    [`${KB}/${PAGINAS_LECTOR.portada.id}`, PAGINAS_LECTOR.portada.id],
    [`${KB}/${DOCUMENTOS_EJEMPLO.vigente.id}`, DOCUMENTOS_EJEMPLO.vigente.id],
    [`${KB}/`, PAGINAS_LECTOR.portada.id],
  ] as const) {
    await page.goto(ruta);
    const editar = page.locator("#mae-header a.site-editar");
    await expect(editar, id).toHaveCount(1);
    await expect(editar, id).toHaveText("Editar");
    await expect(editar, id).toHaveAttribute("href", `/_/editor/${KB_LECTOR}/nodo/${id}`);
  }
  // Un ID con lo que rompe una ruta («%», «/», «\\», «?», «#») y con «&» y «+»: la ruta del enlace, leída
  // como la lee el editor (src/editor/rutas.ts), lo devuelve entero, no cortado ni descodificado.
  const { simbolos } = DOCUMENTOS_EJEMPLO;
  await page.goto(`${KB}/${encodeURIComponent(simbolos.id)}`);
  const conSimbolos = page.locator("#mae-header a.site-editar");
  await expect(conSimbolos).toHaveCount(1);
  const href = new URL((await conSimbolos.getAttribute("href")) ?? "", ORIGEN);
  expect(href.search).toBe("");
  expect(href.hash).toBe("");
  expect(leerRuta(href.pathname)).toEqual({ vista: "nodo", kb: KB_LECTOR, nodo: simbolos.id });
  // Una etiqueta no es un nodo: nada que editar.
  await page.goto(`${KB}/tags/${ETIQUETA_LECTOR}`);
  await expect(page.locator("#mae-header a.site-editar")).toHaveCount(0);
});

/** Los pares dt → dd de la identificación de la página. */
async function identificacion(page: Page): Promise<Record<string, string>> {
  const dl = page.locator("#mae-main .site-identificacion");
  await expect(dl).toHaveCount(1);
  const dts = await dl.locator("dt").allInnerTexts();
  const dds = await dl.locator("dd").allInnerTexts();
  expect(dts.length).toBe(dds.length);
  return Object.fromEntries(dts.map((t, i) => [t.trim(), (dds[i] ?? "").trim()]));
}

test("la identificación de un documento: de sus propiedades, «—» lo que falta; un estado raro, dicho; en una página que no es un documento, nada", async ({
  page,
}) => {
  await lectoraDentro(page);
  const { vigente, raro } = DOCUMENTOS_EJEMPLO;
  await page.goto(`${KB}/${vigente.id}`);
  expect(await identificacion(page)).toEqual({
    Código: vigente.codigo,
    Revisión: vigente.revision,
    Estado: "En vigor",
    "En vigor desde": "—",
  });
  await expect(page.locator("#mae-main .site-identificacion")).toHaveAttribute(
    "data-vigencia",
    "en-vigor",
  );

  await page.goto(`${KB}/${raro.id}`);
  expect(await identificacion(page)).toEqual({
    Código: "—",
    Revisión: "—",
    Estado: "Estado no reconocido",
    "En vigor desde": "—",
  });
  await expect(page.locator("#mae-main .site-identificacion")).toHaveAttribute(
    "data-vigencia",
    "desconocida",
  );

  await page.goto(`${KB}/${PAGINAS_LECTOR.portada.id}`);
  await expect(page.locator(".site-identificacion")).toHaveCount(0);
  await expect(page.locator("#mae-header .site-aviso-copia")).toHaveCount(1);
});
