// SPDX-License-Identifier: GPL-3.0-or-later
// Abrir un grupo plegado (wa-details) como lo haría una persona, y saber qué le pasó si no se abre.
//
// Un clic en la cabecera de un grupo no basta para dar por abierto lo de dentro: el grupo se abre con
// una animación, se puede volver a montar debajo de la prueba (pintar() pone una plantilla nueva) y
// recuerda si se dejó abierto (vista-derecha.ts, PROPERTIES_OPEN_KEY), así que un segundo clic lo
// pliega. Dos pruebas fallaron así en Firefox (oidc-revision, 8/12: «Request review» sin aparecer en
// 60 s con el grupo «Properties» plegado; el flujo 14, dos veces en ~352 vueltas).
//
// vigilarGrupos(contexto) apunta, desde que carga cada página, lo que les pasa a sus grupos: sus
// eventos de abrir y plegar, cada vez que uno se monta y cada clic dentro de uno, con su hora. Lo
// apuntado sale en el error si un grupo no se abre o lo de dentro no se puede pulsar.
import { expect, type BrowserContext, type Locator, type Page } from "@playwright/test";

const EVENTOS = ["wa-show", "wa-after-show", "wa-hide", "wa-after-hide"] as const;

/** Lo que se apunta en la página (window.__grupos). */
type ConRegistro = typeof globalThis & { __grupos?: string[] };

/** Desde la siguiente página que cargue `contexto`: lo que les pasa a sus grupos plegados. */
export async function vigilarGrupos(contexto: BrowserContext): Promise<void> {
  await contexto.addInitScript((eventos: readonly string[]) => {
    const g = globalThis as ConRegistro;
    const registro: string[] = [];
    g.__grupos = registro;
    const apuntar = (que: string) => {
      registro.push(`${String(Math.round(performance.now()))} ${que}`);
      if (registro.length > 400) registro.splice(0, 100);
    };
    const nombre = (e: Element) =>
      `${e.id || e.className || e.localName}${e.hasAttribute("open") ? " (abierto)" : ""}`;
    for (const tipo of eventos)
      document.addEventListener(
        tipo,
        (e) => {
          const t = e.target;
          if (t instanceof Element && t.localName === "wa-details") apuntar(`${tipo} ${nombre(t)}`);
        },
        true,
      );
    // Cada pulsación, caiga donde caiga (en window, antes que nadie): dónde, en qué elemento (el de
    // dentro de la sombra, si lo hay) y en qué grupo.
    const describir = (e: Element) =>
      `${e.localName}${e.id ? `#${e.id}` : ""}${typeof e.className === "string" && e.className ? `.${e.className.trim().split(/\s+/).join(".")}` : ""}`;
    for (const tipo of ["pointerdown", "click"])
      globalThis.addEventListener(
        tipo,
        (e) => {
          const m = e as MouseEvent;
          const dentro = m.composedPath()[0];
          const t =
            dentro instanceof Element ? dentro : m.target instanceof Element ? m.target : null;
          const grupo = m.target instanceof Element ? m.target.closest("wa-details") : null;
          apuntar(
            `${tipo} (${String(Math.round(m.clientX))},${String(Math.round(m.clientY))}) en ${t ? describir(t) : "?"}${grupo ? ` de ${nombre(grupo)}` : " (fuera de los grupos)"}`,
          );
        },
        true,
      );
    new MutationObserver((cambios) => {
      for (const c of cambios)
        for (const n of c.addedNodes) {
          if (!(n instanceof Element)) continue;
          const grupos = n.localName === "wa-details" ? [n] : [...n.querySelectorAll("wa-details")];
          for (const d of grupos) if (d.id) apuntar(`montado ${nombre(d)}`);
        }
    }).observe(document, { childList: true, subtree: true });
  }, EVENTOS);
}

/** Lo apuntado en la página (o por qué no se pudo leer). */
export async function registroDeGrupos(page: Page): Promise<string> {
  try {
    const r = await page.evaluate(() => (globalThis as ConRegistro).__grupos ?? null);
    return r === null ? "(sin registro: ¿vigilarGrupos antes de cargar?)" : r.join("\n");
  } catch (e) {
    return `(no se pudo leer: ${e instanceof Error ? e.message : String(e)})`;
  }
}

/**
 * Abre el grupo `#id` si está plegado (si ya está abierto, no lo toca: un clic lo plegaría) y espera
 * a que acabe de abrirse. Si no se abre, el error lleva lo apuntado.
 */
export async function abrirGrupo(page: Page, id: string): Promise<Locator> {
  const grupo = page.locator(`#${id}`);
  await conRegistroDeGrupos(page, `abrir el grupo #${id}`, async () => {
    await expect(grupo).toBeVisible({ timeout: 60_000 });
    // Mientras el grafo lee (aria-busy en su región: vista-derecha.ts), lo de debajo (retroenlaces,
    // esquema) aún crece y empuja la cabecera: un clic que empieza en ella acaba fuera (08/12, 1 de 40
    // en Firefox: pointerdown en la cabecera, click en la columna). Se espera a que acabe de leer.
    const grafo = page.locator("#grafo");
    if ((await grafo.count()) > 0)
      await expect(grafo).toHaveAttribute("aria-busy", "false", { timeout: 60_000 });
    if ((await grupo.getAttribute("open")) === null) {
      // Una marca en este elemento: wa-after-show de él, no de otro montado después.
      await grupo.evaluate((g: HTMLElement & { abiertoEnPrueba?: boolean }) => {
        g.abiertoEnPrueba = false;
        g.addEventListener("wa-after-show", () => (g.abiertoEnPrueba = true), { once: true });
      });
      const cabecera = grupo.locator("[slot=summary]");
      // Lo que hay justo antes del clic en el centro de la cabecera (si otra cosa la tapa, se ve).
      await cabecera.evaluate((c: Element) => {
        const r = c.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        let encima = document.elementFromPoint(x, y);
        while (encima?.shadowRoot) {
          const dentro = encima.shadowRoot.elementFromPoint(x, y);
          if (!dentro || dentro === encima) break;
          encima = dentro;
        }
        const d = (e: Element | null) => (e ? `${e.localName}${e.id ? `#${e.id}` : ""}` : "nada");
        (globalThis as ConRegistro).__grupos?.push(
          `${String(Math.round(performance.now()))} antes del clic: cabecera (${String(Math.round(r.left))},${String(Math.round(r.top))}) ${String(Math.round(r.width))}×${String(Math.round(r.height))}, en su centro ${d(encima)}`,
        );
      });
      await cabecera.click();
      await expect
        .poll(() =>
          grupo.evaluate((g: HTMLElement & { abiertoEnPrueba?: boolean }) => g.abiertoEnPrueba),
        )
        .toBe(true);
    }
    await expect(grupo).toHaveAttribute("open", "");
  });
  return grupo;
}

/** `hacer`, y si falla, el error lleva lo apuntado de los grupos de `page`. */
export async function conRegistroDeGrupos<T>(
  page: Page,
  que: string,
  hacer: () => Promise<T>,
): Promise<T> {
  try {
    return await hacer();
  } catch (e) {
    const registro = await registroDeGrupos(page);
    throw new Error(
      `${que}: ${e instanceof Error ? e.message : String(e)}\n\ngrupos:\n${registro}`,
      {
        cause: e,
      },
    );
  }
}
