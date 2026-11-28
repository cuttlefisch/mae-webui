// SPDX-License-Identifier: GPL-3.0-or-later
// Los enlaces al pegar y al soltar (src/editor/enlaces-pegar-cm.ts) en un CodeMirror de verdad, en
// Chromium y Firefox: una dirección de una página de este sitio se pega y se suelta como [[id:…]] en la
// forma del repositorio, con un texto que quien edita ya puede leer; una de fuera, tal cual; y nada cae
// dentro de otro enlace ni en un cajón (se dice por qué).
import { expect, test, type Page } from "@playwright/test";
import { abrir, type Pruebas } from "./comun";

type Global = { pruebas: Pruebas; ed: ReturnType<Pruebas["enlaces"]["montar"]> };

const ID = "5f0c2a9e-8d1b-4c3e-9a7f-2b6d4e8c1a03";
const OCULTA = "11111111-2222-4333-8444-555555555555";

async function montar(page: Page, texto: string): Promise<void> {
  await abrir(page);
  await page.evaluate(
    ({ texto, ID }) => {
      const g = globalThis as unknown as Global;
      g.ed = g.pruebas.enlaces.montar(texto, { [ID]: "La otra página" });
    },
    { texto, ID },
  );
}
const doc = (page: Page) =>
  page.evaluate(() => (globalThis as unknown as Global).ed.vista.state.doc.toString());
const poner = (page: Page, desde: number, hasta = desde) =>
  page.evaluate(
    ([a, h]) => {
      (globalThis as unknown as Global).ed.vista.dispatch({
        selection: { anchor: a ?? 0, head: h ?? a ?? 0 },
      });
    },
    [desde, hasta],
  );
const pegar = (page: Page, t: string) =>
  page.evaluate((t) => {
    (globalThis as unknown as Global).ed.pegar(t);
  }, t);
const direccion = (page: Page, id: string) =>
  page.evaluate((id) => `${location.origin}/kb/kb1/${id}`, id);

test("pegar la dirección de una página: [[id:…][su título]] en el cursor; con una selección, con ella", async ({
  page,
}) => {
  await montar(page, "Ver  y fin.");
  await poner(page, 4);
  await pegar(page, await direccion(page, ID));
  expect(await doc(page)).toBe(`Ver [[id:${ID}][La otra página]] y fin.`);
  await montar(page, "Ver esto y fin.");
  await poner(page, 4, 8);
  await pegar(page, await direccion(page, ID));
  expect(await doc(page)).toBe(`Ver [[id:${ID}][esto]] y fin.`);
});

test("una página que no puede leer: el texto es la dirección, nunca un título; una de fuera, tal cual", async ({
  page,
}) => {
  await montar(page, "x ");
  await poner(page, 2);
  const oculta = await direccion(page, OCULTA);
  await pegar(page, oculta);
  expect(await doc(page)).toBe(`x [[id:${OCULTA}][${oculta}]]`);
  await montar(page, "x ");
  await poner(page, 2);
  await pegar(page, "https://otro.ejemplo/algo");
  expect(await doc(page)).toBe("x https://otro.ejemplo/algo");
});

test("nada cae dentro de otro enlace ni en un cajón: se niega y se dice por qué", async ({
  page,
}) => {
  const texto = `* T\n:PROPERTIES:\n:CUSTOM_ID: c\n:END:\nVer [[id:${ID}][la otra]].`;
  await montar(page, texto);
  await poner(page, texto.indexOf("la otra") + 2);
  await pegar(page, await direccion(page, ID));
  expect(await doc(page)).toBe(texto);
  await expect(page.locator("#aviso-enlace")).toHaveText("Ahí no: dentro de otro enlace.");
  await page.evaluate(
    ({ url, pos }) => {
      (globalThis as unknown as Global).ed.soltar(url, pos);
    },
    { url: await direccion(page, ID), pos: texto.indexOf(":CUSTOM_ID:") + 3 },
  );
  expect(await doc(page)).toBe(texto);
  await expect(page.locator("#aviso-enlace")).toContainText("Ahí no:");
});

test("soltar la dirección de una página: el enlace cae donde se suelta", async ({ page }) => {
  await montar(page, "Uno dos tres.");
  await page.evaluate(
    ({ url, pos }) => {
      (globalThis as unknown as Global).ed.soltar(url, pos);
    },
    { url: await direccion(page, ID), pos: "Uno ".length },
  );
  expect(await doc(page)).toBe(`Uno [[id:${ID}][La otra página]]dos tres.`);
});
