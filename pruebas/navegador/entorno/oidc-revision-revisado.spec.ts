// SPDX-License-Identifier: GPL-3.0-or-later
// «Revisado» en una KB que lo pide: la página de las revisiones lee la política de la KB y ofrece el
// acto. Antes, la app la montaba sin la política y nadie podía revisar desde mae-web. Contra el
// demonio de verdad, con una política de dos actos:
// revisa y aprueba, aprobar pone en vigor, sin PDF (approval_record: act).
//
// - La autora atestiguada (`kb seed --author`) es una huella sin cuenta.
// - usuario1 pide; eva revisa (en el grupo de quienes revisan, GRUPO_APLICACION); dora aprueba (la única
//   de GRUPO_APROBADORES). Las tres, personas (`binding set-kind`).
// - La historia de la solicitud (kb/review.events): solo la lee el propietario, que es el demonio; desde
//   mae-web, nadie (role_forbidden).
// - Una persona, un acto (regla de MAE): si dora revisa, no puede aprobar la misma revisión.
import { randomBytes } from "node:crypto";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { origenLector } from "../../../desarrollo/bff.ts";
import { cuentaLector, desvincular, vincular } from "../../../desarrollo/demonio-lector.ts";
import { REVISION_TEXT } from "../../../src/editor/textos-revision.ts";
import { montarEntornoServidor, type EntornoServidor } from "./entorno-servidor.ts";
import { entrarComo } from "./flujos/sesion.ts";
import { abrirGrupo, conRegistroDeGrupos, vigilarGrupos } from "./grupos-plegados.ts";
import { GRUPO_APLICACION, GRUPO_APROBADORES } from "../../../desarrollo/authentik.ts";

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });

/** En inglés, el idioma por omisión de la interfaz. */
const T = REVISION_TEXT.en;
const ORIGEN = origenLector();
const KB = "revisado-ensayo";
const NODO = "procedimiento-de-practica";
const TITULO = "Procedimiento de ejemplo";
const NODO_C3 = "procedimiento-una-persona";
const TITULO_C3 = "Procedimiento de una persona";
const huella = () => `SHA256:${randomBytes(32).toString("base64").replace(/=+$/, "")}`;
/** La autora: una huella sin cuenta. */
const AUTORA = huella();
const PIDE = huella();
const REVISORA = huella();
const APROBADORA = huella();

const pagina = (id: string, titulo: string) =>
  `:PROPERTIES:\n:ID: ${id}\n:END:\n#+title: ${titulo}\n\nEl texto.\n`;

let entorno: EntornoServidor | undefined;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  entorno = await montarEntornoServidor({
    origen: ORIGEN,
    topeSesionS: 600,
    editoras: [AUTORA, PIDE, REVISORA, APROBADORA],
    kbs: [
      {
        kb: KB,
        papel: "editor",
        autor: AUTORA,
        paginas: {
          [`${NODO}.org`]: pagina(NODO, TITULO),
          [`${NODO_C3}.org`]: pagina(NODO_C3, TITULO_C3),
        },
      },
    ],
  });
  const d = entorno.demonio;
  await vincular(d, await cuentaLector("usuario1"), PIDE);
  await vincular(d, await cuentaLector("eva"), REVISORA);
  await vincular(d, await cuentaLector("dora"), APROBADORA);
  for (const f of [PIDE, REVISORA, APROBADORA])
    await d.cli(["binding", "set-kind", "--fingerprint", f, "--kind", "person"]);
  await d.cli([
    "kb",
    "review",
    "set-policy",
    "--kb-id",
    KB,
    "--json",
    JSON.stringify({
      review_enabled: true,
      required_acts: ["reviewed", "approved"],
      reviewers: [{ group: GRUPO_APLICACION }],
      approvers: [{ group: GRUPO_APROBADORES }],
      approval_requires_rendered_pdf: false,
      approval_record: "act",
      in_force_on_approval: true,
      approval_requires_mfa: false,
      reason: "Ensayo de «Revisado».",
    }),
  ]);
});
test.afterAll(async () => {
  if (entorno) {
    await desvincular(entorno.demonio, await cuentaLector("usuario1"));
    await desvincular(entorno.demonio, await cuentaLector("eva"));
    await desvincular(entorno.demonio, await cuentaLector("dora"));
  }
  await entorno?.cerrar();
});

