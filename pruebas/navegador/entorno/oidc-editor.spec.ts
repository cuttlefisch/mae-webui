// SPDX-License-Identifier: GPL-3.0-or-later
// El editor a través del servidor, de punta a punta (ADR-0005, enmienda del 2026-11-21; el servidor
// sirve el editor construido): npm run test:navegador:oidc, en Chromium y Firefox, contra el authentik
// de desarrollo.
//
// Como al desplegarlo, un solo demonio detrás del servidor (desarrollo/demonio-lector.ts con el
// editor: el sitio, /ws, kb/query.my_kbs y la vinculación, solo desde el origen del servidor), y el
// servidor (node desarrollo/bff.ts --editor) sirve la construcción del editor (npm run
// construir:editor, con MAE_WEB_IDENTIDAD=servidor). El navegador no ve ningún token: la sesión es la
// cookie del servidor; los tickets de /ws, mis KB y la vinculación van por /_/.
//
// usuario1 entra por el servidor; el editor dice quién es. En la página de la clave genera su clave, la
// vincula por prueba de posesión (por /_/identity/*, con la audiencia de /_/yo). Después, vinculada
// por el operador a una huella editora de la KB (dada de alta al arrancar: con el demonio en marcha,
// la CLI no puede dar de alta miembros), el editor entra por /ws (ticket de /_/ws/ticket) como esa
// huella, edita, y lo escrito se ve en el lector, por el mismo servidor. La sesión pasa del tope del demonio
// renovando con ticket (MAE #1006), sin desconectarse. Sin vincular, o fuera del grupo del demonio, el
// editor termina con su mensaje.
import { esAvisoDeCsp } from "../../comun/avisos-csp.ts";
import { usableKbTitle } from "../../../src/editor/titulo-kb.ts";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { editar } from "../editar.ts";
import type { Usuario } from "../../../desarrollo/authentik.ts";
import { origenLector } from "../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  filas,
  KB_LECTOR,
  PAGINAS_LECTOR,
  vincular,
  type DemonioLector,
} from "../../../desarrollo/demonio-lector.ts";
import { TEXTO_CONEXION, TODO_GUARDADO } from "../../../src/editor/estado-conexion.ts";
import { HEADER_TEXT } from "../../../src/editor/textos-cabecera.ts";
import { montarEntornoServidor, type EntornoServidor } from "./entorno-servidor.ts";
import { NEGATIVAS_TERMINALES } from "../../../src/editor/transporte-c.ts";
import { AUTHENTIK, irAEntrar, rellenarEntrada } from "./oidc-comun.ts";
import { KEY_PAGE_TEXT, KEY_TEXT } from "../../../src/editor/textos-clave.ts";

/** Lo que dice la página de la clave (en inglés: la página no lee el idioma elegido). */
const P = KEY_PAGE_TEXT.en;

// Cada prueba se prepara sola (vincula, desvincula, entra): una que falla no deja sin correr a las
// demás. De una en una lo hace la configuración (workers: 1 con OIDC), no el modo.
test.describe.configure({ mode: "default", timeout: 240_000 });
// El certificado del servidor es autofirmado, nuevo en cada arranque.
test.use({
  ignoreHTTPSErrors: true,
  // En Chromium, ignoreHTTPSErrors no llega al WebSocket de un SharedWorker: con el certificado
  // autofirmado del servidor de desarrollo, 1006 antes de abrir, sin llegar al servidor (medido; fetch
  // desde el mismo SharedWorker sí pasa, y Firefox también). En producción el certificado es de
  // verdad.
  launchOptions: { args: ["--ignore-certificate-errors"] },
});

const ORIGEN = origenLector();
/** El tope de una sesión con token del proveedor en el demonio: la renovación se ve en un minuto. */
const TOPE_S = 75;
let entorno: EntornoServidor | undefined;
function elDemonio(): DemonioLector {
  if (entorno === undefined) throw new Error("el demonio no arrancó");
  return entorno.demonio;
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  entorno = await montarEntornoServidor({ origen: ORIGEN, topeSesionS: TOPE_S });
});
test.afterAll(async () => {
  await entorno?.cerrar();
});

/** Un token (un JWT) en un texto: el navegador no tiene que ver ninguno. */
const JWT = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./;

/** Lo que el navegador recibe del servidor (los cuerpos de texto) y lo que dice de la CSP. */
function vigilar(ctx: BrowserContext, page: Page): { cuerpos: string[]; csp: string[] } {
  const cuerpos: string[] = [];
  const csp: string[] = [];
  ctx.on("response", (r) => {
    if (!r.url().startsWith(`${ORIGEN}/`)) return;
    const tipo = r.headers()["content-type"] ?? "";
    if (!/^(?:text|application\/json)/.test(tipo)) return;
    void r
      .text()
      .then((t) => cuerpos.push(t))
      .catch(() => undefined);
  });
  page.on("console", (m) => {
    if (esAvisoDeCsp(m.text())) csp.push(m.text());
  });
  return { cuerpos, csp };
}

/** Entra por el servidor como `u`: /_/ → /_/entrar → authentik → /_/vuelta → /_/. */
async function entrar(page: Page, u: Usuario): Promise<void> {
  await irAEntrar(page, ORIGEN);
  await expect(page).toHaveURL(new RegExp(`^${AUTHENTIK}/`), { timeout: 30_000 });
  await rellenarEntrada(page, u, true);
  await expect(page).toHaveURL(`${ORIGEN}/_/`, { timeout: 30_000 });
}

const editorDe = (nodo: string) =>
  `${ORIGEN}/_/editor/${KB_LECTOR}/nodo/${encodeURIComponent(nodo)}?editor=usuario1`;
