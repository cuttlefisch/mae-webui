// SPDX-License-Identifier: GPL-3.0-or-later
// Una política de revisión con dos actos:
// «revisa» y «aprueba», por personas distintas; quien es autor de la revisión se frena, y puede seguir
// con un motivo que queda en el registro (ADR-113; sin forbid_self_approval); la aprobación es el acto
// (approval_record: act, sin PDF firmado) y nombra el PDF de la revisión por su huella
// (approval_requires_rendered_pdf); aprobar no pone en vigor: «Put into force» es su propio acto, de
// quien aprueba (in_force_on_approval: false); cada acto, con el segundo factor reciente
// (approval_requires_mfa); los códigos, con el prefijo PRAC. Contra el demonio de verdad.
//
// - La autora atestiguada (`kb seed --author`) es una huella sin cuenta: ni usuario1 ni dora son autoras,
//   así que ninguna se frena por serlo (eso lo prueba oidc-autora-no-aprueba).
// - usuario1 pide; eva revisa (en el grupo de quienes revisan, GRUPO_APLICACION); dora aprueba (la única
//   de GRUPO_APROBADORES). Las tres, personas (`binding set-kind`). Quien pide cuenta para MAE como
//   autora de la revisión (daemon/src/review/acts.rs, author_verdict: «The requester is an author»):
//   con el interruptor, ni revisa ni aprueba.
// - La historia de la solicitud (kb/review.events): solo la lee el propietario, que es el demonio; desde
//   mae-web, nadie (role_forbidden).
// - Una persona, un acto (regla de MAE): si dora revisa, no puede aprobar la misma revisión.
import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { origenLector } from "../../../desarrollo/bff.ts";
import { cuentaLector, desvincular, vincular } from "../../../desarrollo/demonio-lector.ts";
import { REVISION_TEXT } from "../../../src/editor/textos-revision.ts";
import { montarEntornoServidor, type EntornoServidor } from "./entorno-servidor.ts";
import { entrarComo } from "./flujos/sesion.ts";
import { abrirGrupo, conRegistroDeGrupos, vigilarGrupos } from "./grupos-plegados.ts";
import {
  akShell,
  GRUPO_APLICACION,
  GRUPO_APROBADORES,
  puertoAuthentik,
} from "../../../desarrollo/authentik.ts";

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });

/** En inglés, el idioma por omisión de la interfaz. */
const T = REVISION_TEXT.en;
const ORIGEN = origenLector();
const KB = "practica-ensayo";
const NODO = "procedimiento-de-practica";
const TITULO = "Procedimiento de ejemplo";
const NODO_C3 = "procedimiento-una-persona";
/** El caso de siempre: quien pide, quien revisa y quien aprueba, tres personas. */
const NODO_A = "procedimiento-ordinario";
const TITULO_A = "Procedimiento ordinario";
/** (d) y (e): pide dora, que está en las dos listas (revisa y aprueba), como quien escribe y aprueba. */
const NODO_D = "procedimiento-de-dora-uno";
const TITULO_D = "Procedimiento de dora, uno";
const NODO_E = "procedimiento-de-dora-dos";
const TITULO_E = "Procedimiento de dora, dos";
/** Las solicitudes de cada página, para la exportación. */
const solicitudes: Record<string, string> = {};
const TITULO_C3 = "Procedimiento de una persona";
const huella = () => `SHA256:${randomBytes(32).toString("base64").replace(/=+$/, "")}`;
/** La autora: una huella sin cuenta. */
const AUTORA = huella();
const PIDE = huella();
const REVISORA = huella();
const APROBADORA = huella();

const pdf = (que: string) =>
  Buffer.from(`%PDF-1.7\n% PRACTICA: ${que}\n1 0 obj << >> endobj\n%%EOF\n`, "utf8");
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

const pagina = (id: string, titulo: string) =>
  `:PROPERTIES:\n:ID: ${id}\n:END:\n#+title: ${titulo}\n\nEl texto.\n`;

