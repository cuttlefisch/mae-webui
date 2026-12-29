// SPDX-License-Identifier: GPL-3.0-or-later
// El camino de la revisión de un documento hasta que entra en vigor, de punta a punta: el navegador, el
// servidor (/_/kb/review y /_/kb/<kb>/blobs, con el token de cada persona) y el demonio de verdad, con
// dos personas distintas: pedir, adjuntar el PDF de la revisión, aprobar y subir el firmado (en vigor).
//
// - usuario1 pide la revisión y adjunta el PDF de la revisión: la autora atestiguada de la página
//   (`kb seed --author`) y la que la pide; su clave es de un agente (como toda clave recién vinculada).
// - dora aprueba y sube el firmado: la única del grupo de quienes aprueban (GRUPO_APROBADORES). La KB
//   es del demonio, de una organización: su política nombra solo grupos del directorio, nunca a un
//   miembro por su clave (group_performer_required, ADR-113 enmienda 6 de MAE), y el demonio lee el
//   grupo del token de cada petición. Antes, el operador marca su clave como de una persona
//   (`binding set-kind`): solo una persona aprueba (agent_forbidden).
// - usuario1, con su clave de agente, no puede aprobar: agent_forbidden, con el texto de la página (antes que
//   no estar en la lista: MAE mira primero que sea una persona).
// - Al subir el firmado de la única revisión del conjunto, MAE lo pone en vigor (in_force_on_approval):
//   la página lo dice en su fila, la solicitud se cierra (deja la lista de pendientes; MAE #1198) y el
//   documento sale en la lista maestra (kb/review.in_force), en vigor.
//
// Las huellas son de usar y tirar: las personas actúan con su token (la vinculación), no firman nada
// con su clave. Los PDF, unos bytes con forma de PDF que dicen ENSAYO.
import { createHash, randomBytes } from "node:crypto";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { origenLector } from "../../../desarrollo/bff.ts";
import { GRUPO_APROBADORES } from "../../../desarrollo/authentik.ts";
import { cuentaLector, desvincular, vincular } from "../../../desarrollo/demonio-lector.ts";
import { REVISION_TEXT } from "../../../src/editor/textos-revision.ts";
import { montarEntornoServidor, type EntornoServidor } from "./entorno-servidor.ts";
import { entrarComo } from "./flujos/sesion.ts";
import {
  abrirGrupo,
  conRegistroDeGrupos,
  registroDeGrupos,
  vigilarGrupos,
} from "./grupos-plegados.ts";

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });

/** En inglés, el idioma por omisión de la interfaz. */
const T = REVISION_TEXT.en;
const ORIGEN = origenLector();
const KB = "revision-ensayo";
const NODO = "procedimiento-de-ensayo";
const TITULO = "Procedimiento de ensayo";
const huella = () => `SHA256:${randomBytes(32).toString("base64").replace(/=+$/, "")}`;
/** La de usuario1 (autora y quien pide) y la de dora (quien aprueba). */
const AUTORA = huella();
const APROBADORA = huella();

const pdf = (que: string) =>
  Buffer.from(`%PDF-1.7\n% ENSAYO: ${que}\n1 0 obj << >> endobj\n%%EOF\n`, "utf8");
const RENDERIZADO = pdf("el PDF de la revision");
const FIRMADO = pdf("el PDF firmado");
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

