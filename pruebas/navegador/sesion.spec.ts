// SPDX-License-Identifier: GPL-3.0-or-later
// La barra de la sesión (src/editor/sesion.ts y las hojas de estilo de app.html) en la cabecera de verdad, sin el
// SharedWorker (pagina-sesion.ts): la prueba decide cuándo llega su primera respuesta.
import { expect, test, type Page } from "@playwright/test";
import {
  MENSAJE_FUERA,
  MENSAJE_SIN_SEGUNDO_FACTOR,
  MENSAJE_TERMINADA,
  type Estado,
} from "../../src/editor/oidc";
import { TEXTO_CONEXION } from "../../src/editor/estado-conexion";
import type { PruebasSesion } from "./pagina-sesion";
import { CONTROLS_TEXT } from "../../src/editor/textos-controles";

/** Los textos de la barra de la sesión (en inglés, el idioma por omisión). */
const T = CONTROLS_TEXT.en.session;

type Accion =
  | { t: "montar" }
  | { t: "contestar"; estado: Estado }
  | { t: "conexion"; estado: string; detalle?: string };

function hacer(page: Page, a: Accion): Promise<void> {
  return page.evaluate((a: Accion) => {
    const s = (globalThis as unknown as { pruebasSesion: PruebasSesion }).pruebasSesion;
    if (a.t === "montar") s.montar();
    else if (a.t === "contestar") s.contestar(a.estado);
    else s.conexion(a.estado, a.detalle);
  }, a);
}

async function cajaEntrar(page: Page) {
  const b = await page.getByRole("button", { name: T.signIn, exact: true }).boundingBox();
  if (b === null) throw new Error("«Entrar» no se ve");
  return b;
}

// En la página de la clave la barra va en la cabecera misma (clave-pagina.ts): su sitio, al final,
// lo da su margen (estilos.css, #sesion). En la carcasa va en #zona-sesion, que ya está al final.
for (const ancho of [1280, 390]) {
  test(`la página de la clave, a ${String(ancho)} px: la barra de la sesión va al final de la cabecera, no tras sus textos`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: ancho, height: 800 });
    await page.goto("/pruebas/navegador/pagina-sesion.html?pagina=clave");
    await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
    await hacer(page, { t: "montar" });
    await hacer(page, { t: "contestar", estado: { estado: "fuera", mensaje: MENSAJE_FUERA } });
    await expect(page.locator("#sesion")).toHaveAttribute("data-estado", "fuera");
    const fin = await page.evaluate(() => {
      const c = document.getElementById("cabecera-clave");
      const s = document.getElementById("sesion");
      if (c === null || s === null) throw new Error("sin cabecera o sin barra");
      const r = c.getBoundingClientRect();
      const relleno = parseFloat(getComputedStyle(c).paddingRight) || 0;
      return { barra: s.getBoundingClientRect().right, cabecera: r.right - relleno };
    });
    expect(Math.abs(fin.barra - fin.cabecera)).toBeLessThanOrEqual(1);
  });
}

for (const pagina of ["la carcasa"] as const) {
  test(`${pagina}: «Entrar» está en el mismo sitio antes de la primera respuesta del SharedWorker y después, con cualquier texto de estado`, async ({
    page,
  }) => {
    await page.goto("/pruebas/navegador/pagina-sesion.html");
    await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
    await hacer(page, { t: "montar" });
    // El SharedWorker no ha contestado: el estado de la sesión, vacío; el de la conexión, el del HTML.
    await expect(page.locator("#sesion-estado")).toHaveText("");
    await expect(page.locator("#estado")).toHaveText(TEXTO_CONEXION.conectando);
    const antes = await cajaEntrar(page);

    // La primera respuesta: «fuera», con su aviso (el clic que caía en la cabecera, en Firefox).
    await hacer(page, { t: "contestar", estado: { estado: "fuera", mensaje: MENSAJE_FUERA } });
    await expect(page.locator("#sesion")).toHaveAttribute("data-estado", "fuera");
    await expect(page.locator("#sesion-estado")).toHaveText(T.states.fuera);
    expect(await cajaEntrar(page), "con «fuera»").toEqual(antes);

    // El estado de la conexión, que la página escribe delante, cuando le llega.
    await hacer(page, {
      t: "conexion",
      estado: "sin-conexion",
      detalle: "la conexión con MAE no se pudo abrir; se vuelve a intentar",
    });
    expect(await cajaEntrar(page), "con otro estado de la conexión").toEqual(antes);

    // Los demás estados en los que se ve «Entrar», con sus avisos.
    for (const estado of [
      { estado: "terminada", mensaje: MENSAJE_TERMINADA },
      { estado: "sin-segundo-factor", mensaje: MENSAJE_SIN_SEGUNDO_FACTOR },
      { estado: "error", mensaje: "El proveedor no contestó." },
    ] satisfies Estado[]) {
      await hacer(page, { t: "contestar", estado });
      await expect(page.locator("#sesion")).toHaveAttribute("data-estado", estado.estado);
      expect(await cajaEntrar(page), `con «${estado.estado}»`).toEqual(antes);
    }
  });
}

test("la barra dice a la carcasa que la sesión terminó solo si alguien estaba dentro y ya no; un corte no es eso; y si vuelve otra persona, también lo dice", async ({
  page,
}) => {
  await page.goto("/pruebas/navegador/pagina-sesion.html");
  await expect(page.locator("body[data-listo='1']")).toHaveCount(1);
  await hacer(page, { t: "montar" });
  const tras = async (estado: Estado): Promise<string[]> => {
    await hacer(page, { t: "contestar", estado });
    return page.evaluate(() =>
      (globalThis as unknown as { pruebasSesion: PruebasSesion }).pruebasSesion.dicho.splice(0),
    );
  };
  const fuera: Estado = { estado: "fuera", mensaje: MENSAJE_FUERA };
  const corte: Estado = { estado: "error", mensaje: "El proveedor no contestó." };
  const dentro = (sub: string): Estado => ({ estado: "dentro", quien: { sub, grupos: [] } });
  // Nadie ha entrado aún: no hay sesión que haya terminado.
  expect(await tras(fuera)).toEqual([]);
  expect(await tras(dentro("usuario1"))).toEqual(["dentro"]);
  expect(await tras(corte)).toEqual([]);
  expect(await tras(fuera)).toEqual(["terminó"]);
  expect(await tras(dentro("usuario1"))).toEqual(["dentro"]);
  expect(await tras(fuera)).toEqual(["terminó"]);
  expect(await tras(dentro("usuario2"))).toEqual(["dentro", "otra persona"]);
});
