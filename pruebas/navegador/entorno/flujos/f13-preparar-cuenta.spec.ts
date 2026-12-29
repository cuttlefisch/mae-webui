// SPDX-License-Identifier: GPL-3.0-or-later
// Flujo 13 — Preparar mi cuenta para editar en una KB que firma (docs/flujos.org; ADR-0021; ADR-0017,
// enmienda del 2026-12-04): quien no tiene clave pulsa «Create my key» en «Tu clave de MAE», y eso es
// todo: la clave se crea, se guarda en este navegador, se vincula a su cuenta y la sesión vuelve a
// conectar. Mientras el propietario no la da de alta en la KB, la página espera («Waiting for access»,
// con la huella y la copia, opcional, a la vista); con el alta (la pertenencia en vivo de MAE, por el
// socket de operador), vuelve sola a la KB, que dice que la clave está lista. La otra pestaña de la KB,
// sin cerrarla, se recupera también: sin el aviso, en línea y con sus páginas. Y lo que se escribe se
// firma y llega. En la matriz, con las invariantes y la captura de cada paso.
import { expect, test, type Page } from "@playwright/test";
import { origenLector } from "../../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  KB_LECTOR,
  PAGINAS_LECTOR,
} from "../../../../desarrollo/demonio-lector.ts";
import { TODO_GUARDADO } from "../../../../src/editor/estado-conexion.ts";
import { KEY_PAGE_TEXT, TEXTOS_CLAVE, TEXTOS_CUENTA } from "../../../../src/editor/textos-clave.ts";
import { probarFlujo } from "../../../flujos/flujo.ts";
import { botonEditar, editar } from "../../editar.ts";
import { montarEntornoServidor, type EntornoServidor } from "../entorno-servidor.ts";
import { entrarComo } from "./sesion.ts";

/** Lo que dice la página de la clave (en inglés: la página no lee el idioma elegido). */
const P = KEY_PAGE_TEXT.en;

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });

const ORIGEN = origenLector();
const INDICE = `${ORIGEN}/_/editor/${KB_LECTOR}/`;
const PAGINA = PAGINAS_LECTOR.otra;
let entorno: EntornoServidor | undefined;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  entorno = await montarEntornoServidor({ origen: ORIGEN, topeSesionS: 600, firmar: [KB_LECTOR] });
});
test.afterAll(async () => {
  if (entorno) await desvincular(entorno.demonio, await cuentaLector("usuario1"));
  await entorno?.cerrar();
});

interface Estado {
  /** La otra pestaña de la KB, abierta todo el flujo: no se cierra para que la sesión vuelva. */
  fondo?: Page;
  huella?: string;
  /** Lo que escribe cada combinación: distinto en cada una (comparten el demonio). */
  texto: string;
}

const boton = (page: Page, nombre: string) =>
  page.getByRole("button", { name: nombre, exact: true });

const laOtra = (estado: Estado): Page => {
  if (estado.fondo === undefined) throw new Error("sin la otra pestaña");
  return estado.fondo;
};

/** Lo que se lee de la página por el lector (lo que llegó al demonio). */
const enElLector = async (page: Page) => {
  const r = await page.context().request.get(`${ORIGEN}/kb/${KB_LECTOR}/${PAGINA.id}`);
  return r.ok() ? await r.text() : "";
};