let entorno: EntornoServidor | undefined;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  entorno = await montarEntornoServidor({
    origen: ORIGEN,
    topeSesionS: 600,
    editoras: [AUTORA, APROBADORA],
    kbs: [
      {
        kb: KB,
        papel: "editor",
        autor: AUTORA,
        paginas: {
          [`${NODO}.org`]: `:PROPERTIES:\n:ID: ${NODO}\n:END:\n#+title: ${TITULO}\n\nEl texto del procedimiento de ensayo.\n`,
        },
      },
    ],
  });
  const d = entorno.demonio;
  await vincular(d, await cuentaLector("usuario1"), AUTORA);
  await vincular(d, await cuentaLector("dora"), APROBADORA);
  await d.cli(["binding", "set-kind", "--fingerprint", APROBADORA, "--kind", "person"]);
  await d.cli([
    "kb",
    "review",
    "set-policy",
    "--kb-id",
    KB,
    "--json",
    JSON.stringify({
      review_enabled: true,
      approvers: [{ group: GRUPO_APROBADORES }],
      approval_requires_rendered_pdf: true,
      approval_record: "signed_pdf",
      in_force_on_approval: true,
      approval_requires_mfa: false,
      // MAE lo pide al cambiar approval_record (queda en el registro de la revisión).
      reason: "Ensayo del camino de la revisión.",
    }),
  ]);
});
test.afterAll(async () => {
  if (entorno) {
    await desvincular(entorno.demonio, await cuentaLector("usuario1"));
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

async function persona(browser: Browser, u: "usuario1" | "dora"): Promise<Page> {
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

test("la revisión de punta a punta: usuario1 pide y adjunta, dora aprueba (persona) y sube el firmado; en vigor", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const usuario1 = await persona(browser, "usuario1");
  const dora = await persona(browser, "dora");
  const AA = T.page.attachmentActions;
  const A = T.page.actions;
  /** «Done: <acción> <lo que sea>.» */
  const hecho = (accion: string) => conCualquiera((a, x) => T.page.done(`${a} ${x}`), accion);

  await test.step("usuario1 pide la revisión de la página", async () => {
    await usuario1.goto(`${ORIGEN}/_/editor/${KB}/nodo/${NODO}`);
    // La fila está en «Propiedades» (cerrado al llegar), como la abriría una persona: se espera a que
    // acabe de abrirse (grupos-plegados.ts).
    await abrirGrupo(usuario1, "propiedades-pagina");
    // Lo que se apunta de los grupos sirve: si no, un fallo no diría nada.
    const registro = await registroDeGrupos(usuario1);
    expect(registro).toMatch(/wa-after-show propiedades-pagina/);
    expect(registro).toMatch(/antes del clic: cabecera/);
    expect(registro).toMatch(/click \(\d+,\d+\) en .* de propiedades-pagina/);
    const fila = usuario1.locator("#fila-revision");
    await conRegistroDeGrupos(usuario1, "pedir la revisión", () =>
      fila.getByRole("button", { name: T.request.button }).click({ timeout: 60_000 }),
    );
    await usuario1.locator("#motivo-pedir-revision").fill("Ensayo del camino de la revisión.");
    await usuario1.locator("#enviar-pedir-revision").click();
    await expect(fila.getByRole("status")).toHaveText(T.request.sent, { timeout: 30_000 });
  });

  await test.step("usuario1 adjunta el PDF de la revisión", async () => {
    await usuario1.goto(revisiones);
    await expect(usuario1.locator("article[data-solicitud]")).toHaveCount(1, { timeout: 30_000 });
    await usuario1.getByRole("button", { name: conCualquiera(T.page.on, AA.pdf_revision) }).click();
    await usuario1
      .getByLabel(T.page.attachmentKinds.rendered_pdf, { exact: true })
      .setInputFiles({ name: "revision.pdf", mimeType: "application/pdf", buffer: RENDERIZADO });
    await usuario1
      .getByRole("button", { name: conCualquiera(T.page.confirm, AA.pdf_revision) })
      .click();
    await expect(usuario1.locator("#revision-estado")).toHaveText(hecho(AA.pdf_revision), {
      timeout: 30_000,
    });
  });

  await test.step("usuario1, con su clave de agente, no puede aprobar: agent_forbidden", async () => {
    await usuario1.getByRole("button", { name: conCualquiera(T.page.on, A.aprobar) }).click();
    await expect(usuario1.locator(".aprobacion-pdf")).toHaveAttribute("title", sha256(RENDERIZADO));
    await usuario1.getByRole("button", { name: conCualquiera(T.page.confirm, A.aprobar) }).click();
    await expect(usuario1.locator("p.solicitud-error")).toHaveText(
      `${T.page.agentForbidden()} agent_forbidden`,
      { timeout: 30_000 },
    );
  });

  await test.step("dora, persona y en la lista, aprueba la huella del PDF de la revisión", async () => {
    await dora.goto(revisiones);
    await dora.getByRole("button", { name: conCualquiera(T.page.on, A.aprobar) }).click({
      timeout: 30_000,
    });
    await expect(dora.locator(".aprobacion-pdf")).toHaveAttribute("title", sha256(RENDERIZADO));
    await dora.getByRole("button", { name: conCualquiera(T.page.confirm, A.aprobar) }).click();
    await expect(dora.locator("#revision-estado")).toHaveText(hecho(A.aprobar), {
      timeout: 30_000,
    });
  });

  await test.step("dora sube el firmado: el conjunto entra en vigor", async () => {
    await dora.getByRole("button", { name: conCualquiera(T.page.on, AA.pdf_firmado) }).click({
      timeout: 30_000,
    });
    await dora
      .getByLabel(T.page.attachmentKinds.signed_pdf, { exact: true })
      .setInputFiles({ name: "firmado.pdf", mimeType: "application/pdf", buffer: FIRMADO });
    await dora.getByRole("button", { name: conCualquiera(T.page.confirm, AA.pdf_firmado) }).click();
    await expect(dora.locator("#revision-estado")).toHaveText(hecho(AA.pdf_firmado), {
      timeout: 30_000,
    });
    // En vigor. La solicitud se cierra al entrar en vigor (MAE #1198, desde v0.14.270): deja
    // kb/review.pending, y la lista de pendientes queda vacía.
    await usuario1.goto(revisiones);
    await expect(usuario1.locator("#pendientes-aviso")).toHaveText(T.page.noPending, {
      timeout: 30_000,
    });
    await expect(usuario1.locator("article[data-solicitud]")).toHaveCount(0);
    await usuario1.goto(`${ORIGEN}/_/editor/${KB}/nodo/${NODO}`);
    // Ya se abrió antes en este navegador (se recuerda): un clic lo plegaría. Abierto si no lo está.
    await abrirGrupo(usuario1, "propiedades-pagina");
    await expect(usuario1.locator("#fila-revision")).toContainText(T.conditions.en_vigor, {
      timeout: 30_000,
    });
    // La lista maestra (kb/review.in_force): la fila del documento, en vigor, con el PDF firmado como
    // registro de la aprobación.
    await usuario1.goto(revisiones);
    const filas = usuario1.locator("#en-vigor tbody tr");
    await expect(filas).toHaveCount(1, { timeout: 30_000 });
    await expect(filas.first()).toContainText(TITULO);
    await expect(filas.first()).toContainText(T.conditions.en_vigor);
    await expect(filas.first()).toContainText(T.inForce.records.signed_pdf);
    await expect(usuario1.locator("#en-vigor-error")).toBeEmpty();
  });
});
