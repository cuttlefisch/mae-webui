// SPDX-License-Identifier: GPL-3.0-or-later
// Flujo 15 — Ver las plantas de la KB (docs/flujos.org; ADR-122 de MAE, enmienda 2): el mapa de la KB
// (el nodo «floor-model», floor_model/1) en pantalla ancha con la vista en 3D de MAE
// (vendor/mae-floors-v2): cargar (sin lista de plantas ni cambio de disposición), el nombre de cada
// planta junto a su losa (pulsarlo la enfoca), girar, desplazar y acercar con el ratón, elegir un
// elemento y luego otro con un solo clic, sus puertos en el panel, «Estás aquí», «Restablecer la
// vista», elegir un documento con el teclado y soltarlo con Esc. En el teléfono y donde el navegador no
// da WebGL2 (Firefox sin GPU), los grupos de la escena como listas anidadas: se comprueban ellas, no se
// saltan.
// El mapa es el inventario ficticio (pruebas/datos/plantas/inventario.json), con las páginas de su KB
// pasadas a la KB del lector.
import { readdirSync, readFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { origenLector } from "../../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  KB_LECTOR,
  vincular,
} from "../../../../desarrollo/demonio-lector.ts";
import { rutaDe } from "../../../../src/editor/rutas.ts";
import { FLOOR_MODEL_NODE, cameraKey } from "../../../../src/editor/vista-plantas.ts";
import { FLOORS_TEXT } from "../../../../src/editor/textos-plantas.ts";
import { FLOORS_KB_KEY } from "../../../../src/editor/plantas-otra-kb.ts";
import { NO_FLOORS_KEY } from "../../../../src/editor/plantas-enlace.ts";
import { ANCHOS, asentar, probarFlujo, type Combinacion } from "../../../flujos/flujo.ts";
import { esquinasSePisan, penetracion, type Punto } from "../../../flujos/geometria.ts";
import { montarEntornoServidor, type EntornoServidor } from "../entorno-servidor.ts";
import { entrarComo } from "./sesion.ts";

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });

const ORIGEN = origenLector();
const T = FLOORS_TEXT.en;
let entorno: EntornoServidor | undefined;

/** El inventario ficticio, con las páginas de su KB en la KB del lector. */
function mapaDeLaPrueba(): string {
  const doc = JSON.parse(
    readFileSync(new URL("../../../datos/plantas/inventario.json", import.meta.url), "utf8"),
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

/**
 * Otra KB, de mapa y sin la página «floor-model»: las páginas del inventario ficticio de MAE (su tipo,
 * «:MAP: in», y sus páginas, una por fichero: pruebas/datos/plantas/derivado/semilla), y la vista enseña
 * lo que deriva el demonio (kb/query.floor_model). Lo que debe derivar es esperado.json, el de MAE en la
 * misma etiqueta: el paso lo comprueba por sus plantas y sus elementos.
 */
const KB_MAPA = "mapa-derivado";
/**
 * Una KB sin mapa (ni página «floor-model» ni tipo con «:MAP: in»), de la que quien lee abre «Plantas»:
 * la vista busca la KB que lo tiene y va a ella (plantas-otra-kb.ts). La primera, la del entorno, tiene
 * su mapa en la página, que MAE no deriva: la que se encuentra es KB_MAPA.
 */
const KB_SIN_MAPA = "sin-mapa";
const DERIVADO = new URL("../../../datos/plantas/derivado/", import.meta.url);
/** Las páginas de semilla/ (un fichero por nodo, en sus carpetas), por su ruta en ella. */
const paginasDerivado = (): Record<string, string> => {
  const raiz = new URL("semilla/", DERIVADO);
  return Object.fromEntries(
    readdirSync(raiz, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".org"))
      .map((f) => [f, readFileSync(new URL(f, raiz), "utf8")]),
  );
};
const ESPERADO = JSON.parse(readFileSync(new URL("esperado.json", DERIVADO), "utf8")) as {
  floors: { id: string }[];
  nodes: unknown[];
};
/** Sus plantas como las nombra la vista: la de enlace de datos, plegada en la de red (foldedModel). */
const PLANTAS_ESPERADO = ESPERADO.floors.filter((f) => f.id !== "layer:datalink");

const PAGINA_MAPA = `:PROPERTIES:\n:ID: ${FLOOR_MODEL_NODE}\n:END:\n#+title: Mapa de las plantas\n\n#+begin_src json\n${mapaDeLaPrueba()}\n#+end_src\n`;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  entorno = await montarEntornoServidor({
    origen: ORIGEN,
    topeSesionS: 600,
    paginas: { "floor-model.org": PAGINA_MAPA },
    kbs: [
      { kb: KB_MAPA, paginas: paginasDerivado(), papel: "editor" },
      {
        kb: KB_SIN_MAPA,
        paginas: {
          "nota.org": ":PROPERTIES:\n:ID: nota-sin-mapa\n:END:\n#+title: Una nota\n\nTexto.\n",
        },
        papel: "viewer",
      },
    ],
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
/**
 * Las plantas del inventario, de abajo arriba (como las apila la vista), con la de enlace de datos ya
 * plegada en la de red (foldedModel: el DEFAULT_MERGE de MAE, enmienda 5 de ADR-122).
 */
const PLANTAS = [
  ["layer:physical", "Physical"],
  ["layer:network", "Network"],
  ["layer:hosts", "Hosts"],
  ["layer:services", "Services and applications"],
  ["layer:organisation", "Organisation"],
] as const;
/**
 * El ángulo de la cámara de partida del módulo (Home: su ISO). Su zoom no es fijo: desde la PR #1171 de
 * MAE, Home encuadra la pila en la escena, así que depende de su tamaño (se mide por dónde quedan las
 * cosas, no por su valor).
 */
const CASA = { yaw: 32, tilt: 66 } as const;

/** Lo que se guarda entre pasos. */
interface Estado {
  /** Si el navegador da WebGL2: entonces, la vista en 3D; si no, la lista anidada. */
  webgl?: boolean;
  /** Dónde estaba el botón de un elemento con la cámara de partida (para «Restablecer la vista»). */
  casa?: { x: number; y: number };
  /** La planta que se enfocó por su nombre (la primera con el nombre a la vista). */
  planta?: string;
  /** Un elemento de otra planta que se veía antes de enfocar una (y se vuelve a ver al soltarla). */
  otro?: string;
  /** Cuántos elementos se veían en la vista de partida, antes de alejarse. */
  vistos?: number;
}

/** La pantalla ancha (la vista de MAE, o la lista sin WebGL2) o el teléfono (la lista). */
const ancha = (c: Combinacion) => c.ancho >= 761;
const en3d = (c: Combinacion, e: Estado) => ancha(c) && e.webgl === true;
const enLista = (c: Combinacion, e: Estado) => !ancha(c) || e.webgl === false;

/** El botón de un elemento en el plano de encima de la vista en 3D (uno por elemento). */
const boton = (page: Page, id: string): Locator =>
  page.locator(`#plantas-3d .mae-floors3d-node[data-id="${id}"]`);
/** El nombre de una planta, en la escena. */
const nombrePlanta = (page: Page, floor: string): Locator =>
  page.locator(`#plantas-3d .mae-floors3d-layer[data-floor="${floor}"]`);
/** Su entrada en nuestras listas (los documentos y los aspectos). */
const entrada = (page: Page, id: string): Locator =>
  page.locator(`#plantas-grupos .plantas-entrada[data-id="${id}"]`);
/** El enlace a la página de un elemento de la KB del lector. */
const hrefDe = (id: string) => rutaDe({ vista: "nodo", kb: KB_LECTOR, nodo: id });

/** El centro de un botón de la vista en 3D, en la ventana. */
async function centro(page: Page, id: string): Promise<{ x: number; y: number }> {
  const c = await boton(page, id).boundingBox();
  if (c === null) throw new Error(`${id}: su botón no se ve`);
  return { x: c.x + c.width / 2, y: c.y + c.height / 2 };
}

/**
 * Pulsa un elemento de la escena donde se ve, como lo haría quien lo usa: un clic en el lienzo, que elige
 * lo que hay dibujado debajo (enmienda 5 de ADR-122, PR #1213 de MAE; el botón del plano de encima queda
 * para el teclado y no toma el puntero). Prueba, del centro de su caja hacia fuera (una rejilla de 5 × 5),
 * los puntos donde lo de encima es el lienzo (ningún nombre ni mando), hasta que queda elegido: en la
 * pila, lo de una planta de arriba puede caer delante de lo de abajo (es la geometría, no un fallo). Si
 * ninguno lo elige, falla.
 */
async function pulsarDondeSeVe(page: Page, id: string): Promise<void> {
  // A la vista primero (con la tabla de puertos al lado, la escena puede quedar más abajo).
  await boton(page, id).scrollIntoViewIfNeeded(CLIC);
  const puntos = await page.evaluate((id) => {
    const b = document.querySelector(`#plantas-3d .mae-floors3d-node[data-id="${CSS.escape(id)}"]`);
    const lienzo = document.querySelector("#plantas-3d canvas.mae-floors3d-canvas");
    if (!b || !lienzo) return null;
    const r = b.getBoundingClientRect();
    const pasos = [0.5, 0.3, 0.7, 0.1, 0.9];
    return pasos.flatMap((fy) =>
      pasos.flatMap((fx) => {
        const x = r.left + r.width * fx;
        const y = r.top + r.height * fy;
        return document.elementFromPoint(x, y) === lienzo ? [{ x, y }] : [];
      }),
    );
  }, id);
  if (puntos === null) throw new Error(`${id}: no está en la escena`);
  expect(puntos.length, `${id}: algún punto de su caja, sin nada encima`).toBeGreaterThan(0);
  for (const p of puntos) {
    await page.mouse.click(p.x, p.y);
    const elegido = await boton(page, id)
      .evaluate(
        (b) =>
          new Promise<boolean>((listo) => {
            // Dos fotogramas: lo que el clic elige se marca en el siguiente.
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                listo(b.getAttribute("data-selected") === "true");
              }),
            );
          }),
      )
      .catch(() => false);
    if (elegido) return;
  }
  throw new Error(`${id}: ningún clic donde se ve lo elige`);
}

