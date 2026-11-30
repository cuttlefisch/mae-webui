// SPDX-License-Identifier: GPL-3.0-or-later
// Flujo 15 — Ver las plantas de la KB (docs/flujos.org; ADR-122 de MAE): el mapa de la KB (el nodo
// «floor-model», floor_model/1) en pantalla ancha con la vista en 3D de MAE (vendor/mae-floors-v2):
// cargar, cambiar de disposición, enfocar una planta con el teclado, elegir un elemento por su botón,
// «Estás aquí», acercar y alejar con las teclas, elegir un documento con el teclado y soltarlo con Esc.
// Donde el navegador no da WebGL2 (Firefox sin GPU), la vista de antes (vendor/mae-floors), de
// respaldo: se comprueba ella, no se salta. En el teléfono, una planta cada vez (2D).
// El mapa es el ejemplo sintético del contrato (pruebas/datos/plantas/example.json), con las páginas
// de su KB pasadas a la KB del lector. Su enlace en la misma planta: m:svc-web → m:svc-dns; sus
// documentos: p:restore-db (cubre m:svc-db y m:vm-db) y d:web-design (enlaza a m:svc-web).
import { readFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { origenLector } from "../../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  KB_LECTOR,
  vincular,
} from "../../../../desarrollo/demonio-lector.ts";
import {
  FLOOR_MODEL_NODE,
  FLOORS_LAYOUT_KEY,
  FLOORS_LAYOUTS,
} from "../../../../src/editor/vista-plantas.ts";
import { FLOORS_TEXT } from "../../../../src/editor/textos-plantas.ts";
import { ANCHOS, asentar, probarFlujo, type Combinacion } from "../../../flujos/flujo.ts";
import { sePisan } from "../../../flujos/geometria.ts";
import { montarEntornoServidor, type EntornoServidor } from "../entorno-servidor.ts";
import { entrarComo } from "./sesion.ts";

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });

const ORIGEN = origenLector();
const T = FLOORS_TEXT.en;
let entorno: EntornoServidor | undefined;

/** El ejemplo del contrato, con las páginas de su KB («estate») en la KB del lector. */
function mapaDeLaPrueba(): string {
  const doc = JSON.parse(
    readFileSync(new URL("../../../datos/plantas/example.json", import.meta.url), "utf8"),
  ) as { kb: string };
  const propia = doc.kb;
  const pasar = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(pasar);
    if (v === null || typeof v !== "object") return v;
    const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, pasar(x)]));
    if (o["kb"] === propia) o["kb"] = KB_LECTOR;
    return o;
  };
  return JSON.stringify(pasar(doc), null, 2);
}

const PAGINA_MAPA = `:PROPERTIES:\n:ID: ${FLOOR_MODEL_NODE}\n:END:\n#+title: Mapa de las plantas\n\n#+begin_src json\n${mapaDeLaPrueba()}\n#+end_src\n`;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  entorno = await montarEntornoServidor({
    origen: ORIGEN,
    topeSesionS: 600,
    paginas: { "floor-model.org": PAGINA_MAPA },
  });
  const d = entorno.demonio;
  if (d.editora === undefined) throw new Error("el demonio no tiene huella editora");
  await vincular(d, await cuentaLector("usuario1"), d.editora);
});
test.afterAll(async () => {
  if (entorno) await desvincular(entorno.demonio, await cuentaLector("usuario1"));
  await entorno?.cerrar();
});

/** Lo menos que mide la escena a 1366 y a 1920 (28rem: estilos.css, .plantas-escena[data-vista="3d"]). */
const ESCENA_MINIMA = { ancho: 448, alto: 448 } as const;
/** Un clic que no llega (algo encima) falla en segundos y dice por qué, no al acabarse el plazo. */
const CLIC = { timeout: 10_000 } as const;

/** Lo que se guarda entre pasos: qué vista hay (la de MAE en 3D, o la de antes sin WebGL2). */
interface Estado {
  /** Si el navegador da WebGL2: entonces, la vista en 3D; si no, la de respaldo. */
  webgl?: boolean;
}