/** Una expresión que casa con el texto de `f(…, x)` para cualquier x (el código o el id de revisión). */
const conCualquiera = (f: (accion: string, x: string) => string, accion: string): RegExp => {
  const marca = "\u0000";
  const [antes = "", despues = ""] = f(accion, marca).split(marca);
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${esc(antes)}.+${esc(despues)}$`);
};

async function persona(browser: Browser, u: "usuario1" | "dora" | "eva"): Promise<Page> {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1366, height: 768 },
  });
  await vigilarGrupos(context);
  const page = await context.newPage();
  await entrarComo(page, context, u, ORIGEN);
  return page;
}

const revisiones = `${ORIGEN}/_/editor/${KB}/revisiones`;

/** usuario1 pide la revisión de `nodo`; devuelve el id de la solicitud. */
async function pedir(usuario1: Page, nodo: string): Promise<string> {
  await usuario1.goto(`${ORIGEN}/_/editor/${KB}/nodo/${nodo}`);
  await abrirGrupo(usuario1, "propiedades-pagina");
  const fila = usuario1.locator("#fila-revision");
  await conRegistroDeGrupos(usuario1, "pedir la revisión", () =>
    fila.getByRole("button", { name: T.request.button }).click({ timeout: 60_000 }),
  );
  await usuario1.locator("#motivo-pedir-revision").fill("La revisión de la prueba.");
  await usuario1.locator("#enviar-pedir-revision").click();
  await expect(fila.getByRole("status")).toHaveText(T.request.sent, { timeout: 30_000 });
  await usuario1.goto(revisiones);
  const art = usuario1.locator("article[data-solicitud]");
  await expect(art).toHaveCount(1, { timeout: 30_000 });
  const id = await art.getAttribute("data-solicitud");
  expect(id).toBeTruthy();
  return id ?? "";
}

test("usuario1 pide, eva revisa («Revisado», ofrecido por la política), dora aprueba; en vigor; la historia, solo del propietario", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const usuario1 = await persona(browser, "usuario1");
  const eva = await persona(browser, "eva");
  const dora = await persona(browser, "dora");
  const A = T.page.actions;
  const hecho = (accion: string) => conCualquiera((a, x) => T.page.done(`${a} ${x}`), accion);
  let solicitud = "";

  await test.step("usuario1 pide la revisión", async () => {
    solicitud = await pedir(usuario1, NODO);
  });

  await test.step("eva revisa: falta la aprobación", async () => {
    await eva.goto(revisiones);
    await eva.getByRole("button", { name: conCualquiera(T.page.on, A.revisado) }).click({
      timeout: 30_000,
    });
    await eva.getByRole("button", { name: conCualquiera(T.page.confirm, A.revisado) }).click();
    await expect(eva.locator("#revision-estado")).toHaveText(hecho(A.revisado), {
      timeout: 30_000,
    });
    await eva.goto(revisiones);
    await expect(eva.locator(`article[data-solicitud="${solicitud}"]`)).toHaveCount(1, {
      timeout: 30_000,
    });
  });

  await test.step("dora aprueba: en vigor, sin PDF", async () => {
    await dora.goto(revisiones);
    await dora.getByRole("button", { name: conCualquiera(T.page.on, A.aprobar) }).click({
      timeout: 30_000,
    });
    await dora.getByRole("button", { name: conCualquiera(T.page.confirm, A.aprobar) }).click();
    await expect(dora.locator("#revision-estado")).toHaveText(hecho(A.aprobar), {
      timeout: 30_000,
    });
    await usuario1.goto(revisiones);
    const filas = usuario1.locator("#en-vigor tbody tr");
    await expect(filas.filter({ hasText: TITULO })).toHaveCount(1, { timeout: 30_000 });
    await expect(filas.filter({ hasText: TITULO }).first()).toContainText(T.conditions.en_vigor);
  });

  await test.step("la historia de la solicitud: la cadena es solo del propietario (el demonio)", async () => {
    // kb/review.events nombra a las personas: MAE la da solo al propietario (y al auditor de ADR-117
    // D9, sin hacer), y la KB es del demonio. Así que nadie la lee hoy desde mae-web: la página
    // lo dice con el kind. Lo que sí ve cualquier miembro es la lista maestra (quién aprobó, arriba).
    await usuario1.locator("#historia-solicitud").fill(solicitud);
    await usuario1.locator('#historia-form button[type="submit"]').click();
    await expect(usuario1.locator("#historia-error")).toContainText("role_forbidden", {
      timeout: 30_000,
    });
    await expect(usuario1.locator("#historia tbody tr")).toHaveCount(0);
  });
});

test("una persona, un acto: si dora revisa, no aprueba la misma revisión", async ({ browser }) => {
  test.setTimeout(300_000);
  const usuario1 = await persona(browser, "usuario1");
  const dora = await persona(browser, "dora");
  const A = T.page.actions;
  const hecho = (accion: string) => conCualquiera((a, x) => T.page.done(`${a} ${x}`), accion);

  const solicitud = await pedir(usuario1, NODO_C3);
  await dora.goto(revisiones);
  const art = dora.locator(`article[data-solicitud="${solicitud}"]`);
  await art.getByRole("button", { name: conCualquiera(T.page.on, A.revisado) }).click({
    timeout: 30_000,
  });
  await art.getByRole("button", { name: conCualquiera(T.page.confirm, A.revisado) }).click();
  await expect(dora.locator("#revision-estado")).toHaveText(hecho(A.revisado), {
    timeout: 30_000,
  });
  await dora.goto(revisiones);
  await art.getByRole("button", { name: conCualquiera(T.page.on, A.aprobar) }).click({
    timeout: 30_000,
  });
  await art.getByRole("button", { name: conCualquiera(T.page.confirm, A.aprobar) }).click();
  await expect(art.locator("p.solicitud-error")).toContainText("invalid_transition", {
    timeout: 30_000,
  });
  // Y no entra en vigor.
  const filas = dora.locator("#en-vigor tbody tr").filter({ hasText: TITULO_C3 });
  await expect(filas).toHaveCount(0);
});