probarFlujo<Estado>({
  id: "Flujo 13",
  titulo: "Preparar mi cuenta para editar en una KB que firma",
  // La espera del alta (un reintento cada diez segundos) y la vuelta, en cada combinación.
  plazo: 240_000,
  preparar: async ({ page, context, combinacion }) => {
    // Cada combinación empieza sin clave vinculada (la anterior vinculó la suya).
    if (entorno) await desvincular(entorno.demonio, await cuentaLector("usuario1"));
    await entrarComo(page, context, "usuario1", ORIGEN);
    return {
      texto: ` Flujo 13 ${test.info().project.name} ${String(combinacion.ancho)} ${combinacion.modo}.`,
    };
  },
  recoger: async ({ estado }) => {
    await estado.fondo?.close();
    // El alta de la huella de esta combinación, fuera (la siguiente crea la suya).
    if (entorno !== undefined && estado.huella !== undefined)
      await entorno.demonio
        .cli(["kb", "member", "remove", "--kb-id", KB_LECTOR, "--member", estado.huella])
        .catch(() => undefined);
  },
  pasos: [
    {
      nombre:
        "la KB que firma, sin clave vinculada: «Termina de preparar tu cuenta» (en dos pestañas)",
      hacer: async ({ page, context, estado }) => {
        estado.fondo = await context.newPage();
        await estado.fondo.goto(INDICE);
        await page.bringToFront();
        await page.goto(INDICE);
      },
      esperar: async ({ page, estado }) => {
        for (const p of [page, laOtra(estado)]) {
          const aviso = p.locator("#preparar-cuenta");
          await expect(aviso).toBeVisible({ timeout: 30_000 });
          await expect(aviso.getByRole("heading")).toHaveText(TEXTOS_CUENTA.titulo);
        }
        await expect(
          page.locator("#preparar-cuenta").getByRole("link", { name: TEXTOS_CUENTA.ir }),
        ).toBeVisible();
      },
    },
    {
      nombre: "«Tu clave de MAE»: un solo botón, sin frase ni copia obligatoria",
      hacer: async ({ page }) => {
        await page
          .locator("#preparar-cuenta")
          .getByRole("link", { name: TEXTOS_CUENTA.ir })
          .click();
        await expect(page).toHaveURL(new RegExp(`/_/editor/${KB_LECTOR}/clave\\?volver=`));
      },
      esperar: async ({ page }) => {
        await expect(page.locator("#h-que-es")).toBeVisible();
        await expect(page.locator("#clave")).toHaveAttribute("data-fase", "sin-clave", {
          timeout: 30_000,
        });
        await expect(boton(page, "Create my key")).toBeEnabled({ timeout: 30_000 });
        await expect(page.locator("#clave-frase")).toBeHidden();
        await expect(page.locator("#clave-copia")).toBeHidden();
        // Sin error, su caja no se ve (era una raya roja sola bajo el estado).
        await expect(page.locator("#clave-error")).toBeEmpty();
        await expect(page.locator("#clave-error")).toBeHidden();
      },
    },
    {
      nombre:
        "«Create my key»: creada, guardada y vinculada; esperando el acceso, con la huella y la copia (opcional) a mano",
      hacer: async ({ page }) => {
        await boton(page, "Create my key").click();
      },
      esperar: async ({ page, estado }) => {
        await expect(page.locator("#clave")).toHaveAttribute("data-fase", "esperando", {
          timeout: 30_000,
        });
        await expect(page.locator("#h-esperando")).toBeFocused();
        await expect(page.locator("#clave-esperando-texto")).toHaveText(P.waiting(KB_LECTOR));
        const huella = (await page.locator("#clave-huella").textContent())?.trim() ?? "";
        expect(huella).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
        estado.huella = huella;
        await expect(page.getByRole("status")).toHaveText(P.created(huella));
        await expect(page.locator("#clave-copia")).toBeVisible();
        await expect(boton(page, "Check again")).toBeEnabled();
        // La otra pestaña, sin cerrarla: la sesión volvió a conectar con la clave vinculada, y el
        // aviso de la cuenta ya no está (ahora falta el alta, no la clave).
        await expect(laOtra(estado).locator("#preparar-cuenta")).toHaveCount(0, {
          timeout: 30_000,
        });
      },
    },
    {
      nombre:
        "el propietario da el alta: la página vuelve sola a la KB, que dice que la clave está lista",
      hacer: async ({ estado }) => {
        if (entorno === undefined || estado.huella === undefined) throw new Error("sin la huella");
        await entorno.demonio.cli([
          "kb",
          "member",
          "add",
          "--kb-id",
          KB_LECTOR,
          "--member",
          estado.huella,
          "--role",
          "editor",
        ]);
      },
      esperar: async ({ page }) => {
        // Un reintento cada diez segundos: el alta se ve, como mucho, en el siguiente.
        await expect(page).toHaveURL(INDICE, { timeout: 60_000 });
        const aviso = page.locator("#clave-nueva");
        await expect(aviso).toBeVisible({ timeout: 30_000 });
        await expect(aviso.getByRole("heading")).toHaveText(TEXTOS_CUENTA.listaTitulo);
        await expect(aviso.getByRole("link", { name: TEXTOS_CUENTA.listaCopia })).toBeVisible();
        await expect(page.locator("#preparar-cuenta")).toHaveCount(0);
        await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
          timeout: 30_000,
        });
        await expect(page.locator("#clave-editar")).toHaveAttribute("data-estado", "lista");
      },
    },
    {
      nombre: "la otra pestaña, sin cerrarla: en línea, sin el aviso, con las páginas de la KB",
      hacer: async ({ page }) => {
        await boton(page, TEXTOS_CUENTA.listaCerrar).click();
      },
      esperar: async ({ page, estado }) => {
        await expect(page.locator("#clave-nueva")).toHaveCount(0);
        const fondo = laOtra(estado);
        await expect(fondo.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
          timeout: 30_000,
        });
        await expect(fondo.locator("#preparar-cuenta")).toHaveCount(0);
        await expect(fondo.locator(`#indice-paginas a[href*="${PAGINA.id}"]`).first()).toBeAttached(
          { timeout: 30_000 },
        );
      },
    },
    {
      nombre: "escribir: se firma (la clave se abre sola, sin preguntar) y llega",
      hacer: async ({ page, estado }) => {
        await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/nodo/${PAGINA.id}`);
        await expect(botonEditar(page)).toBeEnabled({ timeout: 30_000 });
        await editar(page);
        await page.locator(".cm-content").click();
        await page.keyboard.press("ControlOrMeta+End");
        await page.keyboard.insertText(estado.texto);
      },
      esperar: async ({ page, estado }) => {
        await expect(page.locator("#estado")).toHaveText(TODO_GUARDADO, { timeout: 30_000 });
        await expect
          .poll(() => enElLector(page), { timeout: 30_000 })
          .toContain(estado.texto.trim());
        await expect(page.locator("#clave-resumen")).toHaveText(
          `${TEXTOS_CLAVE.prefijo}${TEXTOS_CLAVE.palabraLista}`,
        );
        await expect(page.locator("#clave-formulario")).toBeHidden();
      },
    },
  ],
});