const boton = (page: Page, nombre: string) =>
  page.getByRole("button", { name: nombre, exact: true });

test("sin sesión, el enlace de un nodo del editor lleva a authentik y, al entrar, vuelve a él en la misma pestaña; en una KB que no firma, sin clave no se crea ninguna sola", async ({
  page,
  context,
}) => {
  // Usuario 1, sin vincular. Este servidor no firma en ninguna KB (sin MAE_WEB_FIRMAR_KBS): la clave sola
  // no va (auto-key.ts, autoKeyAllowed), y la página se queda, con el aviso de la cuenta. Lo de una
  // KB que firma, oidc-clave-sola.spec.ts. Se mira el estado final, no un momento: el 15/12 esta
  // prueba miraba la dirección justo al entrar, antes de que la KB decidiera, y pasaba o no según
  // quién llegaba antes.
  const d = elDemonio();
  const usuario1 = await cuentaLector("usuario1");
  await desvincular(d, usuario1);
  // Como el enlace «Editar» del lector: sin ?editor= (eso es de las pruebas, no de producción).
  const ruta = `/_/editor/${KB_LECTOR}/nodo/${encodeURIComponent(PAGINAS_LECTOR.portada.id)}`;
  const r = await page.request.get(`${ORIGEN}${ruta}`, { maxRedirects: 0 });
  expect(r.status()).toBe(302);
  expect(r.headers()["location"]).toBe(`/_/entrar?a=${encodeURIComponent(ruta)}`);
  await page.goto(`${ORIGEN}${ruta}`);
  await expect(page).toHaveURL(new RegExp(`^${AUTHENTIK}/`), { timeout: 30_000 });
  await rellenarEntrada(page, "usuario1", true);
  await expect(page).toHaveURL(`${ORIGEN}${ruta}`, { timeout: 30_000 });
  await expect(page.locator("#sesion")).toHaveAttribute("data-estado", "dentro", {
    timeout: 30_000,
  });
  // El estado final: el aviso de la cuenta (la KB ya decidió: sin clave sola), en la misma página.
  await expect(page.locator("#preparar-cuenta")).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(`${ORIGEN}${ruta}`);
  // Ninguna clave se creó ni se vinculó.
  expect(
    (await filas(d)).filter((f) => f.issuer === usuario1.iss && f.subject === usuario1.sub),
  ).toEqual([]);
  // El control: la misma lectura ve una vinculación cuando la hay. Si filas no leyera nada,
  // lo de arriba no probaría nada.
  await vincular(d, usuario1, d.lectora);
  try {
    expect(
      (await filas(d)).filter((f) => f.issuer === usuario1.iss && f.subject === usuario1.sub),
    ).toHaveLength(1);
  } finally {
    await desvincular(d, usuario1);
  }
  // Ninguna ventana de más (antes, la de entrar se quedaba abierta en la página de inicio).
  expect(context.pages()).toEqual([page]);
});

test("usuario1 entra por el servidor: el índice, servido por él, dice quién es; ningún token en la página ni aviso de la CSP", async ({
  page,
  context,
}) => {
  const { cuerpos, csp } = vigilar(context, page);
  await entrar(page, "usuario1");
  const r = await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/?editor=usuario1`);
  expect(r?.status()).toBe(200);
  expect(r?.headers()["content-security-policy"]).toContain("script-src 'self' 'wasm-unsafe-eval'");
  await expect(page.locator("#sesion")).toHaveAttribute("data-estado", "dentro", {
    timeout: 30_000,
  });
  await expect(page.locator("#sesion-estado")).toContainText("Usuario 1 (pruebas)");
  expect(await page.evaluate(() => document.cookie)).toBe("");
  await expect.poll(() => cuerpos.length).toBeGreaterThan(0);
  for (const t of cuerpos) expect(JWT.test(t)).toBe(false);
  expect(csp).toEqual([]);
});

/**
 * Usuario 1 crea su clave en el navegador (prueba de posesión) y la vinculación queda como «proof»; después,
 * su cuenta se vincula a la huella editora de la KB (con el demonio en marcha, la CLI no puede dar de
 * alta miembros: la editora se dio de alta al arrancar). Devuelve el estado de la página de la clave.
 */
async function claveDeAnaYEditora(
  page: Page,
  d: ReturnType<typeof elDemonio>,
  cuenta: Awaited<ReturnType<typeof cuentaLector>>,
) {
  await entrar(page, "usuario1");
  await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/clave?editor=usuario1`);
  const estado = page.getByRole("status");
  // Un solo paso (ADR-0017, enmienda del 2026-12-04): se crea, se guarda en este navegador y se
  // vincula; sin el alta en la KB, la página espera el acceso.
  await boton(page, "Create my key").click();
  await expect(page.locator("#clave")).toHaveAttribute("data-fase", "esperando", {
    timeout: 30_000,
  });
  const huella = (await page.locator("#clave-huella").textContent())?.trim() ?? "";
  expect(huella).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
  await expect(estado).toHaveText(P.created(huella));
  expect(
    (await filas(d))
      .filter((f) => f.issuer === cuenta.iss && f.subject === cuenta.sub)
      .map((f) => [f.fingerprint, f.bound_by]),
  ).toEqual([[huella, "proof"]]);
  const editora = d.editora;
  if (editora === undefined) throw new Error("el demonio no tiene huella editora");
  await vincular(d, cuenta, editora);
  return estado;
}

