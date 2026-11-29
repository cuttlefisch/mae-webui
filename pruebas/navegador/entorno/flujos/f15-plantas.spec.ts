// SPDX-License-Identifier: GPL-3.0-or-later
// Flujo 15 — Ver las plantas de la KB (docs/flujos.org; ADR-122 de MAE): el mapa de la KB (el nodo
// «floor-model», floor_model/1) en 3D con el módulo de MAE (vendor/mae-floors) en pantalla ancha:
// cargar, girar, enfocar una planta y elegir un elemento (lo suyo, opaco en todas las plantas; lo
// demás, atenuado; al lado, los documentos que lo cubren). En el teléfono, una planta cada vez (2D).
// El mapa es el ejemplo sintético del contrato (pruebas/datos/plantas/example.json), con las páginas
// de su KB pasadas a la KB del lector.
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { origenLector } from "../../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  KB_LECTOR,
  vincular,
} from "../../../../desarrollo/demonio-lector.ts";
import { FLOOR_MODEL_NODE } from "../../../../src/editor/vista-plantas.ts";
import { ANCHOS, asentar, probarFlujo, type Combinacion } from "../../../flujos/flujo.ts";
import { sePisan } from "../../../flujos/geometria.ts";
import { montarEntornoServidor, type EntornoServidor } from "../entorno-servidor.ts";
import { entrarComo } from "./sesion.ts";

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });

const ORIGEN = origenLector();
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

/**
 * Lo menos que mide la escena en 3D a 1366 y a 1920: lo mínimo del propio módulo (cuadrada, 28rem:
 * 448 px; floors.css). Medido el 29/11: 504 (Chromium) y 512 (Firefox) a 1366. Con la escena de
 * 60 px de antes (efe2a3e), cae de sobra.
 */
const ESCENA_MINIMA = { ancho: 448, alto: 448 } as const;
/** Un clic que no llega (algo encima) falla en segundos y dice por qué, no al acabarse el plazo. */
const CLIC = { timeout: 10_000 } as const;

/**
 * Los nombres a la vista (.mae-floors-tag, en el plano de encima): ninguno pisa a otro. Devuelve de
 * cuáles son (data-for), para comprobar que está el del elegido.
 */
async function nombresSinPisarse(page: Page): Promise<string[]> {
  // Los nombres se recolocan cuando la vista se asienta (tras enfocar, elegir o acercar).
  await asentar(page);
  const nombres = await page.locator("#plantas-3d .mae-floors-tag").evaluateAll((els) =>
    els.flatMap((e) => {
      const r = e.getBoundingClientRect();
      const c = getComputedStyle(e);
      if (r.width === 0 || r.height === 0 || c.display === "none" || c.visibility === "hidden")
        return [];
      if (Number(c.opacity) === 0) return [];
      return [
        {
          para: e.getAttribute("data-for") ?? "?",
          letra: c.fontSize,
          caja: { x: r.left, y: r.top, d: r.right, b: r.bottom },
        },
      ];
    }),
  );
  const pisan: string[] = [];
  for (const [i, a] of nombres.entries())
    for (const b of nombres.slice(i + 1))
      if (sePisan(a.caja, b.caja)) pisan.push(`${a.para} / ${b.para}`);
  expect(pisan, "nombres que se pisan").toEqual([]);
  for (const n of nombres) expect(n.letra, `tamaño del nombre de ${n.para}`).toBe("12px");
  return nombres.map((n) => n.para);
}

/** Dónde está y cuánto mide el círculo de un nodo (en la ventana). */
interface Marca {
  x: number;
  y: number;
  ancho: number;
}
async function marcaDe(page: Page, id: string): Promise<Marca> {
  // El punto del nodo (.mae-floors-dot): el primer círculo de un grupo es su anillo de detrás.
  const c = await nodo(page, id).locator(".mae-floors-dot").boundingBox();
  if (c === null) throw new Error(`${id}: su círculo no se ve`);
  return { x: c.x + c.width / 2, y: c.y + c.height / 2, ancho: c.width };
}
/** Lo que se guarda entre pasos: dónde estaba el elegido antes de acercarse y antes de mover. */
interface Estado {
  antes?: Marca;
  antesDeMover?: Marca;
}
/** Arrastrar no deja texto elegido (los nombres son texto: se veían resaltados). */
async function sinTextoElegido(page: Page): Promise<void> {
  expect(await page.evaluate(() => getSelection()?.toString() ?? ""), "texto elegido").toBe("");
}
/** Un nodo, en su sitio (dentro de 3 px; mae-87 mide 1,3/0,5). */
function cerca(a: Marca, b: Marca, dx = 0, dy = 0): void {
  expect(Math.abs(a.x + dx - b.x), "x").toBeLessThanOrEqual(3);
  expect(Math.abs(a.y + dy - b.y), "y").toBeLessThanOrEqual(3);
}

