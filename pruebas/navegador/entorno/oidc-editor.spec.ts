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
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { Usuario } from "../../../desarrollo/authentik.ts";
import { origenLector } from "../../../desarrollo/bff.ts";
import {
  arrancarDemonioLector,
  cuentaLector,
  desvincular,
  filas,
  KB_LECTOR,
  PAGINAS_LECTOR,
  vincular,
  type DemonioLector,
} from "../../../desarrollo/demonio-lector.ts";
import { RAIZ } from "../../../desarrollo/entorno.ts";
import { NEGATIVAS_TERMINALES } from "../../../src/editor/transporte-c.ts";
import { AUTHENTIK, irAEntrar, rellenarEntrada } from "./oidc-comun.ts";

test.describe.configure({ mode: "serial", timeout: 240_000 });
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
let demonio: DemonioLector | undefined;
let servidor: ChildProcess | undefined;
function elDemonio(): DemonioLector {
  if (demonio === undefined) throw new Error("el demonio no arrancó");
  return demonio;
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  // La construcción del editor, como la sirve el servidor.
  execFileSync("npx", ["--no-install", "vite", "build", "--logLevel", "warn"], {
    cwd: RAIZ,
    // Sin las del OIDC del propio editor (las pone scripts/entorno.sh con MAE_WEB_OIDC=1 para Vite):
    // la del servidor no va con ellas.
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([k]) => !k.startsWith("MAE_WEB_OIDC_")),
      ),
      MAE_WEB_IDENTIDAD: "servidor",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  demonio = await arrancarDemonioLector({ editor: { origen: ORIGEN, topeSesionS: TOPE_S } });
  servidor = spawn(process.execPath, ["desarrollo/bff.ts", "--editor"], {
    cwd: RAIZ,
    env: { ...process.env, NODE_EXTRA_CA_CERTS: demonio.ca },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const h = servidor;
  await new Promise<void>((bien, mal) => {
    h.once("exit", (c) => {
      mal(new Error(`el servidor salió (${String(c)})`));
    });
    if (!h.stdout) {
      mal(new Error("sin salida del servidor"));
      return;
    }
    createInterface({ input: h.stdout }).on("line", (l) => {
      if (l.startsWith("editor: ")) bien();
    });
  });
});
test.afterAll(async () => {
  const h = servidor;
  if (h && h.exitCode === null) {
    await new Promise<void>((bien) => {
      h.once("exit", () => {
        bien();
      });
      h.kill("SIGTERM");
    });
  }
  await demonio?.cerrar();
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
    // El favicon que Firefox pide solo (no es de la página; /_/ y el lector no tienen) no cuenta.
    if (
      /Content Security Policy|Content-Security-Policy|CSP/i.test(m.text()) &&
      !/favicon\.ico/.test(m.text())
    )
      csp.push(m.text());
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

test("sin sesión, el enlace de un nodo del editor lleva a authentik y, al entrar, vuelve a él en la misma pestaña", async ({
  page,
  context,
}) => {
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

test("usuario1 vincula una clave generada en el navegador por prueba de posesión; vinculada a una editora, el editor edita por /ws y el lector lo ve; pasa del tope renovando con ticket", async ({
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
    await entrar(page, "usuario1");
    await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/clave?editor=usuario1`);
    const estado = page.getByRole("status");
    await boton(page, "Generar la clave").click();
    await expect(estado).toContainText("Clave generada");
    const huella = (await page.locator("#clave-huella").textContent()) ?? "";
    expect(huella).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
    await boton(page, "Vincular a mi cuenta").click();
    await expect(estado).toContainText("Clave vinculada", { timeout: 30_000 });
    expect(
      (await filas(d))
        .filter((f) => f.issuer === cuenta.iss && f.subject === cuenta.sub)
        .map((f) => [f.fingerprint, f.bound_by]),
    ).toEqual([[huella, "proof"]]);

    // Para editar, la cuenta, vinculada a una huella editora de la KB (con el demonio en marcha, la CLI
    // no puede dar de alta miembros: la editora se dio de alta al arrancar). El editor, con la misma
    // sesión, entra por /ws como esa huella.
    const editora = d.editora;
    if (editora === undefined) throw new Error("el demonio no tiene huella editora");
    await vincular(d, cuenta, editora);
    const editor = await context.newPage();
    const cspEditor: string[] = [];
    editor.on("console", (m) => {
      if (
        /Content Security Policy|Content-Security-Policy|CSP|Trusted ?Type/i.test(m.text()) &&
        !/favicon\.ico/.test(m.text())
      )
        cspEditor.push(m.text());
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
    }
    await editor.close();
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
    `bloqueado: ${String(NEGATIVAS_TERMINALES["identity_not_bound"])} (/ws/ticket: 403 identity_not_bound)`,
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
      `bloqueado: ${String(NEGATIVAS_TERMINALES["group_required"])} (/ws/ticket: 403 group_required)`,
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
