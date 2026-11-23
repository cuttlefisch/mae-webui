// SPDX-License-Identifier: GPL-3.0-or-later
// La autoprueba de la auditoría de contraste (contraste.ts): páginas cuyo veredicto se sabe
// (contraste-autoprueba/cases.json), y para algunas, que salga de la estimación y no de axe. Si la
// auditoría deja pasar una de estas, no vale para juzgar un sitio.
//
//   PARIDAD_AXE=<axe.min.js> npx playwright test -c playwright.paridad.config.ts pruebas/paridad/contraste-autoprueba.spec.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { asentar, auditar, hayAxe, porEstimacion, veredicto, type Resultado } from "./contraste.ts";
import { servir } from "./sitio.ts";

interface Paso {
  hover?: string;
  focus?: string;
  press?: string;
  click?: string;
  times?: number;
  css?: string;
  addClass?: [string, string];
  waitFor?: string;
}
interface Caso {
  name: string;
  path: string;
  expect: "pass" | "fail" | "unresolved" | "error";
  via?: "estimate";
  why?: string;
  steps?: Paso[];
  estimate?: string[];
  hidden?: unknown;
  unresolved?: unknown;
}

const DIR = join(import.meta.dirname, "contraste-autoprueba");
const CASOS = JSON.parse(readFileSync(join(DIR, "cases.json"), "utf8")) as Caso[];
let origen = "";
let parar: () => Promise<void> = () => Promise.resolve();

test.beforeAll(async () => {
  const s = await servir(DIR);
  origen = s.origen;
  parar = s.parar;
});
test.afterAll(async () => {
  await parar();
});
test.beforeEach(({ browserName }) => {
  test.skip(!hayAxe(), "solo con PARIDAD_AXE");
  test.skip(browserName !== "chromium", "la autoprueba es de la auditoría, no del navegador");
});

/** Los pasos de un caso, como los da cases.json (selectores: las páginas de la autoprueba son fijas). */
async function pasos(page: Page, ps: Paso[]): Promise<void> {
  for (const p of ps) {
    if (p.hover) await page.hover(p.hover);
    else if (p.focus) await page.focus(p.focus);
    else if (p.press) await page.keyboard.press(p.press);
    else if (p.addClass) {
      const [sel, clase] = p.addClass;
      await page.$eval(
        sel,
        (el, c) => {
          el.classList.add(c);
        },
        clase,
      );
    } else if (p.css) await page.addStyleTag({ content: p.css });
    else if (p.click) {
      const ts = await page.$$(p.click);
      if (ts.length === 0) throw new Error(`click: nada coincide con ${p.click}`);
      for (let i = 0; i < (p.times ?? 1); i++) for (const t of ts) await t.click();
    }
    if (p.waitFor) await page.waitForSelector(p.waitFor, { state: "visible", timeout: 10000 });
  }
}

for (const c of CASOS) {
  test(`autoprueba: ${c.name} (se espera ${c.expect}${c.via ? ", por la estimación" : ""})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    let r: Resultado | { error: string };
    try {
      const resp = await page.goto(`${origen}/${c.path}`, { waitUntil: "load" });
      if (resp?.status() !== 200) throw new Error(`${c.path}: HTTP ${String(resp?.status())}`);
      await page.waitForLoadState("networkidle");
      await pasos(page, c.steps ?? []);
      await page.waitForTimeout(350);
      await asentar(page);
      r = await auditar(page, {
        ...(c.estimate ? { estimar: c.estimate } : {}),
        ...(c.hidden !== undefined ? { ocultos: c.hidden as Record<string, string> } : {}),
        ...(c.unresolved !== undefined
          ? { sinResolver: c.unresolved as Record<string, string> }
          : {}),
      });
    } catch (e) {
      r = { error: String(e).split("\n")[0] ?? "" };
    }
    const detalle = "error" in r ? r.error : r.fallos.join(" | ");
    expect(veredicto(r), `${c.name}: ${c.why ?? ""} — ${detalle}`).toBe(c.expect);
    if (c.via === "estimate")
      expect(porEstimacion(r), `${c.name}: por la estimación — ${detalle}`).toBe(true);
  });
}