/** La pantalla ancha (3D, el módulo de MAE) o el teléfono (una planta cada vez). */
const ancha = (c: Combinacion) => c.ancho >= 761;
const nodo = (page: Page, id: string) =>
  page.locator(`#plantas-3d g.mae-floors-node[data-id="${id}"]`);
const opacidad = async (page: Page, id: string) =>
  Number(await nodo(page, id).getAttribute("opacity"));

/** 1920 y 1366 (lo que pide la vista en 3D) y el teléfono; claro y oscuro. */
const COMBINACIONES: readonly Combinacion[] = ANCHOS.filter(([a]) => a !== 1024).flatMap(
  ([ancho, alto]) => (["claro", "oscuro"] as const).map((modo) => ({ ancho, alto, modo })),
);

probarFlujo<Estado>({
  id: "Flujo 15",
  titulo: "Ver las plantas de la KB",
  combinaciones: COMBINACIONES,
  // Una planta se proyecta sobre otra: lo de plantas distintas no se pisa; en la misma, sí (medir.ts).
  capas: ["#plantas-3d .mae-floors-floor"],
  preparar: async ({ page, context }) => {
    await entrarComo(page, context, "usuario1", ORIGEN);
    return {};
  },
  pasos: [
    {
      nombre: "las plantas: se carga el mapa",
      hacer: async ({ page }) => {
        await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/plantas`);
      },
      esperar: async ({ page, combinacion }) => {
        await expect(page.locator("#plantas-estado")).toHaveText("6 floors, 30 elements.", {
          timeout: 30_000,
        });
        // La vista, en el idioma de la interfaz (inglés por omisión): su lang, para el lector
        // de pantalla y para los textos propios de Web Awesome.
        await expect(page.locator("#plantas")).toHaveAttribute("lang", "en");
        await expect(page.locator("#plantas h1")).toHaveText("Floors");
        if (ancha(combinacion)) {
          await expect(page.locator("#plantas-ancho")).toBeVisible();
          // Los grupos, por su nombre del catálogo, nunca el tipo tal cual («procedure»).
          await expect(
            page.locator("#plantas-grupos .plantas-grupo-titulo > span:first-child"),
          ).toHaveText(["Procedures", "Designs", "Aspects"]);
          await expect(page.locator("#plantas-2d")).toBeHidden();
          await expect(page.locator("#plantas-3d .mae-floors-floor")).toHaveCount(6);
          // Ningún texto en las plantas: todo va en el plano de encima, con halo y medible (un grupo es
          // un anillo detrás de su punto, no un «×2»).
          await expect(page.locator("#plantas-3d .mae-floors-floor text")).toHaveCount(0);
          // La escena tiene su sitio (el 29/11 se quedaba en ~60 px de ancho y sin alto).
          const escena = await page.locator("#plantas-3d .mae-floors-stage").boundingBox();
          test.info().annotations.push({
            type: "escena",
            description: `${String(Math.round(escena?.width ?? 0))}×${String(Math.round(escena?.height ?? 0))}`,
          });
          expect(escena?.width ?? 0, "ancho de la escena").toBeGreaterThanOrEqual(
            ESCENA_MINIMA.ancho,
          );
          expect(escena?.height ?? 0, "alto de la escena").toBeGreaterThanOrEqual(
            ESCENA_MINIMA.alto,
          );
          await nombresSinPisarse(page);
          // Los colores del módulo son los de la página (8f33faa: no se aplicaban y nadie lo veía).
          const colores = await page.evaluate(() => {
            const vista = document.querySelector("#plantas-3d .mae-floors");
            const hoja = document.querySelector("#plantas");
            return {
              tinta: vista ? getComputedStyle(vista).color : "",
              texto: hoja ? getComputedStyle(hoja).color : "?",
            };
          });
          expect(colores.tinta, "la tinta del módulo, la del texto").toBe(colores.texto);
        } else {
          await expect(page.locator("#plantas-2d")).toBeVisible();
          await expect(page.locator("#plantas-ancho")).toBeHidden();
        }
      },
    },
    {
      nombre: "girar (arrastrar) o, en el teléfono, cambiar de planta",
      hacer: async ({ page, combinacion }) => {
        if (!ancha(combinacion)) {
          await page.locator("#plantas-planta wa-radio", { hasText: "Services" }).click(CLIC);
          return;
        }
        // Con la escena a la vista (la pasada de contraste desplaza la página para medir, y su esquina
        // de arriba podía quedar bajo la cabecera).
        await page.locator("#plantas-3d .mae-floors-stage").scrollIntoViewIfNeeded();
        const pila = page.locator("#plantas-3d .mae-floors-stack");
        const antes = await pila.evaluate((e) => (e as HTMLElement).style.transform);
        const caja = await page.locator("#plantas-3d .mae-floors-stage").boundingBox();
        if (caja === null) throw new Error("la escena no se ve");
        // Desde el borde izquierdo de la escena, a media altura: sin nodos, y lejos de la cabecera.
        const x = caja.x + 12;
        const y = caja.y + caja.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + 120, y + 40, { steps: 6 });
        await page.mouse.up();
        await expect
          .poll(() => pila.evaluate((e) => (e as HTMLElement).style.transform))
          .not.toBe(antes);
        await sinTextoElegido(page);
      },
      esperar: async ({ page, combinacion }) => {
        if (!ancha(combinacion))
          await expect(page.locator("#plantas-elementos")).toContainText("Web application");
      },
    },
    {
      nombre: "enfocar la planta de los servicios",
      hacer: async ({ page, combinacion }) => {
        if (!ancha(combinacion)) return;
        // Nuestro selector (Web Awesome), no el del módulo, que no se ve.
        await expect(page.locator("#plantas-3d .mae-floors-list")).toBeHidden();
        await page.locator("#plantas-pisos wa-radio", { hasText: "Services" }).click(CLIC);
      },
      esperar: async ({ page, combinacion }) => {
        if (!ancha(combinacion)) return;
        await expect(
          page.locator('#plantas-3d .mae-floors-floor[data-floor="f:service"]'),
        ).toHaveClass(/is-focused/);
        // El plano enfocado, del fondo de la página: oscuro en oscuro, claro en claro.
        const luz = await page
          .locator('#plantas-3d .mae-floors-floor[data-floor="f:service"]')
          .evaluate((e) => {
            // Por un lienzo de 1×1: da 0–255 sea cual sea la forma del color (rgb(), color(srgb …) de
            // color-mix, con alfa), sobre el fondo de la página.
            const lienzo = document.createElement("canvas").getContext("2d");
            if (!lienzo) return -1;
            lienzo.fillStyle = getComputedStyle(document.body).backgroundColor;
            lienzo.fillRect(0, 0, 1, 1);
            lienzo.fillStyle = getComputedStyle(e).backgroundColor;
            lienzo.fillRect(0, 0, 1, 1);
            const [r = 0, g = 0, b = 0] = lienzo.getImageData(0, 0, 1, 1).data;
            return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
          });
        if (combinacion.modo === "oscuro") expect(luz, "plano enfocado, oscuro").toBeLessThan(0.3);
        else expect(luz, "plano enfocado, claro").toBeGreaterThan(0.7);
        // Con una planta enfocada, sus nombres a la vista, sin pisarse.
        expect(
          (await nombresSinPisarse(page)).length,
          "nombres de la planta enfocada",
        ).toBeGreaterThan(0);
      },
    },
    {
      nombre: "elegir un elemento: su columna y lo suyo, opacos; lo demás, atenuado",
      hacer: async ({ page, combinacion }) => {
        if (!ancha(combinacion)) return;
        await nodo(page, "m:svc-web").click(CLIC);
      },
      esperar: async ({ page, combinacion }) => {
        if (!ancha(combinacion)) return;
        await expect(nodo(page, "m:svc-web")).toHaveClass(/is-selected/);
        expect(await nombresSinPisarse(page)).toContain("m:svc-web");
        // Su columna (c:web), en otras plantas: opaca.
        expect(await opacidad(page, "i:fw-1")).toBe(1);
        expect(await opacidad(page, "m:perimeter")).toBe(1);
        // En la planta enfocada, lo que no es suyo: casi opaco; en las otras, atenuado.
        // (m:svc-dns no: el servicio web se conecta a él, y es de lo suyo. m:svc-dir no tiene que ver.)
        expect(await opacidad(page, "m:svc-dns"), "m:svc-dns, enlazado").toBe(1);
        expect(await opacidad(page, "m:svc-dir"), "m:svc-dir, sin enlace").toBeLessThan(1);
        // En otra planta, sin lazo con el servicio web (ties() del módulo: la sala sí lo tiene, por la
        // cadena de abajo; el otro armario, no).
        expect(await opacidad(page, "i:rack-2"), "i:rack-2, sin lazo").toBeLessThan(0.5);
        await expect(page.locator("#plantas-rail h2")).toHaveText("Web application");
        await expect(page.locator("#plantas-rail h2 a")).toHaveAttribute(
          "href",
          new RegExp(`/_/editor/${KB_LECTOR}/nodo/svc-web`),
        );
        await expect(page.locator("#plantas-rail .plantas-tipo")).toHaveText("Element · Services");
        await expect(
          page.locator('#plantas-rail .plantas-ligados[data-rel="links-to"]'),
        ).toHaveText(/^Linked from\s*Web application design$/);
        // En la lista de documentos, el que enlaza aquí, marcado; el selector, en la planta enfocada.
        await expect(
          page.locator('#plantas-grupos .plantas-entrada[data-id="d:web-design"]'),
        ).toHaveAttribute("data-tied", "");
        await expect(page.locator("#plantas-pisos")).toHaveJSProperty("value", "f:service");
      },
    },
    {
      nombre: "acercarse con la rueda sobre el elegido: se queda bajo el puntero",
      hacer: async ({ page, combinacion, estado }) => {
        if (!ancha(combinacion)) return;
        const antes = await marcaDe(page, "m:svc-web");
        estado.antes = antes;
        await page.mouse.move(antes.x, antes.y);
        await page.mouse.wheel(0, -600);
        await asentar(page);
      },
      esperar: async ({ page, combinacion, estado }) => {
        if (!ancha(combinacion) || !estado.antes) return;
        const ahora = await marcaDe(page, "m:svc-web");
        expect(ahora.ancho / estado.antes.ancho, "cuánto se acercó").toBeGreaterThan(1.5);
        cerca(estado.antes, ahora);
        expect(await nombresSinPisarse(page)).toContain("m:svc-web");
      },
    },
    {
      nombre: "mover la planta arrastrando: va con el puntero y el elegido sigue elegido",
      hacer: async ({ page, combinacion, estado }) => {
        if (!ancha(combinacion)) return;
        estado.antesDeMover = await marcaDe(page, "m:svc-web");
        const caja = await page.locator("#plantas-3d .mae-floors-stage").boundingBox();
        if (caja === null) throw new Error("la escena no se ve");
        // Desde un borde de la escena, donde no hay nodos.
        const x = caja.x + 20;
        const y = caja.y + caja.height - 20;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x - 60, y - 30, { steps: 6 });
        await page.mouse.up();
        await asentar(page);
      },
      esperar: async ({ page, combinacion, estado }) => {
        if (!ancha(combinacion) || !estado.antesDeMover) return;
        cerca(estado.antesDeMover, await marcaDe(page, "m:svc-web"), -60, -30);
        await expect(nodo(page, "m:svc-web")).toHaveClass(/is-selected/);
        await sinTextoElegido(page);
        await nombresSinPisarse(page);
      },
    },
    {
      nombre: "«0» con el foco en la vista: vuelve la planta entera",
      hacer: async ({ page, combinacion }) => {
        if (!ancha(combinacion)) return;
        // Las teclas las oye la vista (su raíz): el foco, dentro.
        await nodo(page, "m:svc-web").focus();
        await page.keyboard.press("0");
        await asentar(page);
      },
      esperar: async ({ page, combinacion, estado }) => {
        if (!ancha(combinacion) || !estado.antes) return;
        const ahora = await marcaDe(page, "m:svc-web");
        cerca(estado.antes, ahora);
        expect(Math.abs(ahora.ancho - estado.antes.ancho), "tamaño de antes").toBeLessThanOrEqual(
          1,
        );
      },
    },
    {
      nombre: "otro elemento: en lo que descansa, hasta la sala, y lo que lo cubre",
      hacer: async ({ page, combinacion }) => {
        if (!ancha(combinacion)) return;
        await nodo(page, "m:svc-db").click(CLIC);
      },
      esperar: async ({ page, combinacion }) => {
        if (!ancha(combinacion)) {
          await expect(page.locator("#plantas-elementos")).toContainText("Restore the database");
          return;
        }
        // La máquina en la que descansa, en la planta de abajo: opaca, con su escalera.
        // En lo que descansa, planta a planta hasta la sala: opaco, con una escalera por salto.
        const cadena = ["m:svc-db", "m:vm-db", "m:hv-2", "i:srv-2", "i:rack-1", "i:room-a"];
        expect(await nombresSinPisarse(page)).toContain("m:svc-db");
        for (const id of cadena) expect(await opacidad(page, id), id).toBe(1);
        for (const [desde, hasta] of cadena.slice(0, -1).map((d, i) => [d, cadena[i + 1]]))
          await expect(
            page.locator(
              `#plantas-3d .mae-floors-stair-anchor[data-from="${String(desde)}"][data-to="${String(hasta)}"]`,
            ),
          ).toHaveCount(1);
        // Lo que descansa en él (hacia arriba) no: un salto; lo demás de la sala, atenuado.
        expect(await opacidad(page, "i:rack-2")).toBeLessThan(1);
        // En la planta enfocada, sin lazo con la base de datos (el servicio web sí: se conecta a ella).
        expect(await opacidad(page, "m:svc-mon"), "m:svc-mon, sin lazo").toBeLessThan(1);
        await expect(page.locator('#plantas-rail .plantas-ligados[data-rel="covers"]')).toHaveText(
          /^Covered by\s*Restore the database$/,
        );
      },
    },
    {
      nombre: "elegir un documento de la lista: lo que cubre, a un lado; sus plantas, marcadas",
      hacer: async ({ page, combinacion }) => {
        if (!ancha(combinacion)) return;
        await page.locator('#plantas-grupos .plantas-entrada[data-id="p:restore-db"]').click(CLIC);
      },
      esperar: async ({ page, combinacion }) => {
        if (!ancha(combinacion)) {
          // En el teléfono, lo que no tiene sitio, bajo la lista.
          await expect(page.locator("#plantas-2d #plantas-sin-sitio")).toContainText(
            "Not on the map",
          );
          return;
        }
        await expect(
          page.locator('#plantas-grupos .plantas-entrada[data-id="p:restore-db"]'),
        ).toHaveAttribute("aria-pressed", "true");
        await expect(page.locator("#plantas-rail .plantas-tipo")).toHaveText("Document");
        await expect(page.locator("#plantas-rail h2")).toHaveText("Restore the database");
        await expect(
          page.locator('#plantas-rail .plantas-ligados[data-rel="covers"] li'),
        ).toHaveText(["Database", "Database VM"]);
        // Lo que cubre, en la escena: elegido el documento, sus elementos, opacos.
        expect(await opacidad(page, "m:svc-db")).toBe(1);
        expect(await opacidad(page, "m:vm-db")).toBe(1);
        // Las plantas a las que llega, marcadas en el selector.
        await expect(page.locator("#plantas-pisos wa-radio[data-reached]")).toHaveText([
          "Services",
          "Platform",
        ]);
        // Al lado, lo que no tiene sitio.
        await expect(page.locator(".plantas-lado #plantas-sin-sitio")).toContainText(
          "Not on the map",
        );
        // Las escaleras de un documento salen de la lista del módulo, que no se ve: no se dibujan.
        await expect(page.locator("#plantas-3d .mae-floors-stair-covers").first()).toBeHidden();
      },
    },
  ],
});
