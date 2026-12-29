// SPDX-License-Identifier: GPL-3.0-or-later
// Cuando la página deja de pintar (asentar, flujo.ts): lo que se anota para saber por qué.
//
// Desde el 28/11 hubo pasos de los flujos que esperaban dos fotogramas que no llegaban, siempre al llegar
// al índice (flujos 14 y 16) o al elegir un elemento en las plantas (flujo 15), y la prueba se cortaba a
// los 3 minutos sin decir nada. En Chromium, el depurador pausa la página donde esté y da su pila: qué
// JavaScript no suelta el hilo. Si no se pausa, el hilo no está corriendo JavaScript (el pintado, la GPU).
import type { CDPSession, Page } from "@playwright/test";

/** Un marco de la pila tal como lo da Debugger.paused. */
export interface Marco {
  functionName: string;
  url: string;
  /** Desde 0, como los da el depurador; la columna puede faltar. */
  location: { lineNumber: number; columnNumber?: number };
}

/** Cuántos marcos se anotan: los de arriba son los que importan. */
export const MARCOS_ANOTADOS = 40;

/** La pila, una línea por marco: la función (o «(anónima)») y dónde, con línea y columna desde 1. */
export function lineasDePila(marcos: readonly Marco[]): string[] {
  return marcos
    .slice(0, MARCOS_ANOTADOS)
    .map(
      (m) =>
        `  ${m.functionName === "" ? "(anónima)" : m.functionName} ${m.url}:${String(m.location.lineNumber + 1)}:${String((m.location.columnNumber ?? 0) + 1)}`,
    );
}

/** Lo que tarda como mucho cada paso del depurador: si no contesta, se dice y se sigue. */
const PLAZO_DEPURADOR = 10_000;

const conPlazo = <T>(p: Promise<T>, ms: number): Promise<T | undefined> =>
  Promise.race([
    p,
    new Promise<undefined>((ok) =>
      setTimeout(() => {
        ok(undefined);
      }, ms),
    ),
  ]);

/** La sesión del depurador de cada página, con el depurador ya encendido (o undefined si no se pudo). */
const sesiones = new WeakMap<Page, Promise<CDPSession | undefined>>();

const esChromium = (page: Page): boolean =>
  page.context().browser()?.browserType().name() === "chromium";

/**
 * Enciende el depurador de la página mientras aún contesta (una vez por página). Hace falta antes:
 * Debugger.enable lo atiende el hilo principal de la página, y en una página parada no contestaría;
 * Debugger.pause, en cambio, la interrumpe. Fuera de Chromium, nada.
 */
export function prepararPila(page: Page): Promise<CDPSession | undefined> {
  const hay = sesiones.get(page);
  if (hay !== undefined) return hay;
  const nueva = esChromium(page)
    ? (async () => {
        try {
          const cdp = await page.context().newCDPSession(page);
          const encendido = await conPlazo(cdp.send("Debugger.enable"), PLAZO_DEPURADOR);
          return encendido === undefined ? undefined : cdp;
        } catch {
          return undefined;
        }
      })()
    : Promise.resolve(undefined);
  sesiones.set(page, nueva);
  return nueva;
}

/**
 * Pausa la página parada y da lo que se sabe de ella: su dirección, y en Chromium la pila de lo que
 * corría (con el depurador encendido antes, prepararPila). Nunca falla ni se queda esperando: lo que no
 * se pudo saber se dice en una línea.
 */
export async function pilaDeLaPagina(page: Page): Promise<string[]> {
  const out = [`url=${page.url()}`];
  if (!esChromium(page)) {
    out.push("sin pila: solo en Chromium");
    return out;
  }
  const cdp = await conPlazo(prepararPila(page), PLAZO_DEPURADOR);
  if (cdp === undefined) {
    out.push("sin pila: el depurador no se pudo encender antes de pararse la página");
    return out;
  }
  try {
    const pausa = new Promise<{ reason: string; callFrames: Marco[] }>((ok) => {
      cdp.once("Debugger.paused", ok);
    });
    await conPlazo(cdp.send("Debugger.pause"), PLAZO_DEPURADOR);
    const ev = await conPlazo(pausa, PLAZO_DEPURADOR);
    if (ev === undefined)
      out.push(
        `no se pausó en ${String(PLAZO_DEPURADOR / 1000)} s: el hilo no corre JavaScript (¿el pintado, la GPU?)`,
      );
    else out.push(`razón=${ev.reason}`, ...lineasDePila(ev.callFrames));
  } catch (e) {
    out.push(`no se pudo pausar: ${e instanceof Error ? e.message : String(e)}`);
  }
  return out;
}
