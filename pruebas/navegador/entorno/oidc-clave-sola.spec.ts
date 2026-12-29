// SPDX-License-Identifier: GPL-3.0-or-later
// La clave sola (ADR-0017, enmienda del 2026-12-14; src/editor/auto-key.ts, autoKeyAllowed) en una KB
// en la que el editor firma (MAE_WEB_FIRMAR_KBS), contra el authentik de desarrollo y un demonio de
// usar y tirar: quien no tiene clave entra por el enlace de una página del editor y no pulsa nada. La
// KB va a «Tu clave de MAE», que la crea, la guarda en este navegador y la vincula a su cuenta por
// prueba de posesión; espera el alta; con el alta (`mae-daemon kb member add`, en vivo), vuelve sola a
// la página que pidió. Se mira el estado final de cada paso (la fila de la vinculación, la fase de la
// página, la dirección), nunca un momento: el 15/12 la clave sola no se creaba nunca (la página pedía
// a capabilities una respuesta que MAE no da a quien no es miembro) y una prueba que miraba la
// dirección justo al entrar pasaba igual. Lo de una KB que no firma (sin clave sola), en
// oidc-editor.spec.ts. Con npm run test:navegador:oidc, en los dos navegadores.
import { readFileSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { origenLector } from "../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  filas,
  KB_LECTOR,
  PAGINAS_LECTOR,
} from "../../../desarrollo/demonio-lector.ts";
import { montarEntornoServidor, type EntornoServidor } from "./entorno-servidor.ts";
import { AUTHENTIK, rellenarEntrada } from "./oidc-comun.ts";

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });
// Cada prueba se prepara sola (vincula, desvincula, entra): una que falla no deja sin correr a las
// demás. De una en una lo hace la configuración (workers: 1 con OIDC), no el modo.
test.describe.configure({ mode: "default", timeout: 240_000 });

const ORIGEN = origenLector();
const OTRAS = ["clave-otra-a", "clave-otra-b"] as const;
const NODO_OTRA = "otra-portada";
let entorno: EntornoServidor | undefined;
let huella: string | undefined;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  // Firma en todas las KB, como en un despliegue real (MAE_WEB_FIRMAR_KBS=*), y dos KB más del mismo demonio de
  // las que usuario1 no es miembro (la clave acotada).
  entorno = await montarEntornoServidor({
    origen: ORIGEN,
    topeSesionS: 600,
    firmar: "*",
    kbs: OTRAS.map((kb) => ({
      kb,
      paginas: {
        [`${NODO_OTRA}.org`]: `:PROPERTIES:\n:ID: ${NODO_OTRA}\n:END:\n#+title: Otra\n\nTexto.\n`,
      },
    })),
  });
});
test.afterAll(async () => {
  if (entorno !== undefined) {
    if (huella !== undefined)
      await entorno.demonio
        .cli(["kb", "member", "remove", "--kb-id", KB_LECTOR, "--member", huella])
        .catch(() => undefined);
    await desvincular(entorno.demonio, await cuentaLector("usuario1")).catch(() => undefined);
  }
  await entorno?.cerrar();
});

test("sin clave, en una KB que firma: entrar por el enlace de una página crea la clave sola, la vincula por prueba de posesión y, con el alta, vuelve a la página", async ({
  page,
  context,
}) => {
  if (entorno === undefined) throw new Error("el entorno no arrancó");
  const d = entorno.demonio;
  const usuario1 = await cuentaLector("usuario1");
  await desvincular(d, usuario1);
  const ruta = `/_/editor/${KB_LECTOR}/nodo/${encodeURIComponent(PAGINAS_LECTOR.portada.id)}`;
  await page.goto(`${ORIGEN}${ruta}`);
  await expect(page).toHaveURL(new RegExp(`^${AUTHENTIK}/`), { timeout: 30_000 });
  await rellenarEntrada(page, "usuario1", true);

  // La KB lleva a la página de la clave, que la crea y la vincula sin que nadie pulse nada, y espera
  // el alta: la fase final de la página, y la fila de la vinculación en el demonio.
  await expect(page).toHaveURL(new RegExp(`^${ORIGEN}/_/editor/${KB_LECTOR}/clave\\?`), {
    timeout: 60_000,
  });
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "esperando", {
    timeout: 60_000,
  });
  huella = (await page.locator("#clave-huella").textContent())?.trim() ?? "";
  expect(huella).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
  expect(
    (await filas(d))
      .filter((f) => f.issuer === usuario1.iss && f.subject === usuario1.sub)
      .map((f) => [f.fingerprint, f.bound_by]),
  ).toEqual([[huella, "proof"]]);

  // El alta, en vivo: la página vuelve sola a la que se pidió.
  await d.cli([
    "kb",
    "member",
    "add",
    "--kb-id",
    KB_LECTOR,
    "--member",
    huella,
    "--role",
    "editor",
  ]);
  await expect(page).toHaveURL(
    new RegExp(`^${ORIGEN}${ruta.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\?|$)`),
    {
      timeout: 60_000,
    },
  );
  await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
    timeout: 30_000,
  });
  // Una sola clave, la de antes: volver no creó otra.
  expect(
    (await filas(d))
      .filter((f) => f.issuer === usuario1.iss && f.subject === usuario1.sub)
      .map((f) => f.fingerprint),
  ).toEqual([huella]);
  expect(context.pages()).toEqual([page]);
});

