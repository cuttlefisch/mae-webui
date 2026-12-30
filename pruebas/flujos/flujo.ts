// SPDX-License-Identifier: GPL-3.0-or-later
// Los flujos de uso como pruebas (ADR-0021; el catálogo, docs/flujos.org). Un flujo es un id (el del
// catálogo), un título, una preparación y sus pasos; cada paso hace algo y espera algo. probarFlujo
// lo recorre en cada combinación de la matriz (ancho y modo; el navegador lo pone el proyecto de
// Playwright) y, tras cada paso:
// 1. lo que el paso espera;
// 2. las invariantes (geometria.ts, con lo que mide medir.ts): nada se pisa, nada se sale de lado,
//    todo control a la vista se puede pulsar y tiene nombre, un solo h1, el foco a la vista; y ningún error en la consola
//    ni aviso de la CSP o de Trusted Types desde el paso anterior;
// 3. su captura, y su línea en el manifiesto de la galería (galeria.ts).
// La captura se hace antes de comprobar las invariantes: si fallan, la galería enseña cómo estaba.
import { mkdirSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { problemasDe, type Problemas } from "./geometria.ts";
import { medir } from "./medir.ts";
import { auditar } from "../paridad/contraste.ts";
import { emisor } from "../../desarrollo/authentik.ts";
import { pilaDeLaPagina, prepararPila } from "./parada.ts";

/**
 * La pasada de contraste (npm run test:flujos:contraste; MAE_WEB_FLUJOS_CONTRASTE=1, con PARIDAD_AXE):
 * los mismos flujos, en Chromium a 390 y 1366 px, claro y oscuro, y en cada paso, además de lo demás,
 * la auditoría de contraste de la lista de paridad (pruebas/paridad/contraste.ts: el texto a 4,5:1 o
 * 3:1 si es grande, los bordes de los controles y el foco a 3:1). Para meter axe en la página se
 * salta la CSP en esta pasada (el contraste no depende de ella), y por eso no se mira la consola: la
 * pasada normal lo hace.
 */
const contrastPass = process.env["MAE_WEB_FLUJOS_CONTRASTE"] === "1";
const CONTRAST_WIDTHS = new Set([390, 1366]);

export interface Combinacion {
  ancho: number;
  alto: number;
  modo: "claro" | "oscuro";
}

/** Los anchos de la matriz (ADR-0021): pantalla ancha, portátil, tableta y teléfono. */
export const ANCHOS = [
  [1920, 1080],
  [1366, 768],
  [1024, 768],
  [390, 844],
] as const;

export const MATRIZ: readonly Combinacion[] = ANCHOS.flatMap(([ancho, alto]) =>
  (["claro", "oscuro"] as const).map((modo) => ({ ancho, alto, modo })),
);

/** Lo que tiene cada paso: la página, su contexto, la combinación y lo que guardó la preparación. */
export interface Contexto<E> {
  page: Page;
  context: BrowserContext;
  combinacion: Combinacion;
  estado: E;
}

export interface Paso<E> {
  nombre: string;
  hacer: (c: Contexto<E>) => Promise<void>;
  esperar?: (c: Contexto<E>) => Promise<void>;
  /** Las invariantes que este paso no puede cumplir aún, con su porqué (se dice en la galería). */
  sinInvariantes?: string;
}

export interface Flujo<E> {
  /** El del catálogo: «Flujo 2». */
  id: string;
  titulo: string;
  /** Antes de los pasos (entrar, vincular…), una vez por combinación; da el estado. */
  preparar: (c: Omit<Contexto<E>, "estado">) => Promise<E>;
  /** Después, pase lo que pase (desvincular…). */
  recoger?: (c: Contexto<E>) => Promise<void>;
  pasos: readonly Paso<E>[];
  /** Por omisión, toda la matriz. */
  combinaciones?: readonly Combinacion[];
  /** El tiempo de cada combinación (ms). */
  plazo?: number;
  /**
   * Las capas (selectores; una planta de la vista en 3D): lo de capas distintas se proyecta a
   * propósito una sobre otra y entre sí no cuenta como pisarse ni taparse; dentro de una capa, y con
   * lo de fuera, sí (medir.ts).
   */
  capas?: readonly string[];
  /**
   * La pasada de contraste: el texto que no se puede medir y se admite, selector → porqué (estrecho:
   * contraste.ts, sinResolver). Cualquier otro texto sin decidir sigue fallando.
   */
  contrasteSinResolver?: Readonly<Record<string, string>>;
  /**
   * En cuarentena, con su incidencia («#10»): cada combinación lleva la etiqueta «@cuarentena», que
   * test:flujos deja fuera y test:flujos:cuarentena corre aparte (docs/contribuir.org). Solo con su
   * entrada en pruebas/unidad/cuarentena-lista.test.ts.
   */
  cuarentena?: `#${number}`;
}

/** Dónde quedan las capturas y el manifiesto de la galería. */
export const DIR_FLUJOS = join("test-results", "flujos");

/**
 * Lo que se espera a dos fotogramas antes de dar la página por parada. Muy por encima de lo normal
 * (milisegundos; con la máquina cargada, segundos), y muy por debajo de los 3 minutos de la prueba, que
 * es donde se cortaba antes, sin decir nada.
 */
export const PLAZO_PINTAR = 60_000;

/**
 * Tras un paso que ya falló, lo mismo con menos plazo: lo que el paso esperó (hasta 30 s por espera)
 * ya gastó la prueba, y con 60 s más la prueba moría antes de anotar nada (el flujo 14, 7/12: 3 min,
 * sin pila, sin captura).
 */
export const PLAZO_PINTAR_TRAS_FALLO = 10_000;

/** Sin medida (la página no contestó): ningún problema de geometría, lo dice la consola. */
const SIN_MEDIR: Problemas = {
  pisan: [],
  desborde: 0,
  desbordan: [],
  noPulsables: [],
  sinNombre: [],
  h1: 1,
  focoOculto: null,
  cortados: [],
};

/** Lo que tarde más que `ms`, undefined (la página parada no contesta ni a un evaluate). */
const enPlazo = <T>(p: Promise<T>, ms: number): Promise<T | undefined> =>
  Promise.race([
    p.catch(() => undefined),
    new Promise<undefined>((ok) =>
      setTimeout(() => {
        ok(undefined);
      }, ms),
    ),
  ]);

/** Cómo quedó la página tras un paso que falló (trasFallo). */
export interface TrasFallo {
  /** #estado (data-estado: título), o que la página no contestó. */
  conexion: string;
  /** Si no pinta: el error de asentar, con lo que corría (parada.ts). */
  parada?: string;
  /** Las invariantes, si la captura y la medida llegaron. */
  problemas?: Problemas;
}

/**
 * Lo que se pueda saber de cómo quedó la página tras un paso que falló, sin que una página parada se
 * coma la prueba: la conexión, si pinta (y si no, qué corría) y la captura con la medida, todo con
 * plazo (unos 30 s como mucho).
 */
export async function trasFallo(
  page: Page,
  captura: string,
  capas: readonly string[],
): Promise<TrasFallo> {
  const conexion = await estadoConexion(page);
  let parada: string | undefined;
  try {
    await asentar(page, PLAZO_PINTAR_TRAS_FALLO);
  } catch (e) {
    parada = e instanceof Error ? e.message : String(e);
  }
  const problemas = await enPlazo(
    page
      .screenshot({ path: captura, timeout: 10_000 })
      .then(() => page.evaluate(medir, [...capas]))
      .then(problemasDe),
    15_000,
  );
  return {
    conexion,
    ...(parada === undefined ? {} : { parada }),
    ...(problemas === undefined ? {} : { problemas }),
  };
}

/** El estado de la conexión del editor (#estado: data-estado y su título), si la página contesta. */
async function estadoConexion(page: Page): Promise<string> {
  const v = await enPlazo(
    page
      .locator("#estado")
      .first()
      .evaluate(
        (e) => `${e.getAttribute("data-estado") ?? "-"}: ${e.getAttribute("title") ?? "-"}`,
        undefined,
        { timeout: 3_000 },
      ),
    5_000,
  );
  return v ?? "sin respuesta de la página";
}

/**
 * Espera a que la página se asiente: ninguna animación ni transición finita en marcha (hasta 3 s:
 * una que no acaba no bloquea el paso), y dos fotogramas. Una espera fija fallaba según la carga
 * (cada vuelta, otra comprobación). Si los fotogramas no llegan en `plazoPintar`, la página está
 * parada: se anota lo que corría (parada.ts) en parada.txt, junto al manifiesto, y falla con ello.
 */
export async function asentar(page: Page, plazoPintar = PLAZO_PINTAR): Promise<void> {
  // Antes de que pueda pararse: si se para, el depurador ya está encendido para dar la pila.
  await prepararPila(page);
  await page
    .waitForFunction(
      () =>
        document
          .getAnimations()
          .every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity),
      undefined,
      { timeout: 3_000, polling: "raf" },
    )
    .catch(() => undefined);
  const dosFotogramas = page.evaluate(
    () =>
      new Promise<void>((ok) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            ok();
          }),
        ),
      ),
  );
  let plazo: ReturnType<typeof setTimeout> | undefined;
  const parada = await Promise.race([
    dosFotogramas.then(() => false),
    new Promise<boolean>((ok) => {
      plazo = setTimeout(() => {
        ok(true);
      }, plazoPintar);
    }),
  ]).finally(() => {
    clearTimeout(plazo);
  });
  if (!parada) return;
  // Lo que se esperaba ya no importa (la página se cierra con la prueba): que no quede sin atender.
  dosFotogramas.catch(() => undefined);
  const lineas = await pilaDeLaPagina(page);
  mkdirSync(DIR_FLUJOS, { recursive: true });
  appendFileSync(join(DIR_FLUJOS, "parada.txt"), `${lineas.join("\n")}\n----\n`);
  throw new Error(
    `la página no pinta en ${String(plazoPintar / 1000)} s (dos fotogramas):\n${lineas.join("\n")}`,
  );
}