/**
 * Elige un armario por su nombre en la escena (un clic: el que se vea, en su planta o en la de arriba,
 * donde nombra el grupo de lo que lleva; el módulo esconde los que chocan, y si no se ve ninguno, se
 * acerca con la rueda hasta que aparece) y, con «Ver sus equipos»,
 * acerca hasta que `equipo`, una de sus piezas, se puede pulsar: de lejos es demasiado fino (no toma
 * clics) y el nombre del armario lo dice. Al acercar, el botón se va y el foco pasa a la escena.
 */
async function verSusEquipos(
  page: Page,
  armario: string,
  nombre: string,
  equipo: string,
): Promise<void> {
  const etiqueta = page
    .locator(`#plantas-3d button.mae-floors3d-region[data-id="${armario}"]:not([hidden])`)
    .first();
  await expect(boton(page, equipo)).toHaveAttribute("data-thin", "true");
  // Si su nombre no cabe aún entre los demás (en 1366, de lejos), quien lo busca acerca la rueda hacia él
  // hasta que aparece: como mucho ocho pasos, y sus equipos aún demasiado finos para pulsarlos.
  for (let i = 0; i < 8 && (await etiqueta.count()) === 0; i++) {
    const c = await centro(page, equipo);
    await page.mouse.move(c.x, c.y);
    await page.mouse.wheel(0, -100);
    await asentar(page);
  }
  await expect(boton(page, equipo)).toHaveAttribute("data-thin", "true");
  await expect(etiqueta).toHaveAttribute("data-thin", "true");
  await expect(etiqueta).toHaveAttribute("title", `${nombre} (${T.showDevices})`);
  await etiqueta.click(CLIC);
  await expect(page.locator("#plantas-rail h2")).toHaveText(nombre);
  const ver = page.locator("#plantas-rail .plantas-ver-equipos");
  await expect(ver).toBeVisible();
  await expect(ver).toHaveText(T.showDevicesButton);
  const antes = await camaraGuardada(page);
  await ver.click(CLIC);
  await asentar(page);
  // La cámara antes y después, en el informe: si lo que se ve tras acercar no es lo esperado, de dónde
  // venía y adónde fue.
  process.stdout.write(
    `ver sus equipos: ${JSON.stringify({ armario, antes, despues: await camaraGuardada(page) })}\n`,
  );
  await expect(boton(page, equipo)).toHaveAttribute("data-thin", "false");
  await expect(ver).toBeHidden();
  await expect(page.locator("#plantas-3d canvas.mae-floors3d-canvas")).toBeFocused();
}

/**
 * Acerca con la rueda, sobre `id`, hasta que se puede pulsar (las piezas de un armario, de lejos, son
 * demasiado finas): la rueda acerca hacia el puntero, así que sigue debajo. Mientras está escondido en
 * un recuento (una región plegada, PR #1172 de MAE), apunta a lo primero de `dentroDe` que se vea (de
 * dentro afuera: su armario, su sala, su zona…), o al centro de la escena. Como mucho doce pasos.
 */
async function acercarHasta(
  page: Page,
  id: string,
  dentroDe: readonly string[] = [],
): Promise<void> {
  const pulsable = async () =>
    (await boton(page, id).isVisible()) &&
    (await boton(page, id).getAttribute("data-thin")) !== "true";
  for (let i = 0; i < 12; i++) {
    if (await pulsable()) return;
    let c: { x: number; y: number } | undefined;
    for (const d of [id, ...dentroDe]) {
      // Sin esperar: lo que no se ve aún, no está (boundingBox esperaría a que apareciera).
      const l = page
        .locator(
          `#plantas-3d .mae-floors3d-node[data-id="${d}"]:visible, #plantas-3d .mae-floors3d-region[data-id="${d}"]:visible`,
        )
        .first();
      if ((await l.count()) === 0) continue;
      const caja = await l.boundingBox(CLIC);
      if (caja && caja.width > 0) {
        c = { x: caja.x + caja.width / 2, y: caja.y + caja.height / 2 };
        break;
      }
    }
    // Ni él ni lo que lo contiene a la vista (el recuento de una región puede no pintarse si pisa otro
    // nombre: ADR-122 de MAE lo anota): hacia el centro de la escena, hasta que aparezca algo de ello.
    if (!c) {
      const e = await page.locator("#plantas-3d .mae-floors3d-stage").boundingBox(CLIC);
      if (e === null) throw new Error("la escena no se ve");
      c = { x: e.x + e.width / 2, y: e.y + e.height / 2 };
    }
    await page.mouse.move(c.x, c.y);
    await page.mouse.wheel(0, -100);
    await asentar(page);
  }
  expect(await pulsable(), `${id}: tras doce pasos de rueda, se puede pulsar`).toBe(true);
}