// #73 (incidencia de GitHub): en cuarentena del 28/12/2026 al 29/12/2026. La causa: vincular() desvincula
// antes la cuenta, y eso revoca la clave del navegador; si llegaba con la sesión de la página abierta,
// MAE la cerraba con 4410 y la sesión terminaba sin poder reanudarse, así que «Check again» no pedía
// nada. Arreglado (la clave revocada se reanuda desde fuera); la siguiente prueba fuerza ese cruce.
// Al fallar, esta dice la fase de la página, su texto y si «Check again» estaba activo.
test("con el acceso, la página de la clave vuelve sola a la KB al pulsar «Check again» (#73)", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const d = elDemonio();
  const cuenta = await cuentaLector("usuario1");
  await desvincular(d, cuenta);
  try {
    const estado = await claveDeAnaYEditora(page, d, cuenta);
    // Con el acceso, la página de la clave vuelve sola a la KB (sin esperar al siguiente reintento:
    // «Check again»); la sesión vuelve a conectar sin cerrar la pestaña.
    await boton(page, "Check again").click();
    try {
      await expect(page).toHaveURL(`${ORIGEN}/_/editor/${KB_LECTOR}/?editor=usuario1`, {
        timeout: 30_000,
      });
    } catch (e) {
      // #73: cómo estaba la página al no volver (sin tokens ni huellas: la fase, el texto y el botón).
      const fase = await page
        .locator("#clave")
        .getAttribute("data-fase")
        .catch(() => "?");
      const texto = (await estado.textContent().catch(() => "?"))?.trim().slice(0, 300);
      const activo = await boton(page, "Check again")
        .isEnabled()
        .catch(() => "?");
      throw new Error(
        `la página de la clave no volvió a la KB (#73): fase ${String(fase)}, estado «${String(texto)}», «Check again» activo: ${String(activo)}; ${e instanceof Error ? e.message : String(e)}`,
        { cause: e },
      );
    }
    await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
      timeout: 30_000,
    });
  } finally {
    await desvincular(d, cuenta);
  }
});

// #73, lo que ve quien no tiene otra clave: su clave se revoca mientras la página
// de la clave espera el acceso, y ninguna otra queda vinculada a la cuenta. La página lo dice (la cuenta
// ya no tiene clave) y deja de esperar, en un plazo, en los dos navegadores; antes se quedaba en
// «Comprobando…».
test("la clave revocada mientras la página de la clave espera, sin otra vinculada: lo dice y deja de esperar (#73)", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const d = elDemonio();
  const cuenta = await cuentaLector("usuario1");
  await desvincular(d, cuenta);
  try {
    await entrar(page, "usuario1");
    await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/clave?editor=usuario1`);
    await boton(page, "Create my key").click();
    await expect(page.locator("#clave")).toHaveAttribute("data-fase", "esperando", {
      timeout: 30_000,
    });
    // La sesión de después de vincular, terminada sin acceso: la clave aún no es de la KB.
    await expect(page.locator("#clave")).toHaveAttribute("data-motivo-sesion", "pendiente", {
      timeout: 30_000,
    });
    // Un administrador la quita (y la revoca); no vincula otra.
    await desvincular(d, cuenta);
    await boton(page, "Check again").click();
    await expect(page.getByRole("status")).toHaveText(P.keyNoLongerBound, { timeout: 15_000 });
    await expect(page.locator("#clave")).not.toHaveAttribute("data-fase", "esperando");
    await expect(boton(page, "Create my key")).toBeVisible();
  } finally {
    await desvincular(d, cuenta);
  }
});

// #73, a propósito: la clave del navegador se revoca (desvincular la cuenta la revoca, MAE v0.14.309)
// justo cuando la página de la clave abre su sesión tras vincularla, como un administrador que la
// sustituye mientras se espera el acceso. MAE cierra esa sesión con 4410 (key_revoked) en lugar de
// contestar kb/join. Antes, la página se quedaba en «Comprobando…» y «Check again» no pedía nada; ahora,
// con la cuenta vinculada a otra clave que es de la KB, vuelve a ella. Si el cierre no llegó a cruzarse
// (la sesión acabó antes), la prueba vale igual y lo dice en su anotación.
test("la clave revocada mientras la página de la clave abre su sesión: con otra vinculada, «Check again» vuelve a la KB (#73)", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const d = elDemonio();
  const cuenta = await cuentaLector("usuario1");
  const editora = d.editora;
  if (editora === undefined) throw new Error("el demonio no tiene huella editora");
  await desvincular(d, cuenta);
  try {
    await entrar(page, "usuario1");
    await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/clave?editor=usuario1`);
    // Los motivos por los que terminó la sesión, todos (no solo el último).
    // En sessionStorage: sigue ahí si la página vuelve sola a la KB (misma pestaña, mismo origen).
    await page.evaluate(() => {
      const m = document.getElementById("clave");
      sessionStorage.setItem("motivos-73", "[]");
      if (m === null) return;
      new MutationObserver(() => {
        const v = m.dataset["motivoSesion"];
        const vistos = JSON.parse(sessionStorage.getItem("motivos-73") ?? "[]") as string[];
        if (v !== undefined && v !== "" && vistos.at(-1) !== v) {
          vistos.push(v);
          sessionStorage.setItem("motivos-73", JSON.stringify(vistos));
        }
      }).observe(m, { attributes: true, attributeFilter: ["data-motivo-sesion"] });
    });
    await boton(page, "Create my key").click();
    // En cuanto la vinculación por prueba está en la tabla, se revoca (sin esperar a nada más).
    const fin = Date.now() + 30_000;
    for (;;) {
      const f = await filas(d);
      if (
        f.some((x) => x.issuer === cuenta.iss && x.subject === cuenta.sub && x.bound_by === "proof")
      )
        break;
      if (Date.now() > fin) throw new Error("la vinculación por prueba no llegó a la tabla");
    }
    await desvincular(d, cuenta);
    await vincular(d, cuenta, editora);
    // Esperando el acceso; o ya dijo que la cuenta no tiene clave (su comprobación cayó entre
    // desvincular y vincular la otra: uno de los finales buenos, abajo).
    await expect
      .poll(
        async () =>
          (await page
            .locator("#clave")
            .getAttribute("data-fase")
            .catch(() => null)) === "esperando" ||
          (
            (await page
              .getByRole("status")
              .textContent()
              .catch(() => null)) ?? ""
          ).trim() === P.keyNoLongerBound,
        { timeout: 30_000 },
      )
      .toBe(true);
    // La sesión de después de vincular ya terminó (por la clave revocada, o sin acceso aún), o la página
    // ya volvió sola a la KB: en Firefox la revocación puede llegar como un corte (sin-conexion) y la
    // reconexión de siempre entra ya con la otra clave (la suite entera del 29/12). Por el motivo, no
    // por «bloqueado», que también es el de antes de vincular (sin-vincular).
    const enLaKb = () => page.url().startsWith(`${ORIGEN}/_/editor/${KB_LECTOR}/?editor=usuario1`);
    const estadoClave = () =>
      enLaKb()
        ? Promise.resolve(null)
        : page
            .getByRole("status")
            .textContent({ timeout: 1_000 })
            .catch(() => null);
    // Lo que puede pasar, todo bien: la página vuelve a la KB (la cuenta tiene otra clave, la de la
    // editora), o dice que la cuenta ya no tiene clave (si su comprobación cayó entre desvincular y
    // vincular la otra). Nunca quedarse callada esperando (el fallo de #73).
    const acabo = async () =>
      enLaKb() || ((await estadoClave()) ?? "").trim() === P.keyNoLongerBound;
    const motivoAhora = () =>
      page
        .locator("#clave")
        .getAttribute("data-motivo-sesion", { timeout: 1_000 })
        .catch(() => null);
    await expect
      .poll(
        async () =>
          (await acabo()) || /^(?:pendiente|clave-sustituida)$/.test((await motivoAhora()) ?? ""),
        { timeout: 30_000 },
      )
      .toBe(true);
    if (!(await acabo())) await boton(page, "Check again").click();
    await expect.poll(acabo, { timeout: 30_000 }).toBe(true);
    const motivos = await page
      .evaluate(() => JSON.parse(sessionStorage.getItem("motivos-73") ?? "[]") as string[])
      .catch(() => [] as string[]);
    const final = enLaKb() ? "volvió a la KB" : "dijo que la cuenta ya no tiene clave";
    test.info().annotations.push({
      type: "#73",
      description: motivos.includes("clave-sustituida")
        ? `el cierre 4410 se cruzó con la sesión de la página (lo que se prueba); ${final}`
        : `no se cruzó como 4410 (${motivos.join(", ") || "sin motivo"}); ${final}`,
    });
  } finally {
    await desvincular(d, cuenta);
  }
});