/** Una línea del manifiesto: un paso en una combinación. */
export interface Entrada {
  flujo: string;
  titulo: string;
  paso: number;
  nombrePaso: string;
  navegador: string;
  combinacion: Combinacion;
  captura: string;
  problemas: Problemas;
  consola: string[];
  sinInvariantes?: string;
}

/**
 * Si lo que dijo la consola es de la app y no del proveedor de identidad: lo dicho mientras la página
 * está en el proveedor (authentik, al entrar) no es de la app. authentik tiene sus propios errores de
 * consola (su cliente de la API lanza «Response returned an error code» con un 400 suyo al entrar:
 * visto el 8/12, una vez en 64). Lo que pide al proveedor una página de la app sí cuenta: la app no le
 * habla desde el navegador.
 */
export function deLaApp(urlPagina: string, origenProveedor: string): boolean {
  try {
    return new URL(urlPagina).origin !== origenProveedor;
  } catch {
    return true;
  }
}

/** Lo que de la consola cuenta como fallo: errores, y los avisos de la CSP o de Trusted Types. */
function vigilarConsola(page: Page): () => string[] {
  const vistos: string[] = [];
  const proveedor = new URL(emisor()).origin;
  page.on("console", (m) => {
    const t = m.text();
    if (/favicon\.ico/.test(t)) return;
    if (!deLaApp(page.url(), proveedor)) return;
    if (
      m.type() === "error" ||
      /Content Security Policy|Content-Security-Policy|Trusted ?Type/i.test(t)
    )
      vistos.push(`${m.type()}: ${t}`);
  });
  page.on("pageerror", (e) => {
    if (!deLaApp(page.url(), proveedor)) return;
    vistos.push(`pageerror: ${e.message}`);
  });
  return () => vistos.splice(0);
}