/** El centro de un botón de la vista en 3D, en la escena (no en la ventana: la página puede desplazarse). */
async function enLaEscena(page: Page, id: string): Promise<{ x: number; y: number }> {
  const c = await centro(page, id);
  const e = await page.locator("#plantas-3d .mae-floors3d-stage").boundingBox();
  if (e === null) throw new Error("la escena no se ve");
  return { x: c.x - e.x, y: c.y - e.y };
}

/** La cámara que la vista dejó guardada para la KB (onCamera), o null. */
async function camaraGuardada(
  page: Page,
): Promise<{ yaw: number; tilt: number; zoom: number; target: number[] } | null> {
  return page.evaluate((k) => {
    const v = localStorage.getItem(k);
    return v === null
      ? null
      : (JSON.parse(v) as { yaw: number; tilt: number; zoom: number; target: number[] });
  }, cameraKey(KB_LECTOR));
}

/**
 * «Restablecer la vista», y esperar a que la cámara llegue: su ángulo de partida y la escena quieta
 * (sw:s1 en el mismo sitio diez fotogramas seguidos). El viaje es de three.js, no una animación CSS:
 * asentar() no lo ve, y lo que se elige a mitad de viaje puede quedar plegado al llegar.
 */
async function restablecer(page: Page): Promise<void> {
  await page.locator("#plantas-reiniciar").click(CLIC);
  await expect
    .poll(async () => {
      const c = await camaraGuardada(page);
      return c && { yaw: c.yaw, tilt: c.tilt };
    }, "el ángulo de partida")
    .toEqual(CASA);
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const sitio = () =>
            document
              .querySelector('#plantas-3d .mae-floors3d-node[data-id="sw:s1"]')
              ?.getBoundingClientRect();
          const antes = sitio();
          for (let i = 0; i < 10; i++) await new Promise((r) => requestAnimationFrame(r));
          const ahora = sitio();
          if (antes === undefined || ahora === undefined) return Number.POSITIVE_INFINITY;
          return Math.hypot(ahora.x - antes.x, ahora.y - antes.y);
        }),
      "la cámara, quieta",
    )
    .toBeLessThan(0.5);
}

/**
 * Un punto de la escena sin nada encima (ni botón, ni nombre, ni mando): el lienzo, para arrastrar y
 * hacer girar la rueda sin elegir nada.
 */
async function puntoVacio(page: Page): Promise<{ x: number; y: number }> {
  const p = await page.evaluate(() => {
    const escena = document.querySelector("#plantas-3d .mae-floors3d-stage");
    const lienzo = escena?.querySelector("canvas");
    if (!escena || !lienzo) return null;
    const s = escena.getBoundingClientRect();
    const cajas = [
      ...escena.querySelectorAll<HTMLElement>(
        ".mae-floors3d-node, .mae-floors3d-label, .mae-floors3d-region, .mae-floors3d-layer, .mae-floors-here",
      ),
    ]
      .filter((e) => !e.hidden)
      .map((e) => e.getBoundingClientRect());
    for (let y = s.top + 60; y < s.bottom - 60; y += 8)
      for (let x = s.left + 60; x < s.right - 60; x += 8) {
        const cerca = cajas.some(
          (b) => x > b.left - 24 && x < b.right + 24 && y > b.top - 24 && y < b.bottom + 24,
        );
        if (!cerca && document.elementFromPoint(x, y) === lienzo) return { x, y };
      }
    return null;
  });
  if (p === null) throw new Error("la escena no tiene un punto libre");
  return p;
}

/**
 * Los nombres de la vista en 3D (de los elementos, de las regiones y de las plantas): en el DOM (el
 * plano de encima), nunca pintados en el lienzo WebGL; a la vista, sin pisarse entre ellos (el módulo
 * los coloca así: los de las plantas, primero; desde la PR #1161, cada uno medido con su letra, también
 * los de las regiones, en negrita). Los de los elementos, de 12 px. Devuelve sus textos.
 */