/** Las líneas «vinculacion» del registro del servidor de esta cuenta (sub), con su resultado. */
function vinculaciones(registro: string, sub: string): string[] {
  return readFileSync(registro, "utf8")
    .split("\n")
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l) as { evento?: string; resultado?: string; sub?: unknown })
    .filter((e) => e.evento === "vinculacion" && e.sub === sub)
    .map((e) => e.resultado ?? "");
}

/** Lo que una página del editor decidió: la página de la clave en espera, o un estado final. */
async function decidida(page: Page, donde: string): Promise<string> {
  const ahora = async () => {
    if (/\/clave(?:\?|$)/.test(page.url()))
      return `clave:${(await page.locator("#clave").getAttribute("data-fase")) ?? ""}`;
    return `estado:${
      (await page
        .locator("#estado")
        .getAttribute("data-estado")
        .catch(() => null)) ?? ""
    }`;
  };
  await expect
    .poll(ahora, { timeout: 60_000, message: donde })
    .toMatch(/^(clave:(esperando|lista|en-otro)|estado:(cerrado|bloqueado))$/);
  return ahora();
}

test("la clave sola es una por persona: abrir páginas de otras KB de las que no es miembro no crea otra clave, ni otra fila, ni otra vinculación en el registro", async ({
  page,
  browser,
}) => {
  if (entorno === undefined) throw new Error("el entorno no arrancó");
  const d = entorno.demonio;
  const registro = entorno.registroServidor;
  const usuario1 = await cuentaLector("usuario1");
  await desvincular(d, usuario1);
  const antes = vinculaciones(registro, usuario1.sub).length;
  // La primera: crea la clave y la vincula (el control: la fila y la línea del registro aparecen).
  await page.goto(
    `${ORIGEN}/_/editor/${KB_LECTOR}/nodo/${encodeURIComponent(PAGINAS_LECTOR.portada.id)}`,
  );
  await expect(page).toHaveURL(new RegExp(`^${AUTHENTIK}/`), { timeout: 30_000 });
  await rellenarEntrada(page, "usuario1", true);
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "esperando", {
    timeout: 60_000,
  });
  const primera = (await page.locator("#clave-huella").textContent())?.trim() ?? "";
  expect(primera).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
  const deAna = async () =>
    (await filas(d))
      .filter((f) => f.issuer === usuario1.iss && f.subject === usuario1.sub)
      .map((f) => f.fingerprint);
  expect(await deAna()).toEqual([primera]);
  await expect.poll(() => vinculaciones(registro, usuario1.sub).length).toBe(antes + 1);

  // Las otras: cada una llega a lo que decide (la página de la clave en espera, con la misma huella,
  // o un estado final), y ninguna crea nada.
  for (const kb of OTRAS) {
    await page.goto(`${ORIGEN}/_/editor/${kb}/nodo/${NODO_OTRA}`);
    const visto = await decidida(page, kb);
    if (visto.startsWith("clave:")) await expect(page.locator("#clave-huella")).toHaveText(primera);
    expect(await deAna(), kb).toEqual([primera]);
  }
  // Un enlace directo a la página de la clave que pide crearla sola (lo que cualquiera puede mandar):
  // con la clave ya en este navegador y vinculada, ni otra clave ni otra vinculación.
  await page.goto(`${ORIGEN}/_/editor/${OTRAS[0]}/clave?auto=1`);
  // «lista»: la clave de este navegador, vinculada (aquí no es miembro: la página no espera un alta).
  expect(await decidida(page, "enlace a la clave")).toBe("clave:lista");
  // Y lo que la página hizo con «auto=1», ya acabado (data-auto): sin esto, contar las filas ahora
  // podría adelantarse a una clave que aún se estuviera creando.
  await expect(page.locator("#clave")).toHaveAttribute("data-auto", "no", { timeout: 30_000 });
  await expect(page.locator("#clave-huella")).toHaveText(primera);
  expect(await deAna()).toEqual([primera]);
  // Y vuelta a la primera: tampoco.
  await page.goto(
    `${ORIGEN}/_/editor/${KB_LECTOR}/nodo/${encodeURIComponent(PAGINAS_LECTOR.portada.id)}`,
  );
  await decidida(page, "vuelta");
  expect(await deAna()).toEqual([primera]);
  // Otro navegador de usuario1, sin clave (lo que abre un enlace mandado a otro dispositivo): una página y
  // un enlace directo a «Tu clave» con auto=1 no crean otra; la página dice que la clave está en otro.
  await otroNavegador(browser, async (otra) => {
    await otra.goto(`${ORIGEN}/_/editor/${OTRAS[1]}/nodo/${NODO_OTRA}`);
    await expect(otra).toHaveURL(new RegExp(`^${AUTHENTIK}/`), { timeout: 30_000 });
    await rellenarEntrada(otra, "usuario1", true);
    await decidida(otra, "otro navegador, página");
    await otra.goto(`${ORIGEN}/_/editor/${OTRAS[1]}/clave?auto=1`);
    expect(await decidida(otra, "otro navegador, enlace")).toBe("clave:en-otro");
    await expect(otra.locator("#clave")).toHaveAttribute("data-auto", "no", { timeout: 30_000 });
  });
  expect(await deAna()).toEqual([primera]);
  // Una sola vinculación más en el registro, la de la primera, y bien.
  expect(vinculaciones(registro, usuario1.sub).slice(antes)).toEqual(["ok"]);
});

