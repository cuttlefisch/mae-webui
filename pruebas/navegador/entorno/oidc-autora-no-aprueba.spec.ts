// SPDX-License-Identifier: GPL-3.0-or-later
// Con forbid_self_approval encendido en la KB (MAE #1318, por la orden del operador), quien es autor
// de la revisión no la aprueba, ni reconociéndolo con un motivo, y la página no le ofrece hacerlo igual:
// lo dice, con el kind. Otra persona de las que aprueban la aprueba, y entra en vigor.
//
// - usuario1: autora atestiguada de la página (`kb seed --author`), quien pide la revisión y adjunta el PDF
//   de la revisión; persona (`binding set-kind`) y en el grupo de quienes aprueban en esta KB
//   (GRUPO_APLICACION: usuario1 y dora están en él), así que solo la frena ser la autora.
// - dora: persona, en el mismo grupo; aprueba y sube el firmado.
// Sin el interruptor, la negativa a usuario1 sería la regla suave y la página le ofrecería hacerlo
// igual con un motivo: esta prueba falla entonces en el paso de usuario1.
// Desde MAE 0.14.343 (#1330) la negativa dice si se puede reconocer (acknowledgeable: false, con policy):
// la página decide con eso y no vuelve a leer la política. Con un demonio de antes la leería otra vez
// (la regla de antes), y la prueba falla en el mismo paso.
import { createHash, randomBytes } from "node:crypto";
import { expect, test, type Browser, type Page, type Request } from "@playwright/test";
import { origenLector } from "../../../desarrollo/bff.ts";
import { cuentaLector, desvincular, vincular } from "../../../desarrollo/demonio-lector.ts";
import { REVISION_TEXT } from "../../../src/editor/textos-revision.ts";
import { montarEntornoServidor, type EntornoServidor } from "./entorno-servidor.ts";
import { entrarComo } from "./flujos/sesion.ts";
import { abrirGrupo, conRegistroDeGrupos, vigilarGrupos } from "./grupos-plegados.ts";

import { GRUPO_APLICACION } from "../../../desarrollo/authentik.ts";

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });

/** En inglés, el idioma por omisión de la interfaz. */
const T = REVISION_TEXT.en;
const ORIGEN = origenLector();
const KB = "autora-ensayo";
const NODO = "procedimiento-de-la-autora";
const TITULO = "Procedimiento de la autora";
const huella = () => `SHA256:${randomBytes(32).toString("base64").replace(/=+$/, "")}`;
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
          [`${NODO}.org`]: `:PROPERTIES:\n:ID: ${NODO}\n:END:\n#+title: ${TITULO}\n\nEl texto del procedimiento.\n`,
        },
      },
    ],
  });
  const d = entorno.demonio;
  await vincular(d, await cuentaLector("usuario1"), AUTORA);
  await vincular(d, await cuentaLector("dora"), APROBADORA);
  for (const f of [AUTORA, APROBADORA])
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
      approvers: [{ group: GRUPO_APLICACION }],
      approval_requires_rendered_pdf: true,
      approval_record: "signed_pdf",
      in_force_on_approval: true,
      approval_requires_mfa: false,
      reason: "Ensayo.",
    }),
  ]);
  // El interruptor, aparte y como lo pondría el operador en el anfitrión.
  await d.cli([
    "kb",
    "review",
    "set-policy",
    "--kb-id",
    KB,
    "--json",
    JSON.stringify({ forbid_self_approval: true }),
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

/** Los métodos que la página manda a la pasarela de la revisión mientras corre `f`, en su orden. */
async function metodosDuranteRevision(page: Page, f: () => Promise<void>): Promise<string[]> {
  const metodos: string[] = [];
  const oir = (r: Request) => {
    if (r.method() !== "POST" || new URL(r.url()).pathname !== "/_/kb/review") return;
    const m = (JSON.parse(r.postData() ?? "{}") as { method?: unknown }).method;
    metodos.push(typeof m === "string" ? m : "?");
  };
  page.on("request", oir);
  try {
    await f();
  } finally {
    page.off("request", oir);
  }
  return metodos;
}

test("la autora no aprueba su revisión, ni con un motivo; otra persona la aprueba y entra en vigor", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const usuario1 = await persona(browser, "usuario1");
  const dora = await persona(browser, "dora");
  const AA = T.page.attachmentActions;
  const A = T.page.actions;
  const hecho = (accion: string) => conCualquiera((a, x) => T.page.done(`${a} ${x}`), accion);

  await test.step("usuario1 pide la revisión y adjunta el PDF de la revisión", async () => {
    await usuario1.goto(`${ORIGEN}/_/editor/${KB}/nodo/${NODO}`);
    await abrirGrupo(usuario1, "propiedades-pagina");
    const fila = usuario1.locator("#fila-revision");
    await conRegistroDeGrupos(usuario1, "pedir la revisión", () =>
      fila.getByRole("button", { name: T.request.button }).click({ timeout: 60_000 }),
    );
    await usuario1.locator("#motivo-pedir-revision").fill("Ensayo.");
    await usuario1.locator("#enviar-pedir-revision").click();
    await expect(fila.getByRole("status")).toHaveText(T.request.sent, { timeout: 30_000 });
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

  await test.step("usuario1, la autora, no puede aprobar: se dice, sin ofrecer hacerlo igual", async () => {
    await usuario1.getByRole("button", { name: conCualquiera(T.page.on, A.aprobar) }).click();
    await expect(usuario1.locator(".aprobacion-pdf")).toHaveAttribute("title", sha256(RENDERIZADO));
    const metodos = await metodosDuranteRevision(usuario1, async () => {
      await usuario1
        .getByRole("button", { name: conCualquiera(T.page.confirm, A.aprobar) })
        .click();
      await expect(usuario1.locator("p.solicitud-error")).toHaveText(
        `${T.page.selfApprovalForbidden} author_cannot_approve`,
        { timeout: 30_000 },
      );
    });
    // La negativa basta (acknowledgeable: false): ni una lectura más de la política.
    expect(metodos).toContain("kb/review.approve");
    expect(metodos.filter((m) => m === "kb/review.policy")).toEqual([]);
    // Ni el motivo ni «Aprobar igual»: la salida que el demonio negaría.
    await expect(usuario1.locator("textarea[id^='excepcion-']")).toHaveCount(0);
    await expect(usuario1.locator(".aviso-bloqueo")).toHaveCount(0);
    await expect(
      usuario1.getByRole("button", { name: conCualquiera(T.page.anyway, A.aprobar) }),
    ).toHaveCount(0);
  });

  await test.step("dora aprueba y sube el firmado: en vigor", async () => {
    await dora.goto(revisiones);
    await dora.getByRole("button", { name: conCualquiera(T.page.on, A.aprobar) }).click({
      timeout: 30_000,
    });
    await expect(dora.locator(".aprobacion-pdf")).toHaveAttribute("title", sha256(RENDERIZADO));
    await dora.getByRole("button", { name: conCualquiera(T.page.confirm, A.aprobar) }).click();
    await expect(dora.locator("#revision-estado")).toHaveText(hecho(A.aprobar), {
      timeout: 30_000,
    });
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
    await usuario1.goto(revisiones);
    const filas = usuario1.locator("#en-vigor tbody tr");
    await expect(filas).toHaveCount(1, { timeout: 30_000 });
    await expect(filas.first()).toContainText(TITULO);
    await expect(filas.first()).toContainText(T.conditions.en_vigor);
  });
});