async function nombresEnElDom(page: Page): Promise<string[]> {
  await asentar(page);
  const r = await page.locator("#plantas-3d .mae-floors3d").evaluate((vista) => {
    const lienzo = vista.querySelector("canvas");
    const nombres = [
      ...vista.querySelectorAll<HTMLElement>(
        ".mae-floors3d-label, .mae-floors3d-region, .mae-floors3d-layer",
      ),
    ].flatMap((e) => {
      const b = e.getBoundingClientRect();
      const c = getComputedStyle(e);
      if (e.hidden || b.width === 0 || c.display === "none" || c.visibility === "hidden") return [];
      // Sus cuatro esquinas en la ventana, con su giro (los nombres van a lo largo de los bordes desde la
      // PR #1213 de MAE): su caja sin transformar (left, top y su tamaño de borde a borde), por su
      // transform alrededor de su transform-origin.
      const px = (v: string) => Number.parseFloat(v) || 0;
      const ancho =
        px(c.width) +
        (c.boxSizing === "border-box"
          ? 0
          : px(c.paddingLeft) +
            px(c.paddingRight) +
            px(c.borderLeftWidth) +
            px(c.borderRightWidth));
      const alto =
        px(c.height) +
        (c.boxSizing === "border-box"
          ? 0
          : px(c.paddingTop) +
            px(c.paddingBottom) +
            px(c.borderTopWidth) +
            px(c.borderBottomWidth));
      const padre = e.offsetParent ?? document.body;
      const pb = padre.getBoundingClientRect();
      const x0 = pb.left + padre.clientLeft - padre.scrollLeft + px(c.left);
      const y0 = pb.top + padre.clientTop - padre.scrollTop + px(c.top);
      const m = new DOMMatrix(c.transform === "none" ? undefined : c.transform);
      const [ox = 0, oy = 0] = c.transformOrigin.split(" ").map(px);
      const esquinas = [
        [0, 0],
        [ancho, 0],
        [ancho, alto],
        [0, alto],
      ].map(([u = 0, v = 0]) => {
        const q = m.transformPoint({ x: u - ox, y: v - oy });
        return { x: x0 + ox + q.x, y: y0 + oy + q.y };
      });
      return [
        {
          texto: e.textContent,
          deElemento: e.classList.contains("mae-floors3d-label"),
          letra: c.fontSize,
          caja: { x: b.left, y: b.top, d: b.right, b: b.bottom },
          esquinas,
          estilo: {
            clase: e.className,
            font: c.font,
            padding: c.padding,
            border: c.borderWidth,
            boxSizing: c.boxSizing,
            transform: c.transform,
          },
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
  // Las esquinas que se calculan, las de verdad: su caja alineada a los ejes es la que da el navegador.
  const enCaja = (e: Punto[]) => ({
    x: Math.min(...e.map((p) => p.x)),
    y: Math.min(...e.map((p) => p.y)),
    d: Math.max(...e.map((p) => p.x)),
    b: Math.max(...e.map((p) => p.y)),
  });
  for (const n of r.nombres) {
    const k = enCaja(n.esquinas);
    const lejos = Math.max(
      Math.abs(k.x - n.caja.x),
      Math.abs(k.y - n.caja.y),
      Math.abs(k.d - n.caja.d),
      Math.abs(k.b - n.caja.b),
    );
    expect(lejos, `las esquinas de ${n.texto}, las de su caja`).toBeLessThan(1);
  }
  const camara = await camaraGuardada(page);
  const pisan: string[] = [];
  for (const [i, a] of r.nombres.entries())
    for (const b of r.nombres.slice(i + 1)) {
      // Diagnóstico para MAE (su pase separa los nombres por esta caja alineada): no falla, se anota.
      const sx = Math.min(a.caja.d, b.caja.d) - Math.max(a.caja.x, b.caja.x);
      const sy = Math.min(a.caja.b, b.caja.b) - Math.max(a.caja.y, b.caja.y);
      if (sx > 0.05 && sy > 0.05)
        process.stdout.write(
          `cajas alineadas que se pisan: ${JSON.stringify({ a: a.texto, b: b.texto, sx, sy, zoom: camara?.zoom, cajaA: a.caja, cajaB: b.caja, estiloA: a.estilo, estiloB: b.estilo })}\n`,
        );
      if (esquinasSePisan(a.esquinas, b.esquinas)) {
        pisan.push(`${a.texto} / ${b.texto}`);
        // Para quien lo mire: las dos, con lo que las mide, y cuánto se meten.
        process.stdout.write(
          `nombres que se pisan: ${JSON.stringify({ a, b, penetracion: penetracion(a.esquinas, b.esquinas) })}\n`,
        );
      }
    }
  expect(pisan, "nombres que se pisan").toEqual([]);
  for (const n of r.nombres)
    if (n.deElemento) expect(n.letra, `tamaño del nombre de ${n.texto}`).toBe("12px");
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

/**
 * 1920 y 1366 (la vista ancha) y el teléfono; claro y oscuro. Ojo: Firefox sin pantalla no da WebGL2
 * aquí, así que en Firefox el ancho también es la lista (la anotación «vista» lo dice); la vista en 3D
 * solo la recorre Chromium.
 */
const COMBINACIONES: readonly Combinacion[] = ANCHOS.filter(([a]) => a !== 1024).flatMap(
  ([ancho, alto]) => (["claro", "oscuro"] as const).map((modo) => ({ ancho, alto, modo })),
);

probarFlujo<Estado>({
  id: "Flujo 15",
  titulo: "Ver las plantas de la KB",
  combinaciones: COMBINACIONES,
  // Lo que se proyecta a propósito sobre otra cosa no se pisa ni se tapa (medir.ts): en la vista en 3D,
  // cada botón del plano de encima es su capa (el de un elemento, el nombre de una región y el de una
  // planta caen unos sobre otros al girar o al acercarse; los nombres los coloca el módulo sin pisarse,
  // y eso lo mira nombresEnElDom).
  // El lienzo WebGL va debajo de todo lo que el módulo pone en el DOM encima (los elementos, las
  // regiones, las plantas): es otra capa, y lo de encima se proyecta sobre él a propósito.
  capas: [
    "#plantas-3d canvas.mae-floors3d-canvas",
    "#plantas-3d .mae-floors3d-node",
    "#plantas-3d .mae-floors3d-region",
    "#plantas-3d .mae-floors3d-layer",
  ],
  preparar: async ({ page, context }) => {
    await entrarComo(page, context, "usuario1", ORIGEN);
    return {};
  },
  pasos: [
    {
      nombre: "las plantas: se carga el mapa, sin lista de plantas ni cambio de disposición",
      hacer: async ({ page }) => {
        await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/plantas`);
      },
      esperar: async ({ page, combinacion, estado }) => {
        await expect(page.locator("#plantas-estado")).toHaveText(T.counts(PLANTAS.length, 113), {
          timeout: 30_000,
        });
        // La vista, en el idioma de la interfaz (inglés por omisión): su lang, para el lector
        // de pantalla, para los textos propios de Web Awesome y para los del módulo de MAE.
        await expect(page.locator("#plantas")).toHaveAttribute("lang", "en");
        await expect(page.locator("#plantas h1")).toHaveText(T.title);
        // La página del mapa, en el explorador, lleva a las plantas (no a su fuente en JSON).
        await expect(page.locator('#paginas a[href*="/plantas"]')).toHaveCount(1);
        // «Plantas» se enseña: esta KB tiene la página del mapa, aunque MAE no derive uno (#12).
        await expect(page.locator("html")).toHaveAttribute("data-plantas", "si", {
          timeout: 30_000,
        });
        // Ni lista de plantas ni cambio de disposición: ningún grupo de radios, en ningún ancho.
        await expect(
          page.locator("#plantas wa-radio-group, #plantas wa-radio, #plantas [role='radiogroup']"),
        ).toHaveCount(0);
        // Qué vista toca: la de MAE si el navegador da WebGL2 (la misma pregunta que la página).
        estado.webgl = await page.evaluate(() => {
          const gl = document.createElement("canvas").getContext("webgl2");
          gl?.getExtension("WEBGL_lose_context")?.loseContext();
          return gl !== null;
        });
        test.info().annotations.push({
          type: "vista",
          description: !ancha(combinacion)
            ? "teléfono (lista)"
            : estado.webgl
              ? "3D (WebGL2)"
              : "lista (sin WebGL2)",
        });
        if (enLista(combinacion, estado)) {
          await expect(page.locator("#plantas-2d")).toBeVisible({ timeout: 30_000 });
          await expect(page.locator("#plantas-ancho")).toBeHidden();
          // Los grupos de la escena, planta a planta (de la de arriba a la de abajo), anidados.
          await expect(page.locator("#plantas-arbol .plantas-planta > h2")).toHaveText(
            [...PLANTAS].reverse().map(([, l]) => l),
          );
          const fisica = page.locator('#plantas-arbol section[data-floor="layer:physical"]');
          // El servidor, dentro de su armario, dentro del CPD: anidado, cada uno en el suyo.
          const servidor = fisica.locator(
            'li[data-id="room:server"] li[data-id="rack:s1"] li[data-id="dev:s1-1"] > a',
          );
          await expect(servidor).toHaveText("Server S1-1");
          await expect(servidor).toHaveAttribute("href", new RegExp(`${hrefDe("dev:s1-1")}$`));
          // Los cinco armarios del laboratorio, dentro de él.
          await expect(
            fisica.locator('li[data-id="room:lab"] > ul > li[data-id^="rack:"]'),
          ).toHaveCount(5);
          // Arriba, el switch en el grupo de su armario, con dónde está ese armario.
          const grupo = page.locator(
            '#plantas-arbol section[data-floor="layer:network"] li[data-role="group"][data-id="rack:s1"]',
          );
          await expect(grupo.locator("> .plantas-arbol-donde")).toContainText("CPD");
          await expect(grupo.locator('li[data-id="sw:s1"] > a')).toHaveText("Switch S1");
          // Lo de sin sitio, por su tipo, sin enlace.
          await expect(
            fisica.locator('li[data-role="unplaced"] > .plantas-arbol-nombre'),
          ).toHaveText(T.unplaced("device"));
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
        await expect(page.locator("#plantas-3d")).toHaveAttribute("data-vista", "3d", {
          timeout: 30_000,
        });
        await expect(boton(page, "sw:s1")).toHaveAttribute("aria-label", "Switch S1");
        await expect(boton(page, "sw:s1")).toHaveAttribute("data-floor", "layer:network");
        // El nombre de cada planta, en la escena, de abajo arriba.
        await expect(page.locator("#plantas-3d .mae-floors3d-layer")).toHaveText(
          PLANTAS.map(([, l]) => l),
        );
        expect((await nombresEnElDom(page)).length, "nombres a la vista").toBeGreaterThan(6);
        // Nuestros mandos: «Restablecer la vista»; el de «Estás aquí», oculto sin nada elegido.
        await expect(page.locator("#plantas-reiniciar")).toBeVisible();
        await expect(page.locator("#plantas-reiniciar")).toHaveText(T.reset);
        await expect(page.locator("#plantas-aqui")).toBeHidden();
        // Sin los mandos del módulo (con controls: "host", los nuestros), y el lienzo con su nombre.
        await expect(page.locator("#plantas-3d .mae-floors3d-controls")).toHaveCount(0);
        await expect(page.locator("#plantas-3d canvas")).toHaveAttribute("aria-label", T.canvas);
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
        // El inventario tiene some_hidden: el aviso, con sus palabras y nada más (ADR-122).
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
        // Dónde está un elemento con la cámara de partida, para «Restablecer la vista».
        estado.casa = await enLaEscena(page, "sw:s1");
      },
    },
    {
      nombre: "el nombre de cada planta, en la escena; pulsarlo la enfoca, y otra vez la suelta",
      hacer: async ({ page, combinacion, estado }) => {
        if (!en3d(combinacion, estado)) return;
        // En la escena, con lo suyo a la vista. Dónde va en su losa (a lo largo del borde de delante, donde
        // quepa: enmienda 5 de ADR-122) es del módulo, y lo prueba MAE; su orden, el de la pila, el paso 1.
        const sitios = await page.evaluate((plantas) => {
          const escena = document.querySelector("#plantas-3d .mae-floors3d-stage");
          const s = escena?.getBoundingClientRect();
          return plantas.map(([id]) => {
            const n = document.querySelector<HTMLElement>(
              `#plantas-3d .mae-floors3d-layer[data-floor="${id}"]`,
            );
            const b = n?.getBoundingClientRect();
            // Lo que lleva encima, a la vista: sus elementos y sus regiones. Con la escena pequeña, lo de
            // una planta puede estar plegado en recuentos (PR #1172 de MAE): los botones escondidos en uno
            // no ocupan nada (su caja, 0×0 en la esquina de la página) y no cuentan.
            const xs = [
              ...document.querySelectorAll<HTMLElement>(
                `#plantas-3d .mae-floors3d-node[data-floor="${id}"], #plantas-3d .mae-floors3d-region[data-floor="${id}"]`,
              ),
            ].flatMap((e) => {
              const r = e.getBoundingClientRect();
              return e.hidden || r.width === 0 || r.height === 0 ? [] : [r.left + r.width / 2];
            });
            return {
              id,
              oculto: !n || n.hidden || !b || b.width === 0,
              dentro:
                !!b &&
                !!s &&
                b.left >= s.left &&
                b.right <= s.right &&
                b.top >= s.top &&
                b.bottom <= s.bottom,
              cuantos: xs.length,
            };
          });
        }, PLANTAS);
        const vistos = sitios.filter((x) => !x.oculto);
        expect(vistos.length, "nombres de planta a la vista").toBeGreaterThanOrEqual(2);
        for (const v of vistos) {
          expect(v.dentro, `${v.id}: su nombre, dentro de la escena`).toBe(true);
          expect(v.cuantos, `${v.id}: lo que lleva, a la vista`).toBeGreaterThan(0);
        }
        // La primera planta con el nombre a la vista (cuáles se ven depende de la escena: en 1366, el
        // módulo deja fuera los que no caben), uno de sus elementos y uno de otra planta, a la vista.
        const planta = vistos[0]?.id ?? "";
        estado.planta = planta;
        const suyo = page
          .locator(`#plantas-3d .mae-floors3d-node[data-floor="${planta}"]:visible`)
          .first();
        const otro = page
          .locator(`#plantas-3d .mae-floors3d-node:not([data-floor="${planta}"]):visible`)
          .first();
        await expect(suyo, `un elemento de ${planta}, a la vista`).toBeVisible(CLIC);
        await expect(otro, "un elemento de otra planta, a la vista").toBeVisible(CLIC);
        const suyoId = (await suyo.getAttribute("data-id")) ?? "";
        estado.otro = (await otro.getAttribute("data-id")) ?? "";
        await nombrePlanta(page, planta).click(CLIC);
        await expect(nombrePlanta(page, planta)).toHaveAttribute("data-focused", "true");
        // Con una planta enfocada, sus botones a la vista; los de las otras, no.
        await expect(boton(page, suyoId)).toBeVisible();
        await expect(boton(page, estado.otro)).toBeHidden();
        await nombrePlanta(page, planta).click(CLIC);
      },
      esperar: async ({ page, combinacion, estado }) => {
        if (!en3d(combinacion, estado)) return;
        await expect(nombrePlanta(page, estado.planta ?? "")).toHaveAttribute(
          "data-focused",
          "false",
        );
        await expect(boton(page, estado.otro ?? "")).toBeVisible();
        await nombresEnElDom(page);
      },
    },
    {
      nombre: "girar (arrastrar), desplazar (botón derecho) y acercar (rueda), sin elegir nada",
      hacer: async ({ page, combinacion, estado }) => {
        if (!en3d(combinacion, estado)) return;
        const p = await puntoVacio(page);
        // Arrastrar con el botón izquierdo gira: cambia el ángulo, y la vista la guarda (onCamera).
        await page.mouse.move(p.x, p.y);
        await page.mouse.down();
        await page.mouse.move(p.x + 80, p.y + 30, { steps: 8 });
        await page.mouse.up();
        await expect.poll(() => camaraGuardada(page), "girar guarda la cámara").not.toBeNull();
        const girada = await camaraGuardada(page);
        expect(
          girada?.yaw !== CASA.yaw || girada.tilt !== CASA.tilt,
          "arrastrar con el izquierdo gira",
        ).toBe(true);
        // Con el derecho desplaza: el ángulo, igual; el punto al que mira, otro.
        const q = await puntoVacio(page);
        await page.mouse.move(q.x, q.y);
        await page.mouse.down({ button: "right" });
        await page.mouse.move(q.x - 60, q.y + 40, { steps: 6 });
        await page.mouse.up({ button: "right" });
        await expect
          .poll(async () => (await camaraGuardada(page))?.target, "el derecho desplaza")
          .not.toEqual(girada?.target);
        const desplazada = await camaraGuardada(page);
        expect(desplazada?.yaw).toBe(girada?.yaw);
        expect(desplazada?.tilt).toBe(girada?.tilt);
        // La rueda, hacia delante, acerca.
        const r = await puntoVacio(page);
        await page.mouse.move(r.x, r.y);
        await page.mouse.wheel(0, -100);
        await expect
          .poll(async () => (await camaraGuardada(page))?.zoom ?? 0, "la rueda acerca")
          .toBeGreaterThan(desplazada?.zoom ?? 0);
      },
      esperar: async ({ page, combinacion, estado }) => {
        if (!en3d(combinacion, estado)) return;
        // Nada elegido: arrastrar no elige (ni suelta), y el panel sigue igual.
        await expect(page.locator("#plantas-3d [data-selected='true']")).toHaveCount(0);
        await expect(page.locator("#plantas-rail")).toHaveText(T.pickSomething);
        await nombresEnElDom(page);
      },
    },
    {
      nombre:
        "en un armario, «Ver sus equipos» y elegir su switch (sus puertos, al lado); con él elegido, otro elemento con un solo clic; y un equipo, acercándose con la rueda",
      hacer: async ({ page, combinacion, estado }) => {
        if (!en3d(combinacion, estado)) return;
        // El switch está en su armario: de lejos, demasiado fino para pulsarlo.
        await verSusEquipos(page, "rack:s1", "Rack S1", "sw:s1");
        await pulsarDondeSeVe(page, "sw:s1");
        await expect(boton(page, "sw:s1")).toHaveAttribute("data-selected", "true");
        await expect(page.locator("#plantas-rail h2")).toHaveText("Switch S1");
        await expect(page.locator("#plantas-rail .plantas-tipo")).toHaveText(
          `${T.kind.node} · Network`,
        );
        // Sus puertos, en el orden de su tabla: los que llevan algo, a la vista (el primero, con su enlace
        // al servidor); los 17 que nada toca (el inspector de MAE), plegados, y al abrirlos, a la vista.
        const filas = page.locator("#plantas-rail .plantas-puertos > table tbody tr");
        await expect(filas).toHaveCount(8);
        const plegados = page.locator("#plantas-rail .plantas-sin-usar");
        await expect(plegados.locator("summary")).toHaveText(T.portsUnused(17));
        await expect(plegados.locator('tr[data-port="ge-12"]')).toBeHidden();
        await plegados.locator("summary").click(CLIC);
        await expect(plegados.locator("tbody tr")).toHaveCount(17);
        await expect(plegados.locator('tr[data-port="ge-12"]')).toBeVisible();
        const ge1 = page.locator('#plantas-rail .plantas-puertos tr[data-port="ge-1"]');
        await expect(ge1.locator("td").nth(0).locator("a")).toHaveText("Server S1-1");
        await expect(ge1.locator("td").nth(0).locator("a")).toHaveAttribute(
          "href",
          new RegExp(`${hrefDe("dev:s1-1")}$`),
        );
        await expect(ge1.locator("td").nth(1)).toHaveText("eno1");
        await expect(page.locator("#plantas-rail .plantas-puertos tr[data-conflict]")).toHaveCount(
          0,
        );
        // Su panel frontal, en el rail (la vista en modo "host"): sus puertos, cada uno con su estado
        // en su nombre; elegir uno ilumina su ruta en la vista; cerrarlo lo quita y apaga la ruta.
        await page.locator("#plantas-rail .plantas-abrir-panel").click(CLIC);
        const frontal = page.locator("#plantas-rail .plantas-panel-frontal");
        await expect(frontal.locator("#plantas-panel-frontal-titulo")).toHaveText(T.faceplateTitle);
        const casilla = frontal.locator('.mae-faceplate-cell[data-port="ge-1"]');
        await expect(frontal.locator(".mae-faceplate-cell")).toHaveCount(25);
        await expect(casilla).toHaveAttribute("aria-label", new RegExp(`^ge-1, `));
        await casilla.click(CLIC);
        await expect(casilla).toHaveAttribute("aria-pressed", "true");
        await expect(boton(page, "dev:s1-1")).toHaveAttribute("data-highlighted", "true");
        await frontal.locator(".plantas-cerrar-panel").click(CLIC);
        await expect(frontal).toHaveCount(0);
        await expect(page.locator("#plantas-rail .plantas-abrir-panel")).toBeVisible();
        await expect(boton(page, "dev:s1-1")).toHaveAttribute("data-highlighted", "false");
        // En la lista de documentos, lo que lo cubre y lo que enlaza aquí, marcados.
        await expect(entrada(page, "p:replace-switch")).toHaveAttribute("data-tied", "");
        await expect(entrada(page, "d:network-design")).toHaveAttribute("data-tied", "");
        // De vuelta a la vista de partida, con el switch elegido: un clic en otro elemento (no ligado a
        // él, y que se pueda pulsar ahí: cuál depende de la escena, en 1366 lo del laboratorio está
        // plegado) lo elige a él, no solo suelta el primero.
        await restablecer(page);
        await expect(boton(page, "sw:s1")).toHaveAttribute("data-selected", "true");
        const otro = page
          .locator(
            '#plantas-3d .mae-floors3d-node:visible:not([data-tied="true"]):not([data-selected="true"]):not([data-thin="true"]):not([data-conflict="true"])',
          )
          .first();
        await expect(otro, "otro elemento que se puede pulsar").toBeVisible(CLIC);
        const otroId = (await otro.getAttribute("data-id")) ?? "";
        const otroNombre = (await otro.getAttribute("aria-label")) ?? "";
        expect(otroId, "otro elemento que se puede pulsar").not.toBe("");
        await pulsarDondeSeVe(page, otroId);
        await expect(boton(page, otroId)).toHaveAttribute("data-selected", "true");
        await expect(boton(page, "sw:s1")).toHaveAttribute("data-selected", "false");
        await expect(page.locator("#plantas-rail h2")).toHaveText(otroNombre);
        // Y, con él elegido, un equipo del laboratorio, acercándose con la rueda hasta poder pulsarlo.
        await expect(boton(page, "dev:l2-1")).toHaveAttribute("data-tied", "false");
        await acercarHasta(page, "dev:l2-1", [
          "rack:l2",
          "room:lab",
          "area:ground",
          "building:one",
        ]);
        await pulsarDondeSeVe(page, "dev:l2-1");
      },
      esperar: async ({ page, combinacion, estado }) => {
        if (!en3d(combinacion, estado)) return;
        await expect(boton(page, "dev:l2-1")).toHaveAttribute("data-selected", "true");
        await expect(boton(page, "sw:s1")).toHaveAttribute("data-selected", "false");
        await expect(page.locator("#plantas-rail h2")).toHaveText("Build machine L2-1");
        await expect(page.locator("#plantas-rail h2 a")).toHaveAttribute(
          "href",
          new RegExp(`${hrefDe("dev:l2-1")}$`),
        );
        // Su puerto en conflicto (las tablas de los dos lados no coinciden), marcado y dicho.
        const eno1 = page.locator('#plantas-rail .plantas-puertos tr[data-port="eno1"]');
        await expect(eno1).toHaveAttribute("data-conflict", "");
        await expect(eno1.locator(".plantas-puerto-conflicto")).toHaveText(T.portConflict);
        await expect(page.locator("#plantas-grupos [data-tied]")).toHaveCount(0);
        // Su nombre, a la vista (entero, o cortado con «…» donde no cabe: así lo deja el módulo).
        const nombre = "Build machine L2-1";
        expect(
          (await nombresEnElDom(page)).some(
            (n) => n === nombre || (n.endsWith("…") && nombre.startsWith(n.slice(0, -1))),
          ),
          `«${nombre}», a la vista`,
        ).toBe(true);
        // «Estás aquí», en lo elegido, y su botón, a la vista.
        await expect(page.locator("#plantas-3d .mae-floors-here")).toBeVisible();
        await expect(page.locator("#plantas-3d .mae-floors-here-label")).toContainText(
          "Build machine L2-1",
        );
        await expect(page.locator("#plantas-aqui")).toBeVisible();
        await expect(page.locator("#plantas-aqui")).toHaveText(T.hereHide);
      },
    },
    {
      nombre: "«Estás aquí»: el botón lo quita y lo vuelve a poner",
      hacer: async ({ page, combinacion, estado }) => {
        if (!en3d(combinacion, estado)) return;
        await page.locator("#plantas-aqui").click(CLIC);
        await expect(page.locator("#plantas-aqui")).toHaveText(T.hereShow);
        await expect(page.locator("#plantas-3d .mae-floors-here")).toBeHidden();
        await page.locator("#plantas-aqui").click(CLIC);
      },
      esperar: async ({ page, combinacion, estado }) => {
        if (!en3d(combinacion, estado)) return;
        await expect(page.locator("#plantas-aqui")).toHaveText(T.hereHide);
        await expect(page.locator("#plantas-3d .mae-floors-here")).toBeVisible();
      },
    },
    {
      nombre: "«Restablecer la vista»: la cámara de partida, y cada cosa donde estaba",
      hacer: async ({ page, combinacion, estado }) => {
        if (!en3d(combinacion, estado)) return;
        // La cámara, cambiada: el switch ya no está donde estaba al llegar.
        const antes = estado.casa ?? { x: Number.NaN, y: Number.NaN };
        const ahora = await enLaEscena(page, "sw:s1");
        expect(Math.hypot(ahora.x - antes.x, ahora.y - antes.y), "sw:s1, movido").toBeGreaterThan(
          2,
        );
        await page.locator("#plantas-reiniciar").click(CLIC);
      },
      esperar: async ({ page, combinacion, estado }) => {
        if (!en3d(combinacion, estado)) return;
        await expect
          .poll(async () => {
            const c = await camaraGuardada(page);
            return c && { yaw: c.yaw, tilt: c.tilt };
          }, "el ángulo de partida")
          .toEqual(CASA);
        // Y cada cosa donde estaba: el ángulo llega antes que el resto del viaje de la cámara, así que se
        // espera a que el switch vuelva (como mucho, lo que dura una espera de la prueba).
        const antes = estado.casa ?? { x: Number.NaN, y: Number.NaN };
        await expect
          .poll(async () => {
            const ahora = await enLaEscena(page, "sw:s1");
            return Math.hypot(ahora.x - antes.x, ahora.y - antes.y);
          }, "sw:s1, donde estaba")
          .toBeLessThan(2);
        // Lo elegido sigue elegido: restablecer la vista no toca la elección.
        await expect(boton(page, "dev:l2-1")).toHaveAttribute("data-selected", "true");
      },
    },
    {
      nombre: "elegir un documento de la lista con el teclado: lo que cubre, ligado",
      hacer: async ({ page, combinacion, estado }) => {
        if (!en3d(combinacion, estado)) return;
        await entrada(page, "p:restore-db").focus();
        // Con el foco en la entrada (como al pasar por ella), lo que cubre, marcado sin elegirlo.
        await expect(boton(page, "app:db")).toHaveAttribute("data-highlighted", "true");
        await page.keyboard.press("Enter");
      },
      esperar: async ({ page, combinacion, estado }) => {
        if (enLista(combinacion, estado)) {
          // En la lista, bajo la base de datos, el documento que la cubre; y lo que no tiene sitio.
          await expect(page.locator('#plantas-arbol li[data-id="app:db"]')).toContainText(
            "Restore the database",
          );
          await expect(page.locator("#plantas-2d #plantas-sin-sitio")).toContainText(T.unanchored);
          return;
        }
        await expect(entrada(page, "p:restore-db")).toHaveAttribute("aria-pressed", "true");
        await expect(page.locator("#plantas-rail .plantas-tipo")).toHaveText(T.kind.document);
        await expect(page.locator("#plantas-rail h2")).toHaveText("Restore the database");
        await expect(
          page.locator('#plantas-rail .plantas-ligados[data-rel="covers"] li'),
        ).toHaveText(["Database", "VM db-1"]);
        // Al lado, lo que no tiene sitio.
        await expect(page.locator(".plantas-lado #plantas-sin-sitio")).toContainText(T.unanchored);
        // En la vista, lo que cubre: ligado, y una línea desde nuestra entrada (anchorFor) a cada uno. Lo
        // que está escondido en un recuento (en 1366, la máquina virtual) lo dice su recuento, iluminado
        // como ligado (data-lit, PR #1172 de MAE); la línea va igual a donde está.
        for (const id of ["app:db", "vm:db-1"]) {
          await expect(boton(page, id)).toHaveAttribute("data-tied", "true");
          // (El recuento puede no pintarse si su nombre pisa otro: ADR-122 de MAE lo anota; está igual.)
          if (await boton(page, id).isHidden())
            await expect(
              page.locator('#plantas-3d .mae-floors3d-region[data-lit="tied"]'),
              `${id}, escondido: su recuento, ligado`,
            ).not.toHaveCount(0);
        }
        await expect
          .poll(
            () =>
              page
                .locator("#plantas-3d [data-selected='true']")
                .evaluateAll((es) =>
                  es.map(
                    (e) => `${e.getAttribute("class") ?? ""} ${e.getAttribute("data-id") ?? ""}`,
                  ),
                ),
            "nada del mapa, elegido",
          )
          .toEqual([]);
        await expect(page.locator("#plantas-3d .mae-floors3d-tie")).toHaveCount(2);
        // Elegido, ya no se marca por haber pasado por la entrada.
        await expect(page.locator("#plantas-3d [data-highlighted='true']")).toHaveCount(0);
        // Un documento no es un elemento del mapa: sin «Estás aquí», ni su botón.
        await expect(page.locator("#plantas-3d .mae-floors-here")).toBeHidden();
        await expect(page.locator("#plantas-aqui")).toBeHidden();
      },
    },
    {
      nombre: "Esc suelta lo elegido",
      hacer: async ({ page, combinacion, estado }) => {
        if (!en3d(combinacion, estado)) return;
        // El foco sigue en la entrada del documento (fuera de la vista): Esc lo oye la nuestra.
        await expect(entrada(page, "p:restore-db")).toBeFocused();
        await page.keyboard.press("Escape");
      },
      esperar: async ({ page, combinacion, estado }) => {
        if (!en3d(combinacion, estado)) return;
        await expect(entrada(page, "p:restore-db")).toHaveAttribute("aria-pressed", "false");
        await expect(page.locator("#plantas-rail")).toHaveText(T.pickSomething);
        await expect(page.locator("#plantas-grupos [data-tied]")).toHaveCount(0);
        await expect(page.locator("#plantas-3d [data-selected='true']")).toHaveCount(0);
        await expect(page.locator("#plantas-3d [data-tied='true']")).toHaveCount(0);
        await expect(page.locator("#plantas-3d .mae-floors3d-tie")).toHaveCount(0);
      },
    },
    {
      nombre: "de lejos, nada se pliega en un recuento: lo que se veía sigue dibujado",
      hacer: async ({ page, combinacion, estado }) => {
        if (!en3d(combinacion, estado)) return;
        // Desde la vista de partida, lo que se ve; después, quince pasos de rueda hacia fuera. Nada se pliega
        // por omisión (collapseSmall falso, enmienda 5 de ADR-122: los
        // elementos que desaparecían al alejarse distraían); solo los nombres dejan sitio.
        await restablecer(page);
        estado.vistos = await page.locator("#plantas-3d .mae-floors3d-node:not([hidden])").count();
        expect(estado.vistos, "elementos dibujados en la vista de partida").toBeGreaterThan(0);
        const vacio = await puntoVacio(page);
        await page.mouse.move(vacio.x, vacio.y);
        for (let i = 0; i < 15; i++) {
          await page.mouse.wheel(0, 100);
          await asentar(page);
        }
      },
      esperar: async ({ page, combinacion, estado }) => {
        if (!en3d(combinacion, estado)) return;
        await expect(
          page.locator(
            '#plantas-3d .mae-floors3d-region[data-collapsed="true"]:not([data-role="unplaced"])',
          ),
          "ninguna región plegada en un recuento",
        ).toHaveCount(0);
        expect(
          await page.locator("#plantas-3d .mae-floors3d-node:not([hidden])").count(),
          "de lejos, los mismos elementos dibujados (o más)",
        ).toBeGreaterThanOrEqual(estado.vistos ?? Number.POSITIVE_INFINITY);
        await nombresEnElDom(page);
      },
    },
    {
      nombre:
        "un panel de parcheo: su panel frontal son sus posiciones; la compartida, en conflicto; elegir una ilumina los dos extremos",
      hacer: async ({ page, combinacion, estado }) => {
        if (!en3d(combinacion, estado)) return;
        // Desde la vista de partida, acercándose con la rueda hasta poder pulsar el panel del CPD.
        await restablecer(page);
        await acercarHasta(page, "pp:a", ["room:server", "area:ground", "building:one"]);
        await pulsarDondeSeVe(page, "pp:a");
        await expect(page.locator("#plantas-rail h2")).toHaveText("Panel A");
        // Un panel no tiene tabla de puertos, pero sí panel frontal (sus posiciones de parcheo).
        await expect(page.locator("#plantas-rail .plantas-puertos")).toHaveCount(0);
        await page.locator("#plantas-rail .plantas-abrir-panel").click(CLIC);
      },
      esperar: async ({ page, combinacion, estado }) => {
        if (!en3d(combinacion, estado)) return;
        const frontal = page.locator("#plantas-rail .plantas-panel-frontal");
        await expect(frontal.locator("#plantas-panel-frontal-titulo")).toHaveText(T.faceplateTitle);
        await expect(frontal.locator("h4")).toHaveText([T.faceplate.positions]);
        // Dos posiciones: la 1, con un solo cable; la 2, con dos (patch-port-shared), en conflicto.
        const casillas = frontal.locator(".mae-faceplate-cell");
        await expect(casillas).toHaveCount(2);
        const una = frontal.locator('.mae-faceplate-cell[data-port="1"]');
        const dos = frontal.locator('.mae-faceplate-cell[data-port="2"]');
        await expect(una).toHaveAttribute(
          "aria-label",
          `${T.faceplate.position} 1, ${T.faceplate.stated}`,
        );
        await expect(dos).toHaveAttribute(
          "aria-label",
          `${T.faceplate.position} 2, ${T.faceplate.conflict}`,
        );
        // Elegir la 1 ilumina su ruta: el equipo de un lado y el switch del otro; y nada más del mapa.
        await una.click(CLIC);
        await expect(una).toHaveAttribute("aria-pressed", "true");
        await expect(boton(page, "dev:cab-1")).toHaveAttribute("data-highlighted", "true");
        await expect(boton(page, "sw:cab")).toHaveAttribute("data-highlighted", "true");
        await expect(boton(page, "dev:cab-2")).toHaveAttribute("data-highlighted", "false");
        // Otra vez, la suelta: la ruta se apaga.
        await una.click(CLIC);
        await expect(una).toHaveAttribute("aria-pressed", "false");
        await expect(boton(page, "dev:cab-1")).toHaveAttribute("data-highlighted", "false");
      },
    },
    {
      // El enlace «Plantas» (#12): en una KB sin mapa se enseña porque otra de quien lee lo tiene. Lo dice
      // floor_map de kb/query.capabilities, KB a KB; la que lo tiene (KB_MAPA) queda recordada.
      nombre:
        "«Plantas» en el índice de una KB sin mapa: está, porque otra KB de quien lee lo tiene",
      hacer: async ({ page }) => {
        await page.evaluate(
          ([k, n]) => {
            localStorage.removeItem(k);
            sessionStorage.removeItem(n);
          },
          [FLOORS_KB_KEY, NO_FLOORS_KEY] as const,
        );
        await page.goto(`${ORIGEN}/_/editor/${KB_SIN_MAPA}/`);
      },
      esperar: async ({ page }) => {
        await expect(page.locator("html")).toHaveAttribute("data-plantas", "si", {
          timeout: 30_000,
        });
        expect(await page.evaluate((k) => localStorage.getItem(k), FLOORS_KB_KEY)).toBe(KB_MAPA);
      },
    },
    {
      // Sin nada recordado, se pregunta a las demás KB por su mapa derivado: la del entorno tiene el suyo en
      // la página «floor-model», que MAE no deriva, así que la que se encuentra es KB_MAPA.
      nombre:
        "«Plantas» en una KB sin mapa: la vista busca la que lo tiene, va a ella y dice de dónde se venía",
      hacer: async ({ page }) => {
        await page.evaluate((k) => {
          localStorage.removeItem(k);
        }, FLOORS_KB_KEY);
        await page.goto(`${ORIGEN}/_/editor/${KB_SIN_MAPA}/plantas`);
      },
      esperar: async ({ page }) => {
        await expect(page).toHaveURL(new RegExp(`/_/editor/${KB_MAPA}/plantas(\\?|$)`), {
          timeout: 30_000,
        });
        await expect(page.locator("#plantas-estado")).toHaveText(
          T.counts(PLANTAS_ESPERADO.length, ESPERADO.nodes.length),
          { timeout: 30_000 },
        );
        // Una KB sin título se nombra por su id, como en el menú de las KB.
        await expect(page.locator("#plantas-otras")).toHaveText(T.cameFrom(KB_SIN_MAPA));
        expect(await page.evaluate((k) => localStorage.getItem(k), FLOORS_KB_KEY)).toBe(KB_MAPA);
      },
    },
    {
      // Con una recordada que sigue entre las de quien lee, se va a ella sin buscar: a la del entorno, que
      // buscando no se encontraría (su mapa es una página).
      nombre: "«Plantas» en una KB sin mapa, con la KB del mapa recordada: va a ella sin buscar",
      hacer: async ({ page }) => {
        await page.evaluate(
          ([k, kb]) => {
            localStorage.setItem(k, kb);
          },
          [FLOORS_KB_KEY, KB_LECTOR] as const,
        );
        await page.goto(`${ORIGEN}/_/editor/${KB_SIN_MAPA}/plantas`);
      },
      esperar: async ({ page }) => {
        await expect(page).toHaveURL(new RegExp(`/_/editor/${KB_LECTOR}/plantas(\\?|$)`), {
          timeout: 30_000,
        });
        await expect(page.locator("#plantas-estado")).toHaveText(T.counts(PLANTAS.length, 113), {
          timeout: 30_000,
        });
        await expect(page.locator("#plantas-otras")).toHaveText(T.cameFrom(KB_SIN_MAPA));
      },
    },
    {
      nombre: "una KB sin la página del mapa: el que MAE deriva de su tipo y sus páginas",
      hacer: async ({ page }) => {
        await page.goto(`${ORIGEN}/_/editor/${KB_MAPA}/plantas`);
      },
      esperar: async ({ page, combinacion, estado }) => {
        await expect(page.locator("#plantas-estado")).toHaveText(
          T.counts(PLANTAS_ESPERADO.length, ESPERADO.nodes.length),
          { timeout: 30_000 },
        );
        if (en3d(combinacion, estado))
          await expect(page.locator("#plantas-3d .mae-floors3d-layer")).toHaveCount(
            PLANTAS_ESPERADO.length,
          );
      },
    },
  ],
});