/** Una KB que no existe: ni sembrada, ni de nadie. */
const NO_EXISTE = "clave-no-existe";

/**
 * Lo que el demonio contestó a las uniones (kb/join) a `kb`, de su registro: «pending» (guardó una
 * petición de alta de `principal`) o «denied».
 */
function uniones(registro: string, kb: string, principal: string): ("pending" | "denied")[] {
  return readFileSync(registro, "utf8")
    .split("\n")
    .map(stripVTControlCharacters)
    .filter((l) => l.includes(`kb_id=${kb} `))
    .flatMap((l) =>
      l.includes("kb/join: pending") && l.includes(principal)
        ? ["pending" as const]
        : l.includes("kb/join denied")
          ? ["denied" as const]
          : [],
    );
}

test("una KB que no existe: abrir su página y su «Tu clave» deja una sola clave y ninguna petición de alta; en una KB que existe, la misma persona sí deja una petición", async ({
  page,
}) => {
  if (entorno === undefined) throw new Error("el entorno no arrancó");
  const d = entorno.demonio;
  const demonio = entorno.registroDemonio;
  const registro = entorno.registroServidor;
  const usuario1 = await cuentaLector("usuario1");
  await desvincular(d, usuario1);
  const antes = vinculaciones(registro, usuario1.sub).length;
  const deAna = async () =>
    (await filas(d))
      .filter((f) => f.issuer === usuario1.iss && f.subject === usuario1.sub)
      .map((f) => f.fingerprint);

  // Sin clave, por el enlace de una página de la KB que no existe: lo mismo que en una de la que no es
  // miembro (MAE contesta igual, not_member): la clave se crea, una, y se vincula.
  await page.goto(`${ORIGEN}/_/editor/${NO_EXISTE}/nodo/${NODO_OTRA}`);
  await expect(page).toHaveURL(new RegExp(`^${AUTHENTIK}/`), { timeout: 30_000 });
  await rellenarEntrada(page, "usuario1", true);
  await expect.poll(async () => (await deAna()).length, { timeout: 60_000 }).toBe(1);
  const [primera = ""] = await deAna();
  expect(primera).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
  await decidida(page, "página de la KB que no existe");
  // Y su «Tu clave», por un enlace que pide crearla sola: la misma clave.
  await page.goto(`${ORIGEN}/_/editor/${NO_EXISTE}/clave?auto=1`);
  await decidida(page, "clave de la KB que no existe");
  await expect(page.locator("#clave")).toHaveAttribute("data-auto", "no", { timeout: 30_000 });
  await expect(page.locator("#clave-huella")).toHaveText(primera);
  // El demonio contestó a la unión, y no con una petición guardada.
  await expect
    .poll(() => uniones(demonio, NO_EXISTE, primera).length, { timeout: 30_000 })
    .toBeGreaterThan(0);

  // El control: en una KB que existe, de la que tampoco es miembro, la petición sí se guarda (y se ve
  // en el mismo registro, con la misma huella).
  await page.goto(`${ORIGEN}/_/editor/${OTRAS[0]}/nodo/${NODO_OTRA}`);
  await decidida(page, "página de la KB que existe");
  await expect
    .poll(() => uniones(demonio, OTRAS[0], primera), { timeout: 30_000 })
    .toContain("pending");

  expect(uniones(demonio, NO_EXISTE, primera)).not.toContain("pending");
  expect(await deAna()).toEqual([primera]);
  expect(vinculaciones(registro, usuario1.sub).slice(antes)).toEqual(["ok"]);
});

/** Una página en un contexto nuevo (otro navegador: sin cookies ni almacenamiento), cerrado después. */
async function otroNavegador(browser: Browser, f: (p: Page) => Promise<void>): Promise<void> {
  const contexto = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    await f(await contexto.newPage());
  } finally {
    await contexto.close();
  }
}