test("usuario1 vincula una clave generada en el navegador por prueba de posesión; vinculada a una editora, el editor edita por /ws y el lector lo ve; pasa del tope renovando con ticket; la CSP exige Trusted Types", async ({
  page,
  context,
}) => {
  test.setTimeout(300_000);
  const d = elDemonio();
  const cuenta = await cuentaLector("usuario1");
  await desvincular(d, cuenta);
  const { portada } = PAGINAS_LECTOR;
  try {
    const { csp } = vigilar(context, page);
    await claveDeAnaYEditora(page, d, cuenta);
    // Sin pasar por «Check again» (#73, la prueba de arriba): al editor, con la misma sesión, que
    // entra por /ws como la huella editora.
    const editor = await context.newPage();
    const cspEditor: string[] = [];
    editor.on("console", (m) => {
      if (esAvisoDeCsp(m.text())) cspEditor.push(m.text());
    });
    await editor.goto(editorDe(portada.id));
    await expect(editor.locator("#sesion")).toHaveAttribute("data-estado", "dentro");
    await expect(editor.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
      timeout: 30_000,
    });
    // Desde aquí, cada cambio del estado de la conexión: solo en línea o sincronizando (al escribir);
    // un cierre del demonio al tope (4401) pasaría por sin-conexion y conectando.
    await editor.evaluate(() => {
      const el = document.getElementById("estado") as HTMLElement;
      const w = window as unknown as { estados: string[] };
      w.estados = [];
      new MutationObserver(() => {
        w.estados.push(el.dataset["estado"] ?? "");
      }).observe(el, { attributes: true, attributeFilter: ["data-estado"] });
    });
    // La página se abre leyendo: a editar.
    await editar(editor);
    const escribir = async (texto: string) => {
      await editor.locator(".cm-content").click();
      await editor.keyboard.press("ControlOrMeta+End");
      await editor.keyboard.insertText(texto);
    };
    const enElLector = async () => {
      const r = await context.request.get(`${ORIGEN}/kb/${KB_LECTOR}/${portada.id}`);
      return r.ok() ? await r.text() : "";
    };
    await escribir(" Escrito por el servidor.");
    await expect.poll(enElLector, { timeout: 30_000 }).toContain("Escrito por el servidor.");

    // Más allá del tope (TOPE_S): sin renovar, el demonio cerraría con 4401 y el editor se
    // desconectaría; renovando con ticket, sigue en línea y lo escrito sigue llegando.
    await editor.waitForTimeout((TOPE_S + 10) * 1000);
    await escribir(" Y después del tope.");
    await expect.poll(enElLector, { timeout: 30_000 }).toContain("Y después del tope.");
    const estados = await editor.evaluate(
      () => (window as unknown as { estados: string[] }).estados,
    );
    expect(estados.filter((e) => e !== "en-linea" && e !== "sincronizando")).toEqual([]);
    expect(csp).toEqual([]);
    // La vista previa (un marco srcdoc, que hereda la CSP de la página): con su estilo, y sin avisos.
    // Está al lado solo si se pide (oculta, Firefox no le pone estilo al marco).
    const verPrevia = editor.locator("#ver-vista-previa");
    if ((await verPrevia.getAttribute("aria-pressed")) !== "true") await verPrevia.click();
    await expect(editor.locator("#panel-vista-previa")).toBeVisible();
    const marco = editor.frameLocator("#vista-previa iframe");
    await expect(marco.locator("body")).toHaveCSS("margin-top", "0px");
    // Con Trusted Types (CSP_EDITOR; src/editor/confianza.ts): lo de mae-org entra en el marco por su
    // política, y se ve.
    await expect(marco.locator("body")).toContainText("Y después del tope.", { timeout: 30_000 });
    expect(cspEditor).toEqual([]);
    // Y la CSP lo exige: HTML en texto en cualquier sumidero, no (donde el navegador tiene Trusted
    // Types; Firefox, aún no).
    if (test.info().project.name === "chromium") {
      const r = await editor.evaluate(() => {
        try {
          document.body.insertAdjacentHTML("beforeend", "<b>inyectado</b>");
          return "entró";
        } catch (e) {
          // La política «default» (confianza.ts) lo rechaza: un TypeError (el suyo, SumideroRechazado).
          return e instanceof TypeError ? "rechazado" : "otro";
        }
      });
      expect(r).toBe("rechazado");
      // Con la política de Lit admitida (Web Awesome): un
      // texto en innerHTML sigue sin entrar; la política «lit-html» ya la creó Lit al cargar, y otra con
      // su nombre no se puede crear (sin 'allow-duplicates'); una con otro nombre, tampoco.
      const tt = await editor.evaluate(() => {
        const intento = (f: () => unknown) => {
          try {
            f();
            return "entró";
          } catch (e) {
            return e instanceof TypeError ? "rechazado" : `otro: ${String(e)}`;
          }
        };
        const fabrica = (
          globalThis as {
            trustedTypes?: { createPolicy: (n: string, r: object) => unknown };
          }
        ).trustedTypes;
        return {
          cargado: customElements.get("wa-radio-group") !== undefined,
          innerHTML: intento(() => {
            document.createElement("div").innerHTML = "<img src=x onerror=alert(1)>";
          }),
          litOtraVez: intento(() =>
            fabrica?.createPolicy("lit-html", { createHTML: (x: string) => x }),
          ),
          otraPolitica: intento(() =>
            fabrica?.createPolicy("otra", { createHTML: (x: string) => x }),
          ),
        };
      });
      expect(tt).toEqual({
        cargado: true,
        innerHTML: "rechazado",
        litOtraVez: "rechazado",
        otraPolitica: "rechazado",
      });
      // La página de la clave no carga Lit, y su CSP no admite su política: allí nadie la crea, y un
      // guion inyectado tampoco podría crearla. Lo hecho aquí da avisos de la
      // CSP: va después de comprobar que no los había.
      const clave = await context.newPage();
      await clave.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/clave?editor=usuario1`);
      // La página, servida (su CSP llega con ella); su estado, aún vacío, no se ve: basta con que esté.
      await expect(clave.locator("#clave-estado")).toBeAttached();
      const enLaClave = await clave.evaluate(() => {
        const fabrica = (
          globalThis as {
            trustedTypes?: { createPolicy: (n: string, r: object) => unknown };
          }
        ).trustedTypes;
        try {
          fabrica?.createPolicy("lit-html", { createHTML: (x: string) => x });
          return "entró";
        } catch (e) {
          return e instanceof TypeError ? "rechazado" : `otro: ${String(e)}`;
        }
      });
      expect(enLaClave).toBe("rechazado");
      await clave.close();
    }
    await editor.close();
  } finally {
    await desvincular(d, cuenta);
  }
});

test("la disposición a 1920, 1366, 1024 y 390 px: nada se pisa ni se sale; la KB, por su título; el panel derecho, cajón en pantalla mediana; la vista previa, con el tema de la página", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const d = elDemonio();
  const editora = d.editora;
  if (editora === undefined) throw new Error("el demonio no tiene huella editora");
  const cuenta = await cuentaLector("usuario1");
  await vincular(d, cuenta, editora);
  try {
    await entrar(page, "usuario1");
    await page.goto(editorDe(PAGINAS_LECTOR.portada.id));
    await expect(page.locator("#sesion")).toHaveAttribute("data-estado", "dentro");
    await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
      timeout: 30_000,
    });
    // La KB, por su título (el de kb/query.my_kbs), nunca su identificador a la vista.
    const titulo = await page.evaluate(async (kb) => {
      const r = await fetch("/_/kb/query", {
        method: "POST",
        headers: { "X-Mae-Web": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "kb/query.my_kbs", params: {} }),
      });
      const j = (await r.json()) as { result: { kbs: { kb_id: string; title: string | null }[] } };
      return j.result.kbs.find((k) => k.kb_id === kb)?.title ?? null;
    }, KB_LECTOR);
    // Con la regla de titulo-kb.ts: un título igual al identificador (el de la KB de pruebas) no dice
    // nada, y no se enseña.
    const visto = usableKbTitle(titulo, KB_LECTOR) ?? HEADER_TEXT.en.kbFallback;
    await expect(page.locator("#nombre-kb")).toHaveText(visto);
    await expect(page.locator("#ruta-kb")).toHaveText(visto);
    await expect(page.locator("#nombre-kb")).toHaveAttribute("title", KB_LECTOR);
    // El estado, en palabras.
    await expect(page.locator("#estado")).toHaveText(TODO_GUARDADO);
    await expect(page.locator("#sesion-estado")).toHaveText("Usuario 1 (pruebas)");

    // En las dos clases de vista (el índice no tiene columna derecha), con la clave para editar a la
    // vista (en una KB que firma está; esta no firma, así que se pone a mano: lo que se mide es su sitio).
    for (const [vista, url] of [
      ["el índice", `${ORIGEN}/_/editor/${KB_LECTOR}/`],
      ["un nodo", editorDe(PAGINAS_LECTOR.portada.id)],
    ] as const)
      for (const [ancho, alto] of [
        [1920, 1080],
        [1366, 768],
        [1024, 768],
        [390, 844],
      ] as const) {
        if (page.url() !== url) {
          await page.goto(url);
          await expect(page.locator("#sesion")).toHaveAttribute("data-estado", "dentro");
        }
        await page.evaluate(() =>
          document.getElementById("clave-editar")?.removeAttribute("hidden"),
        );
        await page.setViewportSize({ width: ancho, height: alto });
        await page.waitForTimeout(200);
        const m = await page.evaluate(() => {
          const caja = (el: Element) => {
            const r = el.getBoundingClientRect();
            return { x: r.left, y: r.top, d: r.right, b: r.bottom, w: r.width, h: r.height };
          };
          const visible = (el: Element) => {
            const c = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            return c.display !== "none" && c.visibility !== "hidden" && r.width > 0 && r.height > 0;
          };
          const cabecera = document.getElementById("cabecera") as HTMLElement;
          const piezas = [
            ...cabecera.querySelectorAll(
              ":scope > *, #zona-sesion > #sesion > *, .ruta > *, #enlaces-kb > *",
            ),
          ].filter(visible);
          const hojas = piezas.filter((el) => !piezas.some((o) => o !== el && el.contains(o)));

          const pisan: string[] = [];
          for (let i = 0; i < hojas.length; i++)
            for (let j = i + 1; j < hojas.length; j++) {
              const a = caja(hojas[i] as Element);
              const b = caja(hojas[j] as Element);
              const x = Math.min(a.d, b.d) - Math.max(a.x, b.x);
              const y = Math.min(a.b, b.b) - Math.max(a.y, b.y);
              if (x > 1 && y > 1)
                pisan.push(
                  `${(hojas[i] as Element).id || (hojas[i] as Element).className} / ${(hojas[j] as Element).id || (hojas[j] as Element).className}`,
                );
            }
          // Las pestañas de plegar flotan encima (position: fixed): tampoco pueden pisar la cabecera.
          const pestanas = [...document.querySelectorAll(".pestana-panel")].filter(visible);
          for (const p of pestanas)
            for (const h of hojas) {
              const a = caja(p);
              const b = caja(h);
              if (
                Math.min(a.d, b.d) - Math.max(a.x, b.x) > 1 &&
                Math.min(a.b, b.b) - Math.max(a.y, b.y) > 1
              )
                pisan.push(`${p.className} / ${h.id || h.className}`);
            }
          const barra = document.getElementById("barra");
          // Lo que se sale por la derecha (para decir qué, si la página se desborda de lado).
          const ancho = document.documentElement.clientWidth;
          const fuera = [...document.querySelectorAll("body *")]
            .filter((el) => visible(el) && el.getBoundingClientRect().right > ancho + 1)
            .filter((el, _i, todos) => !todos.some((o) => o !== el && o.contains(el)))
            .slice(0, 8)
            .map(
              (el) =>
                `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}.${[...el.classList].join(".")}`,
            );
          // Y, para saber por qué, el ancho de cada pieza de la cabecera y de la sesión.
          const anchoDe = (el: Element) => String(Math.round(el.getBoundingClientRect().width));
          const piezasAnchos = [
            `cabecera ${anchoDe(cabecera)}`,
            ...[...cabecera.querySelectorAll(":scope > *, #sesion > *")]
              .filter(visible)
              .map((el) => `${el.id || el.className} ${anchoDe(el)}`),
          ].join(", ");
          return {
            desborde: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            fuera,
            piezasAnchos,
            anchoCabecera: caja(cabecera).w,
            pisan,
            bajoCabecera: hojas
              .filter((el) => caja(el).b > caja(cabecera).b + 1)
              .map((el) => el.id || el.className),
            barraBajoCabecera:
              barra === null || !visible(barra) || caja(barra).y >= caja(cabecera).b - 1,
            derecho: visible(document.getElementById("col-der") as Element),
          };
        });
        expect(
          m.desborde,
          `${vista}, ${String(ancho)} px: desborde de lado (${m.fuera.join(", ")}; ${m.piezasAnchos})`,
        ).toBeLessThanOrEqual(0);
        // En el teléfono, la lista de páginas es un cajón: la columna del centro, a todo el ancho.
        if (ancho <= 760)
          expect(
            m.anchoCabecera,
            `${vista}, ${String(ancho)} px: la cabecera, a todo el ancho`,
          ).toBeGreaterThanOrEqual(ancho - 1);
        expect(
          m.pisan,
          `${vista}, ${String(ancho)} px: piezas de la cabecera que se pisan`,
        ).toEqual([]);
        expect(
          m.bajoCabecera,
          `${vista}, ${String(ancho)} px: piezas que salen de la cabecera`,
        ).toEqual([]);
        expect(
          m.barraBajoCabecera,
          `${vista}, ${String(ancho)} px: la barra, bajo la cabecera`,
        ).toBe(true);
        // El panel derecho: columna en pantalla ancha, cajón cerrado en la mediana y en la estrecha. En
        // las dos vistas de aquí (una página y el índice, con su grafo de toda la KB, como en la portada
        // del sitio).
        expect(m.derecho, `${vista}, ${String(ancho)} px: el panel derecho a la vista`).toBe(
          ancho >= 1280,
        );
      }

    // Lo de la cabecera se puede pulsar (Playwright no pulsa lo que tapa otra cosa: así se vio el 27/11,
    // «Abrir mi clave para editar» a la vista pero debajo de la columna del centro): la clave y el
    // selector de las KB, abiertos y con lo de dentro pulsable, en pantalla ancha y en el teléfono.
    for (const [ancho, alto] of [
      [1920, 1080],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: ancho, height: alto });
      await page.evaluate(() => document.getElementById("clave-editar")?.removeAttribute("hidden"));
      await page.locator("#clave-resumen").click({ timeout: 5000 });
      await page.locator("#clave-abrir").click({ timeout: 5000 });
      await expect(page.locator("#clave-copia-elegir")).toBeVisible();
      await page
        .getByRole("button", { name: KEY_TEXT.en.cancelar, exact: true })
        .click({ timeout: 5000 });
      await page.locator("#clave-resumen").click({ timeout: 5000 });
      await page.locator("#kb-actual").click({ timeout: 5000 });
      await expect(page.locator(`#mis-kbs a[aria-current="page"]`)).toBeVisible();
      await page.locator("#mis-kbs-otra-vez").click({ timeout: 5000 });
      await page.locator("#kb-actual").click({ timeout: 5000 });
    }

    // La vista previa, con el tema de la página: el mismo fondo y el mismo texto, también al cambiar
    // de modo, sin recargarla.
    await page.setViewportSize({ width: 1920, height: 1080 });
    // Leyendo (la página se abre así), la página compuesta ya es la vista previa; editando, se pide.
    const verPrevia = page.locator("#ver-vista-previa");
    if ((await verPrevia.isVisible()) && (await verPrevia.getAttribute("aria-pressed")) !== "true")
      await verPrevia.click();
    const marco = page.frameLocator("#vista-previa iframe");
    await expect(marco.locator("body")).not.toBeEmpty({ timeout: 30_000 });
    const colores = async () => {
      const pagina = await page.evaluate(() => {
        const c = getComputedStyle(document.body);
        return [c.backgroundColor, c.color];
      });
      const suyo = await marco
        .locator("body")
        .evaluate((b) => [getComputedStyle(b).backgroundColor, getComputedStyle(b).color]);
      return { pagina, suyo };
    };
    const antes = await colores();
    expect(antes.suyo).toEqual(antes.pagina);
    // El modo, en el menú del icono del tema (la columna izquierda: columna-izquierda.ts).
    await page.locator("#tema-boton").click({ timeout: 5000 });
    await page.locator("#mae-mode-toggle").click({ timeout: 5000 });
    await expect.poll(async () => (await colores()).suyo).not.toEqual(antes.suyo);
    const despues = await colores();
    expect(despues.suyo).toEqual(despues.pagina);
  } finally {
    await desvincular(d, cuenta);
  }
});