/** La pantalla ancha (la vista de MAE) o el teléfono (una planta cada vez). */
const ancha = (c: Combinacion) => c.ancho >= 761;
const en3d = (c: Combinacion, e: Estado) => ancha(c) && e.webgl === true;
const respaldo = (c: Combinacion, e: Estado) => ancha(c) && e.webgl === false;

/** El botón de un elemento en el plano de encima de la vista en 3D (uno por elemento a la vista). */
const boton = (page: Page, id: string): Locator =>
  page.locator(`#plantas-3d .mae-floors3d-node[data-id="${id}"]`);
/** Su entrada en nuestras listas (los documentos y los aspectos). */
const entrada = (page: Page, id: string): Locator =>
  page.locator(`#plantas-grupos .plantas-entrada[data-id="${id}"]`);
/** Un elemento en la vista de antes (SVG). */
const nodoViejo = (page: Page, id: string): Locator =>
  page.locator(`#plantas-3d g.mae-floors-node[data-id="${id}"]`);

/** El centro de un botón de la vista en 3D, en la ventana. */
async function centro(page: Page, id: string): Promise<{ x: number; y: number }> {
  const c = await boton(page, id).boundingBox();
  if (c === null) throw new Error(`${id}: su botón no se ve`);
  return { x: c.x + c.width / 2, y: c.y + c.height / 2 };
}
/** La distancia en pantalla entre dos elementos: crece al acercarse y mengua al alejarse. */
async function distancia(page: Page, a: string, b: string): Promise<number> {
  const [p, q] = [await centro(page, a), await centro(page, b)];
  return Math.hypot(p.x - q.x, p.y - q.y);
}

/**
 * Los nombres de la vista en 3D: en el DOM (el plano de encima), nunca pintados en el lienzo WebGL; a
 * la vista, sin pisarse entre ellos (el módulo los coloca así: el elegido primero), de 12 px.
 * Devuelve de qué elementos son, por su texto.
 */
async function nombresEnElDom(page: Page): Promise<string[]> {
  await asentar(page);
  const r = await page.locator("#plantas-3d .mae-floors3d").evaluate((vista) => {
    const lienzo = vista.querySelector("canvas");
    const nombres = [...vista.querySelectorAll<HTMLElement>(".mae-floors3d-label")].flatMap((e) => {
      const b = e.getBoundingClientRect();
      const c = getComputedStyle(e);
      if (e.hidden || b.width === 0 || c.display === "none" || c.visibility === "hidden") return [];
      return [
        {
          texto: e.textContent,
          letra: c.fontSize,
          caja: { x: b.left, y: b.top, d: b.right, b: b.bottom },
        },
      ];
    });
    return {
      lienzos: vista.querySelectorAll("canvas").length,
      // El lienzo no lleva nada dentro (ni texto de respaldo) y ningún nombre va en él.
      dentroDelLienzo: lienzo ? lienzo.childNodes.length : -1,
      nombres,
    };
  });
  expect(r.lienzos, "un lienzo WebGL").toBe(1);
  expect(r.dentroDelLienzo, "nada dentro del lienzo").toBe(0);
  const pisan: string[] = [];
  for (const [i, a] of r.nombres.entries())
    for (const b of r.nombres.slice(i + 1))
      if (sePisan(a.caja, b.caja)) pisan.push(`${a.texto} / ${b.texto}`);
  expect(pisan, "nombres que se pisan").toEqual([]);
  for (const n of r.nombres) expect(n.letra, `tamaño del nombre de ${n.texto}`).toBe("12px");
  return r.nombres.map((n) => n.texto);
}

/** Lo claro que es un color de fondo (0 negro, 1 blanco), por un lienzo 2D de 1×1 sobre el del cuerpo. */
async function luzDelFondo(l: Locator): Promise<number> {
  return l.evaluate((e) => {
    const lienzo = document.createElement("canvas").getContext("2d");
    if (!lienzo) return -1;
    lienzo.fillStyle = getComputedStyle(document.body).backgroundColor;
    lienzo.fillRect(0, 0, 1, 1);
    lienzo.fillStyle = getComputedStyle(e).backgroundColor;
    lienzo.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0] = lienzo.getImageData(0, 0, 1, 1).data;
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  });
}