let entorno: EntornoServidor | undefined;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  entorno = await montarEntornoServidor({
    origen: ORIGEN,
    topeSesionS: 600,
    segundoFactor: true,
    editoras: [AUTORA, PIDE, REVISORA, APROBADORA],
    kbs: [
      {
        kb: KB,
        papel: "editor",
        autor: AUTORA,
        paginas: {
          [`${NODO}.org`]: pagina(NODO, TITULO),
          [`${NODO_A}.org`]: pagina(NODO_A, TITULO_A),
          [`${NODO_D}.org`]: pagina(NODO_D, TITULO_D),
          [`${NODO_E}.org`]: pagina(NODO_E, TITULO_E),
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
      // Solo grupos: en una KB de una organización MAE no admite una persona por su huella
      // («approvers names directory groups only»).
      approvers: [{ group: GRUPO_APROBADORES }],
      approval_requires_rendered_pdf: true,
      approval_record: "act",
      in_force_on_approval: false,
      approval_requires_mfa: true,
      code_prefixes: ["PRAC"],
      reason: "La política de revisión de la prueba.",
    }),
  ]);
});
test.afterAll(async () => {
  // Tres desvinculaciones y cerrar el entorno: más que los 30 s de un gancho, con esta prueba entera.
  test.setTimeout(120_000);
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

/** usuario1 pide la revisión de `nodo` y adjunta el PDF de la revisión (`renderizado`); da el id de la solicitud. */
async function pedir(usuario1: Page, nodo: string, renderizado: Buffer): Promise<string> {
  // Las que ya hay (otra prueba puede dejar la suya sin terminar: «una persona, un acto»): la nueva
  // es la que no estaba.
  const ids = () =>
    usuario1
      .locator("article[data-solicitud]")
      .evaluateAll((as) => as.map((a) => a.getAttribute("data-solicitud") ?? ""));
  await usuario1.goto(revisiones);
  // La lista ya leída (revision-vista.ts pone data-listo en #revision al acabar la primera página).
  await expect(usuario1.locator("#revision[data-listo]")).toBeAttached({ timeout: 30_000 });
  const antes = new Set(await ids());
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
  let id = "";
  await expect
    .poll(
      async () => {
        id = (await ids()).find((x) => x !== "" && !antes.has(x)) ?? "";
        return id;
      },
      { timeout: 30_000 },
    )
    .not.toBe("");
  const art = usuario1.locator(`article[data-solicitud="${id}"]`);
  const AA = T.page.attachmentActions;
  const hecho = conCualquiera((a, x) => T.page.done(`${a} ${x}`), AA.pdf_revision);
  await art.getByRole("button", { name: conCualquiera(T.page.on, AA.pdf_revision) }).click();
  await usuario1
    .getByLabel(T.page.attachmentKinds.rendered_pdf, { exact: true })
    .setInputFiles({ name: "revision.pdf", mimeType: "application/pdf", buffer: renderizado });
  await usuario1
    .getByRole("button", { name: conCualquiera(T.page.confirm, AA.pdf_revision) })
    .click();
  await expect(usuario1.locator("#revision-estado")).toHaveText(hecho, { timeout: 30_000 });
  return id;
}

test("(a) el caso de siempre: usuario1 pide con el PDF, eva revisa, dora aprueba por su huella y, aparte, lo pone en vigor; la historia, solo del propietario", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const usuario1 = await persona(browser, "usuario1");
  const eva = await persona(browser, "eva");
  const dora = await persona(browser, "dora");
  const A = T.page.actions;
  const hecho = (accion: string) => conCualquiera((a, x) => T.page.done(`${a} ${x}`), accion);
  let solicitud = "";

  const RENDERIZADO = pdf("el PDF de la revision");
  await test.step("usuario1 pide la revisión y adjunta el PDF de la revisión", async () => {
    solicitud = await pedir(usuario1, NODO_A, RENDERIZADO);
    solicitudes[NODO_A] = solicitud;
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

  await test.step("dora aprueba, nombrando el PDF de la revisión por su huella: aún no en vigor", async () => {
    await dora.goto(revisiones);
    await dora.getByRole("button", { name: conCualquiera(T.page.on, A.aprobar) }).click({
      timeout: 30_000,
    });
    await expect(dora.locator(".aprobacion-pdf")).toHaveAttribute("title", sha256(RENDERIZADO));
    await dora.getByRole("button", { name: conCualquiera(T.page.confirm, A.aprobar) }).click();
    await expect(dora.locator("#revision-estado")).toHaveText(hecho(A.aprobar), {
      timeout: 30_000,
    });
    // Aprobada no es en vigor (in_force_on_approval: false): la lista maestra aún no la tiene.
    await usuario1.goto(revisiones);
    await expect(usuario1.locator("article[data-solicitud]")).not.toHaveCount(0, {
      timeout: 30_000,
    });
    await expect(usuario1.locator("#en-vigor tbody tr").filter({ hasText: TITULO_A })).toHaveCount(
      0,
    );
  });

  await test.step("dora la pone en vigor, en su propio acto: en la lista maestra", async () => {
    await dora.goto(revisiones);
    await dora.getByRole("button", { name: conCualquiera(T.page.on, A.publicar) }).click({
      timeout: 30_000,
    });
    await dora.getByRole("button", { name: conCualquiera(T.page.confirm, A.publicar) }).click();
    await expect(dora.locator("#revision-estado")).toHaveText(hecho(A.publicar), {
      timeout: 30_000,
    });
    await usuario1.goto(revisiones);
    const filas = usuario1.locator("#en-vigor tbody tr");
    await expect(filas.filter({ hasText: TITULO_A })).toHaveCount(1, { timeout: 30_000 });
    await expect(filas.filter({ hasText: TITULO_A }).first()).toContainText(T.conditions.en_vigor);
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

test("(b) la autora sigue con un motivo: usuario1 pide y revisa ella misma; se frena, sin motivo no sigue, con él sí y queda en el registro; (c) no aprueba también; dora aprueba y lo pone en vigor", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const usuario1 = await persona(browser, "usuario1");
  const dora = await persona(browser, "dora");
  const A = T.page.actions;
  const hecho = (accion: string) => conCualquiera((a, x) => T.page.done(`${a} ${x}`), accion);
  const RENDERIZADO = pdf("el PDF de la revision de la autora");
  const solicitud = await pedir(usuario1, NODO, RENDERIZADO);
  solicitudes[NODO] = solicitud;
  const art = usuario1.locator(`article[data-solicitud="${solicitud}"]`);

  await test.step("usuario1, que pidió (autora de la revisión), se frena: se dice, y puede seguir con un motivo", async () => {
    await art.getByRole("button", { name: conCualquiera(T.page.on, A.revisado) }).click();
    await art.getByRole("button", { name: conCualquiera(T.page.confirm, A.revisado) }).click();
    await expect(art.locator(".aviso-bloqueo").first()).toBeVisible({ timeout: 30_000 });
    const igual = art.getByRole("button", { name: conCualquiera(T.page.anyway, A.revisado) });
    // Sin motivo, o solo con blancos, no sigue (y MAE lo negaría igual: override_reason, required_text).
    await expect(igual).toBeDisabled();
    await art.locator(`#excepcion-${solicitud}`).fill("   ");
    await expect(igual).toBeDisabled();
    await art
      .locator(`#excepcion-${solicitud}`)
      .fill("Soy la única que conoce este procedimiento.");
    await expect(igual).toBeEnabled();
    await igual.click();
    await expect(usuario1.locator("#revision-estado")).toHaveText(hecho(A.revisado), {
      timeout: 30_000,
    });
  });

  await test.step("(c) usuario1, que ya revisó con su motivo, no aprueba también: not_approver", async () => {
    // Con estas listas (solo grupos; quien aprueba, GRUPO_APROBADORES, donde usuario1 no
    // está), lo que la frena es la lista; a quien está en las dos, «una persona, un acto» (la
    // prueba de dora, abajo). Ninguna de las dos se salta con un motivo.
    await usuario1.goto(revisiones);
    const suya = usuario1.locator(`article[data-solicitud="${solicitud}"]`);
    await suya.getByRole("button", { name: conCualquiera(T.page.on, A.aprobar) }).click({
      timeout: 30_000,
    });
    await suya.getByRole("button", { name: conCualquiera(T.page.confirm, A.aprobar) }).click();
    await expect(suya.locator("p.solicitud-error")).toContainText("not_approver", {
      timeout: 30_000,
    });
    await expect(
      suya.getByRole("button", { name: conCualquiera(T.page.anyway, A.aprobar) }),
    ).toHaveCount(0);
    await expect(usuario1.locator("#en-vigor tbody tr").filter({ hasText: TITULO })).toHaveCount(0);
  });

  await test.step("dora aprueba por su huella y lo pone en vigor", async () => {
    await dora.goto(revisiones);
    const suya = dora.locator(`article[data-solicitud="${solicitud}"]`);
    await suya.getByRole("button", { name: conCualquiera(T.page.on, A.aprobar) }).click({
      timeout: 30_000,
    });
    await expect(suya.locator(".aprobacion-pdf")).toHaveAttribute("title", sha256(RENDERIZADO));
    await suya.getByRole("button", { name: conCualquiera(T.page.confirm, A.aprobar) }).click();
    await expect(dora.locator("#revision-estado")).toHaveText(hecho(A.aprobar), {
      timeout: 30_000,
    });
    await dora.goto(revisiones);
    await dora
      .locator(`article[data-solicitud="${solicitud}"]`)
      .getByRole("button", { name: conCualquiera(T.page.on, A.publicar) })
      .click({ timeout: 30_000 });
    await dora.getByRole("button", { name: conCualquiera(T.page.confirm, A.publicar) }).click();
    await expect(dora.locator("#revision-estado")).toHaveText(hecho(A.publicar), {
      timeout: 30_000,
    });
    await usuario1.goto(revisiones);
    const filas = usuario1.locator("#en-vigor tbody tr").filter({ hasText: TITULO });
    await expect(filas).toHaveCount(1, { timeout: 30_000 });
  });
});

test("una persona, un acto: si dora revisa, no aprueba la misma revisión", async ({ browser }) => {
  test.setTimeout(300_000);
  const usuario1 = await persona(browser, "usuario1");
  const dora = await persona(browser, "dora");
  const A = T.page.actions;
  const hecho = (accion: string) => conCualquiera((a, x) => T.page.done(`${a} ${x}`), accion);

  const solicitud = await pedir(usuario1, NODO_C3, pdf("el PDF de una persona"));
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

/** `quien` hace `accion` sobre `solicitud`, frenada por ser autora, siguiendo con `motivo`; da el error, si lo hay. */
async function conMotivo(
  quien: Page,
  solicitud: string,
  accion: string,
  motivo: string,
): Promise<void> {
  await quien.goto(revisiones);
  const art = quien.locator(`article[data-solicitud="${solicitud}"]`);
  await art
    .getByRole("button", { name: conCualquiera(T.page.on, accion) })
    .click({ timeout: 30_000 });
  await art.getByRole("button", { name: conCualquiera(T.page.confirm, accion) }).click();
  const igual = art.getByRole("button", { name: conCualquiera(T.page.anyway, accion) });
  await expect(igual).toBeVisible({ timeout: 30_000 });
  await expect(igual).toBeDisabled();
  await art.locator(`#excepcion-${solicitud}`).fill(motivo);
  await igual.click();
}

test("(d) dora, en las dos listas, pide y revisa con su motivo; después no aprueba: una persona, un acto (invalid_transition), sin «hacerlo igual»", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const dora = await persona(browser, "dora");
  const A = T.page.actions;
  const hecho = (accion: string) => conCualquiera((a, x) => T.page.done(`${a} ${x}`), accion);
  const solicitud = await pedir(dora, NODO_D, pdf("el PDF de dora, uno"));
  solicitudes[NODO_D] = solicitud;
  await conMotivo(dora, solicitud, A.revisado, "La reviso yo: la escribí con el equipo.");
  await expect(dora.locator("#revision-estado")).toHaveText(hecho(A.revisado), { timeout: 30_000 });
  // Aprobarla también: frenada por ser autora, sigue con un motivo, y MAE lo niega por ser el segundo
  // acto de la misma persona sobre la misma revisión. No se puede «hacer igual» otra vez.
  await conMotivo(dora, solicitud, A.aprobar, "Y también la apruebo.");
  const art = dora.locator(`article[data-solicitud="${solicitud}"]`);
  await expect(art.locator("p.solicitud-error")).toContainText("invalid_transition", {
    timeout: 30_000,
  });
  await expect(
    art.getByRole("button", { name: conCualquiera(T.page.anyway, A.aprobar) }),
  ).toHaveCount(0);
  await expect(dora.locator("#en-vigor tbody tr").filter({ hasText: TITULO_D })).toHaveCount(0);
});

test("(e) dora pide, eva revisa, dora aprueba la suya: frenada, sigue con su motivo, y queda dicho; ponerla en vigor, también con un motivo", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const dora = await persona(browser, "dora");
  const eva = await persona(browser, "eva");
  const A = T.page.actions;
  const hecho = (accion: string) => conCualquiera((a, x) => T.page.done(`${a} ${x}`), accion);
  const solicitud = await pedir(dora, NODO_E, pdf("el PDF de dora, dos"));
  solicitudes[NODO_E] = solicitud;
  await eva.goto(revisiones);
  const suya = eva.locator(`article[data-solicitud="${solicitud}"]`);
  await suya
    .getByRole("button", { name: conCualquiera(T.page.on, A.revisado) })
    .click({ timeout: 30_000 });
  await suya.getByRole("button", { name: conCualquiera(T.page.confirm, A.revisado) }).click();
  await expect(eva.locator("#revision-estado")).toHaveText(hecho(A.revisado), { timeout: 30_000 });
  // Aprobar la suya: el freno de autora, y sigue solo con un motivo (sin él, el botón no se activa).
  await conMotivo(dora, solicitud, A.aprobar, "Soy la única que aprueba en esta área.");
  await expect(dora.locator("#revision-estado")).toHaveText(hecho(A.aprobar), { timeout: 30_000 });
  await expect(dora.locator("#en-vigor tbody tr").filter({ hasText: TITULO_E })).toHaveCount(0);
  // Ponerla en vigor: MAE vuelve a frenar a quien es autora (author_gate en enter_into_force; ahí no
  // hay «una persona, un acto»): sigue con otro motivo, que también queda en el registro.
  await conMotivo(
    dora,
    solicitud,
    A.publicar,
    "La pongo en vigor yo: no hay otra persona que apruebe.",
  );
  await expect(dora.locator("#revision-estado")).toHaveText(hecho(A.publicar), { timeout: 30_000 });
  await dora.goto(revisiones);
  await expect(dora.locator("#en-vigor tbody tr").filter({ hasText: TITULO_E })).toHaveCount(1, {
    timeout: 30_000,
  });
});

// El operador exporta la cadena de la KB y su tabla de
// vinculaciones; el lector de scripts/ lo lee sin conexión. Con MAE_WEB_EXPORTAR_REVISION (un
// directorio), se dejan ahí: son los datos de prueba de ese lector, del demonio de verdad. Va la última.
test("el operador exporta la cadena de la revisión y la tabla de vinculaciones", async () => {
  const destino = process.env["MAE_WEB_EXPORTAR_REVISION"] ?? "";
  test.skip(destino === "", "sin MAE_WEB_EXPORTAR_REVISION");
  if (entorno === undefined) throw new Error("el demonio no arrancó");
  const d = entorno.demonio;
  const exportado = await d.cli(["kb", "review", "export", "--kb-id", KB]);
  expect(exportado.split("\n")[0]).toContain('"type":"header"');
  mkdirSync(destino, { recursive: true });
  writeFileSync(join(destino, "export.jsonl"), exportado, { mode: 0o600 });
  writeFileSync(join(destino, "vinculaciones.tsv"), await d.cli(["binding", "list"]), {
    mode: 0o600,
  });
  // Los nombres, del proveedor de pruebas, con el script (scripts/nombres-idp.py), nunca a mano: un
  // token de la API de vida corta, solo para esto, que va al script por la entrada estándar y se borra.
  const ID_TOKEN = "mae-web-nombres-practica";
  const clave = /clave=([A-Za-z0-9]+)/.exec(
    await akShell(
      [
        "from datetime import timedelta",
        "from django.utils import timezone",
        "from authentik.core.models import Token, TokenIntents, User",
        `Token.objects.filter(identifier='${ID_TOKEN}').delete()`,
        `t = Token.objects.create(identifier='${ID_TOKEN}', intent=TokenIntents.INTENT_API, user=User.objects.get(username='akadmin'), expiring=True, expires=timezone.now() + timedelta(minutes=10))`,
        "print('clave=' + t.key)",
        "",
      ].join("\n"),
    ),
  )?.[1];
  if (clave === undefined) throw new Error("ak shell no dio el token");
  try {
    const r = spawnSync(
      "python3",
      [
        "-I",
        "scripts/nombres-idp.py",
        "--url",
        `http://localhost:${String(puertoAuthentik())}`,
        "--ruta",
        "mae-web-pruebas",
        "--salida",
        join(destino, "nombres.tsv"),
      ],
      { input: `${clave}\n`, encoding: "utf8" },
    );
    expect(r.status, r.stderr).toBe(0);
  } finally {
    await akShell(
      [
        "from authentik.core.models import Token",
        `Token.objects.filter(identifier='${ID_TOKEN}').delete()`,
        "",
      ].join("\n"),
    );
  }
  writeFileSync(
    join(destino, "solicitudes.tsv"),
    Object.entries(solicitudes)
      .map(([nodo, id]) => `${nodo}\t${id}\n`)
      .join(""),
    { mode: 0o600 },
  );
});
