// SPDX-License-Identifier: GPL-3.0-or-later
// Leer un color calculado en sRGB, igual en los dos navegadores, para las comprobaciones de contraste y
// de modo. Chromium da el color calculado tal como se escribió (oklch(), color()) y Firefox en rgb():
// por eso se pinta en un lienzo de 1×1 y se lee el píxel. Dos guardas (MAE), porque una
// puerta de contraste se apoya en esto:
// - *Ruido*: la protección contra la huella digital mete ruido en getImageData. Antes de cada lectura
//   se pinta un color conocido y tiene que volver exacto; si no, se lanza (y Firefox va con
//   privacy.resistFingerprinting apagado, playwright.paridad.config.ts).
// - *Recorte*: un lienzo 2D es sRGB, y un color fuera de sRGB vuelve recortado. Se lee otra vez en un
//   lienzo display-p3 (donde lo hay), se pasa a sRGB lineal y, si cae fuera de [0, 1], se dice: nunca
//   se compara en silencio un color recortado.
import type { Page } from "@playwright/test";

export interface ColorLeido {
  /** sRGB, 0 a 255, tal como lo pinta una pantalla sRGB. */
  rgb: [number, number, number];
  alfa: number;
  /** Si estaba fuera de sRGB (recortado), o null si el navegador no tiene lienzos display-p3. */
  recortado: boolean | null;
}

/** Lee, en la página, el color calculado de `propiedad` del primer elemento de `selector`. */
export function leerColor(page: Page, selector: string, propiedad: string): Promise<ColorLeido> {
  return page.evaluate(
    ([sel, prop]) => {
      const el = document.querySelector(sel ?? "");
      if (!el) throw new Error(`no hay ${String(sel)}`);
      const color = getComputedStyle(el).getPropertyValue(prop ?? "");
      const lienzo = (espacio: PredefinedColorSpace) => {
        const c = document.createElement("canvas");
        c.width = c.height = 1;
        const ctx = c.getContext("2d", { willReadFrequently: true, colorSpace: espacio });
        if (!ctx) throw new Error("sin lienzo 2d");
        return ctx;
      };
      const pintar = (ctx: CanvasRenderingContext2D, valor: string) => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = valor;
        ctx.fillRect(0, 0, 1, 1);
        return Array.from(ctx.getImageData(0, 0, 1, 1).data);
      };
      const srgb = lienzo("srgb");
      // La guarda del ruido: un color conocido vuelve exacto.
      const conocido = pintar(srgb, "rgb(10, 20, 30)");
      if (conocido.join() !== "10,20,30,255")
        throw new Error(
          `el lienzo devuelve ruido (${conocido.join()}): la lectura de colores no vale`,
        );
      const px = pintar(srgb, color);
      // El recorte: el mismo color en display-p3, a sRGB lineal.
      let recortado: boolean | null = null;
      const p3 = lienzo("display-p3");
      if (p3.getContextAttributes().colorSpace === "display-p3") {
        const q = pintar(p3, color);
        const lin = (v: number) => {
          const c = v / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        };
        const [r, g, b] = [lin(q[0] ?? 0), lin(q[1] ?? 0), lin(q[2] ?? 0)];
        // De display-p3 lineal a sRGB lineal (las primarias de P3 y sRGB, blanco D65).
        const s = [
          1.2249 * r - 0.2247 * g + 0.0 * b,
          -0.042 * r + 1.0419 * g + 0.0 * b,
          -0.0197 * r - 0.0786 * g + 1.0979 * b,
        ];
        const eps = 2 / 255;
        recortado = s.some((x) => x < -eps || x > 1 + eps);
      }
      return {
        rgb: [px[0] ?? 0, px[1] ?? 0, px[2] ?? 0] as [number, number, number],
        alfa: (px[3] ?? 0) / 255,
        recortado,
      };
    },
    [selector, propiedad],
  );
}

/** La luminancia relativa de WCAG 2.x de un color sRGB de 0 a 255. */
export function luminanciaDe([r, g, b]: [number, number, number]): number {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/**
 * La luminancia del fondo de la página: el del cuerpo, o el de la raíz si el cuerpo es transparente,
 * o, si los dos lo son, el del lienzo, que el navegador pinta con el color de sistema Canvas (CSS
 * Backgrounds 3, el fondo del lienzo; con el color-scheme de la raíz). Transparente no es negro: leído
 * como rgba(0, 0, 0, 0), el azul de los enlaces del navegador daba 2,23:1 en vez de 9,4:1 (P-102).
 */
export async function luminanciaDelFondo(
  page: Page,
): Promise<{ y: number; recortado: boolean | null }> {
  let c = await leerColor(page, "body", "background-color");
  if (c.alfa === 0) c = await leerColor(page, "html", "background-color");
  if (c.alfa === 0) {
    await page.evaluate(() => {
      const el = document.createElement("div");
      el.setAttribute("data-paridad-lienzo", "");
      el.style.cssText = "position: absolute; width: 0; height: 0; background-color: Canvas";
      document.documentElement.append(el);
    });
    try {
      c = await leerColor(page, "[data-paridad-lienzo]", "background-color");
    } finally {
      await page.evaluate(() => document.querySelector("[data-paridad-lienzo]")?.remove());
    }
    if (c.alfa !== 1) throw new Error("el color Canvas del navegador no es opaco");
  }
  return { y: luminanciaDe(c.rgb), recortado: c.recortado };
}

/**
 * Pasa a sRGB (0 a 255) una lista de colores CSS tal como los da getComputedStyle (o el valor de una
 * propiedad propia), pintándolos en un lienzo de 1×1, con la misma guarda del ruido que leerColor.
 * Un valor que no es un color (vacío, "none") da null.
 */
export function aSrgb(page: Page, valores: string[]): Promise<([number, number, number] | null)[]> {
  return page.evaluate((vs) => {
    const c = document.createElement("canvas");
    c.width = c.height = 1;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("sin lienzo 2d");
    const pintar = (v: string) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "#000000";
      ctx.fillStyle = v;
      ctx.fillRect(0, 0, 1, 1);
      return Array.from(ctx.getImageData(0, 0, 1, 1).data);
    };
    if (pintar("rgb(10, 20, 30)").join() !== "10,20,30,255")
      throw new Error("el lienzo devuelve ruido");
    return vs.map((v) => {
      const t = v.trim();
      if (!t || t === "none" || !CSS.supports("color", t)) return null;
      const [r = 0, g = 0, b = 0] = pintar(t);
      return [r, g, b] as [number, number, number];
    });
  }, valores);
}
