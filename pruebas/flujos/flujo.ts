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
}

/** Dónde quedan las capturas y el manifiesto de la galería. */
export const DIR_FLUJOS = join("test-results", "flujos");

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

/** Lo que de la consola cuenta como fallo: errores, y los avisos de la CSP o de Trusted Types. */
function vigilarConsola(page: Page): () => string[] {
  const vistos: string[] = [];
  page.on("console", (m) => {
    const t = m.text();
    if (/favicon\.ico/.test(t)) return;
    if (
      m.type() === "error" ||
      /Content Security Policy|Content-Security-Policy|Trusted ?Type/i.test(t)
    )
      vistos.push(`${m.type()}: ${t}`);
  });
  page.on("pageerror", (e) => vistos.push(`pageerror: ${e.message}`));
  return () => vistos.splice(0);
}

const nombreCombinacion = (c: Combinacion) => `${String(c.ancho)}-${c.modo}`;

/** Las pruebas de un flujo: una por combinación (el navegador, el del proyecto). */
export function probarFlujo<E>(f: Flujo<E>): void {
  test.describe(`${f.id} — ${f.titulo}`, () => {
    for (const combinacion of f.combinaciones ?? MATRIZ) {
      test(nombreCombinacion(combinacion), async ({ page, context }, info) => {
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
              // Que se asiente lo que el paso movió (una transición, un repintado).
              await page.waitForTimeout(150);
              const captura = join(dir, `${String(i + 1).padStart(2, "0")}.png`);
              await page.screenshot({ path: captura });
              const problemas = problemasDe(await page.evaluate(medir));
              const errores = consola();
              if (fallo !== undefined) {
                const linea: Entrada = {
                  flujo: f.id,
                  titulo: f.titulo,
                  paso: i + 1,
                  nombrePaso: p.nombre,
                  navegador: info.project.name,
                  combinacion,
                  captura,
                  problemas,
                  consola: [...errores, `el paso falló: ${fallo.message.split("\n")[0] ?? ""}`],
                };
                appendFileSync(join(DIR_FLUJOS, "manifiesto.jsonl"), `${JSON.stringify(linea)}\n`);
                throw fallo;
              }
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
            });
          }
        } finally {
          await f.recoger?.(c);
        }
      });
    }
  });
}