const nombreCombinacion = (c: Combinacion) => `${String(c.ancho)}-${c.modo}`;

/** Las pruebas de un flujo: una por combinación (el navegador, el del proyecto). */
/**
 * Capas en todos los flujos: cada cuña del grafo de las notas (vendor/quartz-chord-graph, en la
 * columna derecha de cada página) es la suya. Son formas que se tocan sin pisarse: sus cajas sí se
 * pisan. Así no se comparan entre ellas, y cada una, con todo lo demás, sí.
 */
const CAPAS_SIEMPRE = [".chord-graph-wedge"] as const;

export function probarFlujo<E>(f: Flujo<E>): void {
  test.describe(`${f.id} — ${f.titulo}`, () => {
    if (contrastPass) test.use({ bypassCSP: true });
    const combinaciones = (f.combinaciones ?? MATRIZ).filter(
      (c) => !contrastPass || CONTRAST_WIDTHS.has(c.ancho),
    );
    for (const combinacion of combinaciones) {
      const etiqueta = f.cuarentena === undefined ? {} : { tag: "@cuarentena" };
      test(nombreCombinacion(combinacion), etiqueta, async ({ page, context }, info) => {
        test.skip(contrastPass && info.project.name !== "chromium", "el contraste, en Chromium");
        test.setTimeout(f.plazo ?? 180_000);
        await page.emulateMedia({ colorScheme: combinacion.modo === "oscuro" ? "dark" : "light" });
        await page.setViewportSize({ width: combinacion.ancho, height: combinacion.alto });
        const consola = vigilarConsola(page);
        const estado = await f.preparar({ page, context, combinacion });
        const c: Contexto<E> = { page, context, combinacion, estado };
        const dir = join(
          DIR_FLUJOS,
          f.id.replace(/\s+/g, "-"),
          info.project.name,
          nombreCombinacion(combinacion),
        );
        mkdirSync(dir, { recursive: true });
        try {
          for (const [i, p] of f.pasos.entries()) {
            await test.step(`${String(i + 1)}. ${p.nombre}`, async () => {
              // Si lo que hace o espera el paso falla, su captura y su línea quedan igual (la galería
              // enseña cómo estaba), y después falla.
              let fallo: Error | undefined;
              try {
                await p.hacer(c);
                await p.esperar?.(c);
              } catch (e) {
                fallo = e instanceof Error ? e : new Error(JSON.stringify(e));
              }
              if (fallo !== undefined) {
                const captura = join(dir, `${String(i + 1).padStart(2, "0")}.png`);
                const { conexion, parada, problemas } = await trasFallo(page, captura, [
                  ...CAPAS_SIEMPRE,
                  ...(f.capas ?? []),
                ]);
                const linea: Entrada = {
                  flujo: f.id,
                  titulo: f.titulo,
                  paso: i + 1,
                  nombrePaso: p.nombre,
                  navegador: info.project.name,
                  combinacion,
                  captura,
                  problemas: problemas ?? SIN_MEDIR,
                  consola: [
                    ...(problemas === undefined
                      ? ["sin captura ni medida: la página no contestó"]
                      : []),
                    ...consola(),
                    `el paso falló: ${fallo.message.split("\n")[0] ?? ""}`,
                    `conexión: ${conexion}`,
                    ...(parada === undefined ? [] : [`parada: ${parada}`]),
                  ],
                };
                appendFileSync(join(DIR_FLUJOS, "manifiesto.jsonl"), `${JSON.stringify(linea)}\n`);
                fallo.message += `\nconexión: ${conexion}${parada === undefined ? "" : `\n${parada}`}`;
                throw fallo;
              }
              // Que se asiente lo que el paso movió (una transición, un repintado).
              await asentar(page);
              const captura = join(dir, `${String(i + 1).padStart(2, "0")}.png`);
              await page.screenshot({ path: captura });
              const problemas = problemasDe(
                await page.evaluate(medir, [...CAPAS_SIEMPRE, ...(f.capas ?? [])]),
              );
              const errores = consola();
              const entrada: Entrada = {
                flujo: f.id,
                titulo: f.titulo,
                paso: i + 1,
                nombrePaso: p.nombre,
                navegador: info.project.name,
                combinacion,
                captura,
                problemas,
                consola: errores,
                ...(p.sinInvariantes === undefined ? {} : { sinInvariantes: p.sinInvariantes }),
              };
              appendFileSync(join(DIR_FLUJOS, "manifiesto.jsonl"), `${JSON.stringify(entrada)}\n`);
              if (!contrastPass)
                expect(errores, "errores en la consola o avisos de la CSP / Trusted Types").toEqual(
                  [],
                );
              if (p.sinInvariantes === undefined) {
                expect(problemas.pisan, "se pisan").toEqual([]);
                expect(
                  problemas.desborde,
                  `desborde de lado (px): ${problemas.desbordan.join(", ")}`,
                ).toBe(0);
                expect(problemas.noPulsables, "a la vista pero tapados").toEqual([]);
                expect(problemas.sinNombre, "controles sin nombre accesible").toEqual([]);
                expect(problemas.h1, "h1 en la página").toBe(1);
                expect(problemas.focoOculto, "el foco, fuera de la vista o tapado").toBeNull();
                expect(problemas.cortados, "fuera de la ventana por un lado").toEqual([]);
              }
              if (contrastPass) {
                // Un desplegable o un diálogo abierto tapa a propósito lo de debajo: no se mide.
                const overlay = await page.evaluate(
                  () =>
                    document.querySelector(
                      "details[open] > :not(summary), dialog[open], :popover-open",
                    ) !== null,
                );
                const audit = await auditar(page, {
                  ...(overlay ? { superposicion: "un desplegable o un diálogo abierto" } : {}),
                  ...(f.contrasteSinResolver ? { sinResolver: f.contrasteSinResolver } : {}),
                });
                appendFileSync(
                  join(DIR_FLUJOS, "contraste.jsonl"),
                  `${JSON.stringify({ flujo: f.id, paso: i + 1, combinacion, ...audit })}\n`,
                );
                // Blando: cada fallo queda apuntado y el flujo sigue, para medir todos sus pasos en
                // una pasada (la prueba falla al final con todos).
                expect
                  .soft(audit.fallos, `contraste en el paso ${String(i + 1)} (WCAG 1.4.3 / 1.4.11)`)
                  .toEqual([]);
              }
            });
          }
        } finally {
          await f.recoger?.(c);
        }
      });
    }
  });
}