test("sin vincular, el editor termina con su mensaje (403 identity_not_bound), sin reconectar", async ({
  page,
}) => {
  const d = elDemonio();
  await desvincular(d, await cuentaLector("usuario1"));
  await entrar(page, "usuario1");
  await page.goto(editorDe(PAGINAS_LECTOR.portada.id));
  await expect(page.locator("#sesion")).toHaveAttribute("data-estado", "dentro");
  // El ticket de /_/ws/ticket lo rechaza el demonio, y el servidor pasa su negativa: reconectar no lo
  // arregla, y el editor termina.
  await expect(page.locator("#estado")).toHaveText(
    `${TEXTO_CONEXION.bloqueado}: ${String(NEGATIVAS_TERMINALES["identity_not_bound"])} (/ws/ticket: 403 identity_not_bound)`,
    { timeout: 30_000 },
  );
});

test("usuario3, vinculada pero fuera del grupo del demonio: el editor termina con su mensaje (403 group_required)", async ({
  page,
}) => {
  const d = elDemonio();
  const cuenta = await cuentaLector("usuario3");
  await vincular(d, cuenta, d.lectora);
  try {
    await entrar(page, "usuario3");
    await page.goto(editorDe(PAGINAS_LECTOR.portada.id));
    await expect(page.locator("#estado")).toHaveText(
      `${TEXTO_CONEXION.bloqueado}: ${String(NEGATIVAS_TERMINALES["group_required"])} (/ws/ticket: 403 group_required)`,
      { timeout: 30_000 },
    );
    // Y mis KB por /_/kb/query, también: la puerta del demonio está en cada ruta.
    await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/?editor=usuario3`);
    await expect(page.locator("#mis-kbs")).toHaveAttribute("data-error", /group_required/, {
      timeout: 30_000,
    });
  } finally {
    await desvincular(d, cuenta);
  }
});

// ADR-0023, paso 2: con el editor, una navegación a la portada o a una página de una KB de la persona
// (aquí sin la revisión) va a la app, y sus etiquetas también (enmienda de ADR-0023 del 28/12); lo que no
// navega sigue en el sitio; y quien no
// pasa la puerta de grupo no va a la app (el demonio le niega también kb/query.my_kbs).
test("ADR-0023, paso 2: navegando, una página, la portada y las etiquetas de una KB de usuario1 van a la app; un programa, al sitio; usuario3, fuera del grupo, a la 404", async ({
  browser,
}) => {
  const d = elDemonio();
  const { portada, otra } = PAGINAS_LECTOR;
  const lector = (id: string) => `${ORIGEN}/kb/${KB_LECTOR}/${encodeURIComponent(id)}`;
  const editora = d.editora;
  if (editora === undefined) throw new Error("el demonio no tiene huella editora");
  const usuario1 = await cuentaLector("usuario1");
  const usuario3 = await cuentaLector("usuario3");
  await vincular(d, usuario1, editora);
  const ctxA = await browser.newContext({ ignoreHTTPSErrors: true });
  const ctxC = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const page = await ctxA.newPage();
    await entrar(page, "usuario1");
    await page.goto(lector(otra.id));
    await expect(page).toHaveURL(
      `${ORIGEN}/_/editor/${KB_LECTOR}/nodo/${encodeURIComponent(otra.id)}`,
    );
    await expect(page.locator("#titulo")).toHaveValue(otra.titulo, { timeout: 30_000 });
    await page.goto(`${ORIGEN}/kb/${KB_LECTOR}/`);
    await expect(page).toHaveURL(`${ORIGEN}/_/editor/${KB_LECTOR}/`);
    // Un programa (sin Sec-Fetch-Mode: navigate): la página del sitio, como antes.
    const r = await ctxA.request.get(lector(portada.id), { maxRedirects: 0 });
    expect(r.status()).toBe(200);
    expect(await r.text()).toContain(portada.titulo);
    // Las etiquetas, navegando, también a la app (ADR-0023, enmienda del 28/12): /tags, a su índice.
    await page.goto(`${ORIGEN}/kb/${KB_LECTOR}/tags`);
    await expect(page).toHaveURL(`${ORIGEN}/_/editor/${KB_LECTOR}/`);
    // Lo que no navega sigue recibiendo la página de etiquetas del sitio.
    const rt = await ctxA.request.get(`${ORIGEN}/kb/${KB_LECTOR}/tags`, { maxRedirects: 0 });
    expect(rt.status()).toBe(200);

    // Usuario 3, con la misma clave (de la KB), pero fuera del grupo del demonio: sin la puerta, iría a la app.
    await desvincular(d, usuario1);
    await vincular(d, usuario3, editora);
    const pc = await ctxC.newPage();
    await entrar(pc, "usuario3");
    const rc = await pc.goto(lector(otra.id));
    expect(rc?.status()).toBe(404);
    await expect(pc).toHaveURL(lector(otra.id));
  } finally {
    await ctxA.close();
    await ctxC.close();
    await desvincular(d, usuario1);
    await desvincular(d, usuario3);
  }
});

test("usuario1, vinculada a una editora, sube un PDF por el servidor y lo baja: los mismos bytes, como descarga que no se guarda; uno que no hay, 404 blob_missing", async ({
  page,
}) => {
  const d = elDemonio();
  const editora = d.editora;
  if (editora === undefined) throw new Error("el demonio no arrancó con el editor");
  const cuenta = await cuentaLector("usuario1");
  await vincular(d, cuenta, editora);
  try {
    await entrar(page, "usuario1");
    await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/?editor=usuario1`);
    const r = await page.evaluate(async (kb) => {
      const bytes = new TextEncoder().encode("%PDF-1.7\n% una prueba de mae-web\n%%EOF\n");
      const h = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      const hex = [...h].map((x) => x.toString(16).padStart(2, "0")).join("");
      const sube = await fetch(`/_/kb/${kb}/blobs`, {
        method: "POST",
        headers: {
          "Content-Type": "application/pdf",
          "Content-Digest": `sha-256=:${btoa(String.fromCharCode(...h))}:`,
          "X-Mae-Web": "1",
        },
        body: bytes,
      });
      const subidaTexto = await sube.text();
      const baja = await fetch(`/_/kb/${kb}/blobs/${hex}`, { headers: { "X-Mae-Web": "1" } });
      const recibidos = new Uint8Array(await baja.arrayBuffer());
      const cabeza = await fetch(`/_/kb/${kb}/blobs/${hex}`, {
        method: "HEAD",
        headers: { "X-Mae-Web": "1" },
      });
      const otra = await fetch(`/_/kb/${kb}/blobs/${"0".repeat(64)}`, {
        headers: { "X-Mae-Web": "1" },
      });
      const sinCabecera = await fetch(`/_/kb/${kb}/blobs/${hex}`);
      return {
        sube: sube.status,
        subidaTexto,
        hex,
        baja: baja.status,
        tipo: baja.headers.get("content-type"),
        disposicion: baja.headers.get("content-disposition"),
        cache: baja.headers.get("cache-control"),
        iguales: recibidos.length === bytes.length && recibidos.every((x, i) => x === bytes[i]),
        cabeza: cabeza.status,
        largoCabeza: cabeza.headers.get("content-length"),
        otra: otra.status,
        otraCuerpo: await otra.text(),
        sinCabecera: sinCabecera.status,
      };
    }, KB_LECTOR);
    expect(r.sube, r.subidaTexto).toBe(200);
    expect(JSON.parse(r.subidaTexto)).toMatchObject({ sha256: r.hex });
    expect(r.baja).toBe(200);
    expect(r.tipo).toBe("application/pdf");
    expect(r.disposicion).toBe(`attachment; filename="${r.hex}.pdf"`);
    expect(r.cache).toBe("private, no-store");
    expect(r.iguales).toBe(true);
    expect(r.cabeza).toBe(200);
    expect(r.largoCabeza).toBe(String("%PDF-1.7\n% una prueba de mae-web\n%%EOF\n".length));
    expect(r.otra).toBe(404);
    expect(r.otraCuerpo).toContain("blob_missing");
    // Sin X-Mae-Web (un enlace suelto): no descarga.
    expect(r.sinCabecera).toBe(403);
  } finally {
    await desvincular(d, cuenta);
  }
});