/** 1920 y 1366 (la vista ancha) y el teléfono; claro y oscuro. */
const COMBINACIONES: readonly Combinacion[] = ANCHOS.filter(([a]) => a !== 1024).flatMap(
  ([ancho, alto]) => (["claro", "oscuro"] as const).map((modo) => ({ ancho, alto, modo })),
);

probarFlujo<Estado>({
  id: "Flujo 15",
  titulo: "Ver las plantas de la KB",
  combinaciones: COMBINACIONES,
  // Lo que se proyecta a propósito sobre otra cosa no se pisa ni se tapa (medir.ts): en la vista en 3D,
  // cada botón del plano de encima es su capa (no hay un contenedor por planta: el de una planta cae
  // sobre el de otra al girar o al acercarse; los nombres los coloca el módulo sin pisarse, y eso lo
  // mira nombresEnElDom); en la de respaldo, cada planta.
  capas: ["#plantas-3d .mae-floors3d-node", "#plantas-3d .mae-floors-floor"],
  preparar: async ({ page, context }) => {
    await entrarComo(page, context, "usuario1", ORIGEN);
    return {};
  },
  pasos: [
    {
      nombre: "las plantas: se carga el mapa (en 3D, o la de respaldo sin WebGL2)",
      hacer: async ({ page }) => {
        await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/plantas`);
      },
      esperar: async ({ page, combinacion, estado }) => {
        await expect(page.locator("#plantas-estado")).toHaveText(T.counts(6, 30), {
          timeout: 30_000,
        });
        // La vista, en el idioma de la interfaz (inglés por omisión): su lang, para el lector
        // de pantalla, para los textos propios de Web Awesome y para los del módulo de MAE.
        await expect(page.locator("#plantas")).toHaveAttribute("lang", "en");
        await expect(page.locator("#plantas h1")).toHaveText(T.title);
        if (!ancha(combinacion)) {
          await expect(page.locator("#plantas-2d")).toBeVisible();
          await expect(page.locator("#plantas-ancho")).toBeHidden();
          return;
        }
        await expect(page.locator("#plantas-ancho")).toBeVisible();
        await expect(page.locator("#plantas-2d")).toBeHidden();
        // Los grupos, por su nombre del catálogo, nunca el tipo tal cual («procedure»).
        await expect(
          page.locator("#plantas-grupos .plantas-grupo-titulo > span:first-child"),
        ).toHaveText([
          T.documentTypes["procedure"] ?? "",
          T.documentTypes["design"] ?? "",
          T.aspects,
        ]);
        // Qué vista toca: la de MAE si el navegador da WebGL2 (la misma pregunta que la página).
        estado.webgl = await page.evaluate(() => {
          const gl = document.createElement("canvas").getContext("webgl2");
          gl?.getExtension("WEBGL_lose_context")?.loseContext();
          return gl !== null;
        });
        test.info().annotations.push({
          type: "vista",
          description: estado.webgl ? "3D (WebGL2)" : "respaldo (sin WebGL2)",
        });
        await expect(page.locator("#plantas-3d")).toHaveAttribute(
          "data-vista",
          estado.webgl ? "3d" : "respaldo",
          { timeout: 30_000 },
        );
        if (respaldo(combinacion, estado)) {
          // La de antes, entera; sin los mandos de la de ahora, que no tiene.
          await expect(page.locator("#plantas-3d .mae-floors-floor")).toHaveCount(6);
          await expect(page.locator("#plantas-3d .mae-floors3d")).toHaveCount(0);
          await expect(page.locator("#plantas-mandos")).toBeHidden();
          await expect(page.locator("#plantas-3d .mae-floors-list")).toBeHidden();
          return;
        }
        await expect(page.locator("#plantas-3d .mae-floors-floor")).toHaveCount(0);
        // Un botón por elemento, todos a la vista sin nada elegido ni enfocado, con su nombre.
        await expect(page.locator("#plantas-3d .mae-floors3d-node")).toHaveCount(30);
        await expect(page.locator("#plantas-3d .mae-floors3d-node:not([hidden])")).toHaveCount(30);
        await expect(boton(page, "m:svc-web")).toHaveAttribute("aria-label", "Web application");
        await expect(boton(page, "m:svc-web")).toHaveAttribute("data-floor", "f:service");
        expect((await nombresEnElDom(page)).length, "nombres a la vista").toBeGreaterThan(0);
        // Nuestros mandos: la disposición, en su orden y con los nombres del catálogo, y el alfiler.
        await expect(page.locator("#plantas-mandos")).toBeVisible();
        await expect(page.locator("#plantas-disposicion wa-radio")).toHaveText(
          FLOORS_LAYOUTS.map((l) => T.layouts[l]),
        );
        await expect(page.locator("#plantas-aqui")).toHaveText(T.here);
        await expect(page.locator("#plantas-aqui")).toHaveAttribute("aria-pressed", "true");
        // Sin los mandos del módulo (con controls: "host", los nuestros).
        await expect(page.locator("#plantas-3d .mae-floors3d-controls")).toHaveCount(0);
        // La escena tiene su sitio.
        const escena = await page.locator("#plantas-3d .mae-floors3d-stage").boundingBox();
        test.info().annotations.push({
          type: "escena",
          description: `${String(Math.round(escena?.width ?? 0))}×${String(Math.round(escena?.height ?? 0))}`,
        });
        expect(escena?.width ?? 0, "ancho de la escena").toBeGreaterThanOrEqual(
          ESCENA_MINIMA.ancho,
        );
        expect(escena?.height ?? 0, "alto de la escena").toBeGreaterThanOrEqual(ESCENA_MINIMA.alto);
        // El ejemplo de MAE tiene some_hidden: el aviso, con sus palabras y nada más (ADR-122).
        await expect(page.locator("#plantas-oculto")).toHaveText(T.someHidden);
        // Los colores son los de la página (FLOORS_THEME): su texto, el de la hoja; su fondo, claro en
        // claro y oscuro en oscuro.
        const colores = await page.evaluate(() => {
          const vista = document.querySelector("#plantas-3d .mae-floors3d");
          const hoja = document.querySelector("#plantas");
          return {
            texto: vista ? getComputedStyle(vista).color : "",
            hoja: hoja ? getComputedStyle(hoja).color : "?",
          };
        });
        expect(colores.texto, "el texto de la vista, el de la hoja").toBe(colores.hoja);
        const luz = await luzDelFondo(page.locator("#plantas-3d .mae-floors3d"));
        if (combinacion.modo === "oscuro") expect(luz, "fondo, oscuro").toBeLessThan(0.3);
        else expect(luz, "fondo, claro").toBeGreaterThan(0.7);
      },
    },
    {
      nombre: "cambiar de disposición (Anillos, Globos, Cuerdas) o, en el teléfono, de planta",
      hacer: async ({ page, combinacion, estado }) => {
        if (!ancha(combinacion)) {
          await page.locator("#plantas-planta wa-radio", { hasText: "Services" }).click(CLIC);
          return;
        }
        if (!en3d(combinacion, estado)) return;
        const grupo = page.locator("#plantas-disposicion");
        // Por cada una: el radio, elegido; el navegador la recuerda; los elementos, en otro sitio.
        for (const l of ["rings", "bubbles", "chords"] as const) {
          const antes = await centro(page, "m:svc-web");
          await grupo.locator(`wa-radio[value="${l}"]`).click(CLIC);
          await expect(grupo).toHaveJSProperty("value", l);
          await expect
            .poll(() => page.evaluate((k) => localStorage.getItem(k), FLOORS_LAYOUT_KEY))
            .toBe(l);
          await expect
            .poll(async () => {
              const ahora = await centro(page, "m:svc-web");
              return Math.hypot(ahora.x - antes.x, ahora.y - antes.y);
            }, `m:svc-web se mueve al pasar a ${l}`)
            .toBeGreaterThan(2);
        }
      },
      esperar: async ({ page, combinacion, estado }) => {
        if (!ancha(combinacion)) {
          await expect(page.locator("#plantas-elementos")).toContainText("Web application");
          return;
        }
        if (en3d(combinacion, estado)) await nombresEnElDom(page);
      },
    },
    {
      nombre:
        "enfocar la planta de los servicios con el teclado (flechas); RePág y AvPág la mueven",
      hacer: async ({ page, combinacion, estado }) => {
        if (!ancha(combinacion)) return;
        // Nuestro selector (Web Awesome): «All», «Roles», «Services»…, de arriba abajo.
        await page.locator('#plantas-pisos wa-radio[value=""]').focus();
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowDown");
        await expect(page.locator("#plantas-pisos")).toHaveJSProperty("value", "f:service");
        if (!en3d(combinacion, estado)) return;
        // La vista también enfoca por su cuenta (RePág, AvPág), y el selector la sigue (onFocus).
        await expect(boton(page, "m:svc-web")).toBeVisible();
        await boton(page, "m:svc-web").focus();
        await page.keyboard.press("PageUp");
        await expect(page.locator("#plantas-pisos")).toHaveJSProperty("value", "f:org");
        await boton(page, "r:sys-owner").focus();
        await page.keyboard.press("PageDown");
        await expect(page.locator("#plantas-pisos")).toHaveJSProperty("value", "f:service");
      },
      esperar: async ({ page, combinacion, estado }) => {
        if (respaldo(combinacion, estado)) {
          await expect(
            page.locator('#plantas-3d .mae-floors-floor[data-floor="f:service"]'),
          ).toHaveClass(/is-focused/);
          return;
        }
        if (!en3d(combinacion, estado)) return;
        // Con una planta enfocada, sus botones a la vista; los de las otras, no.
        await expect(boton(page, "m:svc-web")).toBeVisible();
        await expect(boton(page, "m:svc-dir")).toBeVisible();
        await expect(boton(page, "i:rack-1")).toBeHidden();
        await expect(boton(page, "t:ops")).toBeHidden();
        // Y al lado, su grafo (focusGraph: el de vendor/quartz-chord-graph), con su nombre.
        await expect(page.locator("#plantas-3d .mae-floors3d-focus")).toBeVisible();
        await expect(page.locator("#plantas-3d .mae-floors3d-focus-title")).toHaveText("Services");
        expect((await nombresEnElDom(page)).length, "nombres de la planta").toBeGreaterThan(0);
      },
    },
    {
      nombre:
        "elegir un elemento con su botón: su enlace en la planta, marcado; lo ligado, data-tied",
      hacer: async ({ page, combinacion, estado }) => {
        if (respaldo(combinacion, estado)) await nodoViejo(page, "m:svc-web").click(CLIC);
        else if (en3d(combinacion, estado)) await boton(page, "m:svc-web").click(CLIC);
      },
      esperar: async ({ page, combinacion, estado }) => {
        if (!ancha(combinacion)) return;
        await expect(page.locator("#plantas-rail h2")).toHaveText("Web application");
        await expect(page.locator("#plantas-rail h2 a")).toHaveAttribute(
          "href",
          new RegExp(`/_/editor/${KB_LECTOR}/nodo/svc-web`),
        );
        await expect(page.locator("#plantas-rail .plantas-tipo")).toHaveText(
          `${T.kind.node} · Services`,
        );
        await expect(
          page.locator('#plantas-rail .plantas-ligados[data-rel="links-to"]'),
        ).toHaveText(new RegExp(`^${T.related.node["links-to"]}\\s*Web application design$`));
        // En la lista de documentos, el que enlaza aquí, marcado; el selector, en la planta enfocada.
        await expect(entrada(page, "d:web-design")).toHaveAttribute("data-tied", "");
        await expect(page.locator("#plantas-pisos")).toHaveJSProperty("value", "f:service");
        if (respaldo(combinacion, estado)) {
          await expect(nodoViejo(page, "m:svc-web")).toHaveClass(/is-selected/);
          return;
        }
        await expect(boton(page, "m:svc-web")).toHaveAttribute("data-selected", "true");
        // Su enlace en la planta (m:svc-web → m:svc-dns): el DNS, ligado y a la vista.
        await expect(boton(page, "m:svc-dns")).toHaveAttribute("data-tied", "true");
        await expect(boton(page, "m:svc-dns")).toBeVisible();
        // En otras plantas, lo ligado también (la máquina en la que corre); lo que no, oculto. En la
        // planta enfocada, lo que no es suyo sigue a la vista, sin ligar (el directorio).
        await expect(boton(page, "m:vm-web")).toHaveAttribute("data-tied", "true");
        await expect(boton(page, "m:vm-web")).toBeVisible();
        await expect(boton(page, "i:rack-2")).toHaveAttribute("data-tied", "false");
        await expect(boton(page, "i:rack-2")).toBeHidden();
        await expect(boton(page, "m:svc-dir")).toHaveAttribute("data-tied", "false");
        await expect(boton(page, "m:svc-dir")).toBeVisible();
        expect(await nombresEnElDom(page)).toContain("Web application");
        // «Estás aquí», en lo elegido.
        await expect(page.locator("#plantas-3d .mae-floors-here")).toBeVisible();
        await expect(page.locator("#plantas-3d .mae-floors-here-label")).toContainText(
          "Web application",
        );
      },
    },
    {
      nombre: "«Estás aquí»: el botón lo quita y lo vuelve a poner",
      hacer: async ({ page, combinacion, estado }) => {
        if (!en3d(combinacion, estado)) return;
        await page.locator("#plantas-aqui").click(CLIC);
        await expect(page.locator("#plantas-aqui")).toHaveAttribute("aria-pressed", "false");
        await expect(page.locator("#plantas-3d .mae-floors-here")).toBeHidden();
        await page.locator("#plantas-aqui").click(CLIC);
      },
      esperar: async ({ page, combinacion, estado }) => {
        if (!en3d(combinacion, estado)) return;
        await expect(page.locator("#plantas-aqui")).toHaveAttribute("aria-pressed", "true");
        await expect(page.locator("#plantas-3d .mae-floors-here")).toBeVisible();
        await expect(page.locator("#plantas-3d .mae-floors-here-label")).toContainText(
          "Web application",
        );
      },
    },
    {
      nombre: "acercar con +, alejar con − y volver con 0 (el foco, en la vista)",
      hacer: async ({ page, combinacion, estado }) => {
        if (respaldo(combinacion, estado)) {
          // La de antes, con las mismas teclas: el punto del elegido crece y vuelve.
          const punto = nodoViejo(page, "m:svc-web").locator(".mae-floors-dot");
          const ancho = async () => (await punto.boundingBox())?.width ?? 0;
          const antes = await ancho();
          await nodoViejo(page, "m:svc-web").focus();
          await page.keyboard.type("+");
          await expect.poll(ancho, "+ acerca").toBeGreaterThan(antes * 1.1);
          const cerca = await ancho();
          // Alejarse: la de antes no baja de la planta entera (zoom 1: vendor/mae-floors/src/zoom.ts).
          await page.keyboard.type("-");
          await page.keyboard.type("-");
          await expect.poll(ancho, "− aleja").toBeLessThan(cerca * 0.9);
          await expect.poll(ancho, "− no baja de la planta entera").toBeGreaterThan(antes - 1);
          await page.keyboard.type("0");
          await expect
            .poll(async () => Math.abs((await ancho()) - antes), "0 vuelve")
            .toBeLessThan(1);
          return;
        }
        if (!en3d(combinacion, estado)) return;
        // Las teclas las oye la vista (su raíz): el foco, en el botón del elegido.
        await boton(page, "m:svc-web").focus();
        const d0 = await distancia(page, "m:svc-web", "m:svc-dns");
        expect(d0, "distancia de partida").toBeGreaterThan(5);
        const razon = async () => (await distancia(page, "m:svc-web", "m:svc-dns")) / d0;
        await page.keyboard.type("+");
        await expect.poll(razon, "+ acerca (×1,25)").toBeGreaterThan(1.15);
        await page.keyboard.type("-");
        await page.keyboard.type("-");
        await expect.poll(razon, "− dos veces aleja (×0,8)").toBeLessThan(0.9);
        await page.keyboard.type("0");
        await expect
          .poll(async () => Math.abs((await razon()) - 1), "0 vuelve a la vista de partida")
          .toBeLessThan(0.03);
      },
      esperar: async ({ page, combinacion, estado }) => {
        if (respaldo(combinacion, estado))
          await expect(nodoViejo(page, "m:svc-web")).toHaveClass(/is-selected/);
        if (!en3d(combinacion, estado)) return;
        await expect(boton(page, "m:svc-web")).toHaveAttribute("data-selected", "true");
        await nombresEnElDom(page);
      },
    },
    {
      nombre: "elegir un documento de la lista con el teclado: lo que cubre, ligado",
      hacer: async ({ page, combinacion, estado }) => {
        if (!ancha(combinacion)) return;
        await entrada(page, "p:restore-db").focus();
        // Con el foco en la entrada (como al pasar por ella), lo que cubre, marcado sin elegirlo.
        if (en3d(combinacion, estado))
          await expect(boton(page, "m:svc-db")).toHaveAttribute("data-highlighted", "true");
        await page.keyboard.press("Enter");
      },
      esperar: async ({ page, combinacion, estado }) => {
        if (!ancha(combinacion)) {
          // En el teléfono, bajo la base de datos, el documento que la cubre; y lo que no tiene sitio.
          await expect(page.locator("#plantas-elementos")).toContainText("Restore the database");
          await expect(page.locator("#plantas-2d #plantas-sin-sitio")).toContainText(T.unanchored);
          return;
        }
        await expect(entrada(page, "p:restore-db")).toHaveAttribute("aria-pressed", "true");
        await expect(page.locator("#plantas-rail .plantas-tipo")).toHaveText(T.kind.document);
        await expect(page.locator("#plantas-rail h2")).toHaveText("Restore the database");
        await expect(
          page.locator('#plantas-rail .plantas-ligados[data-rel="covers"] li'),
        ).toHaveText(["Database", "Database VM"]);
        // Las plantas a las que llega, marcadas en el selector.
        await expect(page.locator("#plantas-pisos wa-radio[data-reached]")).toHaveText([
          "Services",
          "Platform",
        ]);
        // Al lado, lo que no tiene sitio.
        await expect(page.locator(".plantas-lado #plantas-sin-sitio")).toContainText(T.unanchored);
        if (!en3d(combinacion, estado)) return;
        // En la vista, lo que cubre: ligado, y una línea desde nuestra entrada (anchorFor) a cada uno.
        await expect(boton(page, "m:svc-db")).toHaveAttribute("data-tied", "true");
        await expect(boton(page, "m:vm-db")).toHaveAttribute("data-tied", "true");
        await expect(page.locator("#plantas-3d [data-selected='true']")).toHaveCount(0);
        await expect(page.locator("#plantas-3d .mae-floors3d-tie")).toHaveCount(2);
        // Elegido, ya no se marca por haber pasado por la entrada.
        await expect(page.locator("#plantas-3d [data-highlighted='true']")).toHaveCount(0);
        // Un documento no es un elemento del mapa: sin «Estás aquí».
        await expect(page.locator("#plantas-3d .mae-floors-here")).toBeHidden();
      },
    },
    {
      nombre: "Esc suelta lo elegido",
      hacer: async ({ page, combinacion }) => {
        if (!ancha(combinacion)) return;
        // El foco sigue en la entrada del documento (fuera de la vista): Esc lo oye la nuestra.
        await expect(entrada(page, "p:restore-db")).toBeFocused();
        await page.keyboard.press("Escape");
      },
      esperar: async ({ page, combinacion, estado }) => {
        if (!ancha(combinacion)) return;
        await expect(entrada(page, "p:restore-db")).toHaveAttribute("aria-pressed", "false");
        await expect(page.locator("#plantas-rail")).toHaveText(T.pickSomething);
        await expect(page.locator("#plantas-grupos [data-tied]")).toHaveCount(0);
        if (!en3d(combinacion, estado)) return;
        await expect(page.locator("#plantas-3d [data-selected='true']")).toHaveCount(0);
        await expect(page.locator("#plantas-3d [data-tied='true']")).toHaveCount(0);
        await expect(page.locator("#plantas-3d .mae-floors3d-tie")).toHaveCount(0);
      },
    },
  ],
});
