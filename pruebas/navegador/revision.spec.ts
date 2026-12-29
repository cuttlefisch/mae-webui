// SPDX-License-Identifier: GPL-3.0-or-later
// La vista de la revisión de una KB (la plantilla t-revisiones de app.html y revision-vista.ts) con las
// respuestas de los ejemplos de MAE (pruebas/datos/revisiones/), servidas por la prueba en
// /_/kb/review: la solicitud pendiente con sus filas y sus actos, rechazar con un motivo obligatorio
// (y la lista otra vez tras el acto), una negativa con su texto y su kind, y «Más» con el cursor. Los
// PDF: adjuntar el de la revisión (con su fuente), aprobar la huella leída con kb/query.get (en
// /_/kb/query), subir el firmado y anular uno. La lista maestra con su CSV, y la historia de una
// solicitud. La política de la KB, para su propietario: su declaración, su cambio y su CSV.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { ficherosRevision } from "../comun/datos-revisiones";
import { LANGUAGE_KEY } from "../../src/editor/idioma.ts";
import { REVISION_TEXT } from "../../src/editor/textos-revision.ts";
import type { PruebasRevision } from "./pagina-revision";

type Obj = Record<string, unknown>;

/** Los textos de la página, en el idioma por omisión de la interfaz (el inglés). */
const T = REVISION_TEXT.en;
const A = T.page.actions;
const AA = T.page.attachmentActions;

const FICHEROS = ficherosRevision();
const KB = "0b8c5d0e-3f4a-4c61-9d2e-5a7b8c9d0e1f";

/** La respuesta del ejemplo `nombre` (o caso) del fichero `fichero`. */
function respuesta(fichero: string, nombre: string): Obj {
  const f = FICHEROS.get(fichero);
  for (const clave of ["examples", "refusals"])
    for (const e of (f?.[clave] ?? []) as Obj[])
      if (e["name"] === nombre || e["case"] === nombre) return e["response"] as Obj;
  throw new Error(`falta «${nombre}» en ${fichero}`);
}

const PENDIENTE = respuesta("pending.json", "one open request");
const REVISION_LEIDA = respuesta(
  "query_get_revision.json",
  "an approved revision waiting for its signed PDF; a wrongly attached rendered PDF was annulled and replaced",
);

/** Lo que pidió la página a /_/kb/review y a /_/kb/query (y las subidas: «subida»), en orden. */
type Pedido = { method: string; params: Obj };

/**
 * El demonio de mentira: a cada método, lo que diga `contestar` (por omisión, la página de
 * pendientes del ejemplo, y a kb/query.get la revisión leída del ejemplo, con la revisión pedida).
 */
async function demonio(
  page: Page,
  contestar: (p: Pedido) => Obj = () => PENDIENTE,
): Promise<Pedido[]> {
  const pedidos: Pedido[] = [];
  for (const ruta of ["**/_/kb/review", "**/_/kb/query"])
    await page.route(ruta, async (r) => {
      const cuerpo = r.request().postDataJSON() as Pedido & { id: number };
      pedidos.push({ method: cuerpo.method, params: cuerpo.params });
      const c = contestar(cuerpo);
      await r.fulfill({ status: 200, json: { ...c, id: cuerpo.id } });
    });
  return pedidos;
}

/** La revisión leída del ejemplo, como si fuera la revisión `revision`. */
function revisionLeida(revision: unknown): Obj {
  const res = REVISION_LEIDA["result"] as Obj;
  return {
    ...REVISION_LEIDA,
    result: { ...res, revision: { ...(res["revision"] as Obj), revision_id: revision } },
  };
}

/** kb/query.capabilities de la KB, con los lenguajes que colorea MAE (la revisión previa los pide). */
const CAPACIDADES: Obj = {
  jsonrpc: "2.0",
  result: {
    kb_id: KB,
    read_only: false,
    highlight_languages: [
      { name: "bash", aliases: ["sh", "shell", "zsh"] },
      { name: "python", aliases: ["py"] },
    ],
  },
};
const CAPS = "kb/query.capabilities";
/**
 * La revisión previa pide las capacidades a la vez que el texto congelado: en qué orden llegan no está
 * fijado. Las listas exactas van sin ellas, y aparte se mira que se pidieron una vez, de esta KB.
 */
const sinCaps = (ps: readonly Pedido[]): Pedido[] => ps.filter((p) => p.method !== CAPS);
const capsPedidas = (ps: readonly Pedido[]): Pedido[] => ps.filter((p) => p.method === CAPS);

/** Lo que contesta el demonio de mentira por omisión a kb/query.get y a las capacidades, o `otro` a lo demás. */
const conLectura =
  (otro: (p: Pedido) => Obj) =>
  (p: Pedido): Obj =>
    p.method === "kb/query.get"
      ? revisionLeida(p.params["revision"])
      : p.method === CAPS
        ? CAPACIDADES
        : otro(p);

/**
 * La ruta de las subidas: anota cada una en `pedidos` (su huella y su Content-Digest) y contesta con
 * su huella de verdad, cuando `esperar` se resuelve.
 */
async function subidas(
  page: Page,
  pedidos: Pedido[],
  esperar: Promise<void> = Promise.resolve(),
): Promise<void> {
  await page.route(`**/_/kb/${KB}/blobs`, async (r) => {
    const bytes = r.request().postDataBuffer() ?? Buffer.alloc(0);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    pedidos.push({
      method: "subida",
      params: { sha256, digest: await r.request().headerValue("content-digest") },
    });
    await esperar;
    await r.fulfill({
      status: 200,
      json: { sha256, size: bytes.length, media_type: "application/pdf" },
    });
  });
}

/** La pendiente del ejemplo con PRO-1 (rv-01a7c2-1) aún en revisión: la de status.json. */
const PENDIENTE_PRO1_EN_REVISION = ((): Obj => {
  const res = PENDIENTE["result"] as Obj;
  const [s] = res["requests"] as Obj[];
  const revs = (s?.["revisions"] as Obj[]).map((r) =>
    r["revision_id"] === "rv-01a7c2-1" ? { ...r, state: "in_review" } : r,
  );
  return { ...PENDIENTE, result: { ...res, requests: [{ ...s, revisions: revs }] } };
})();
/** Lo mismo, y PRO-1 espera además una revisión: lo que MAE manda si la política pide «reviewed». */
const PENDIENTE_PRO1_POR_REVISAR = ((): Obj => {
  const res = PENDIENTE_PRO1_EN_REVISION["result"] as Obj;
  const [s] = res["requests"] as Obj[];
  const revisar = {
    capacity: "review",
    performer: { group: "quality-reviewers" },
    performers: [{ group: "quality-reviewers" }],
    revision_id: "rv-01a7c2-1",
  };
  const espera = [...(s?.["waiting_for"] as Obj[]), revisar];
  return {
    ...PENDIENTE_PRO1_EN_REVISION,
    result: { ...res, requests: [{ ...s, waiting_for: espera }] },
  };
})();
const ESTADO_PRO1 = respuesta("status.json", "in force, with a newer draft in review");
const NODO_PRO1 = "1d0c4a2e-6b7f-4e18-9a3c-2f5d6e7a8b91";
/** La fuente congelada de rv-01a7c2-1 en status.json (y en attach_rendered_pdf.json). */
const FUENTE_PRO1 = "63336ef5cf257aa058193f8d3051add9f587bd16da33292e48d66c7e15cb4185";
/** Los bytes del ejemplo de la subida (blob_upload.json): su huella es la de attach_signed_pdf. */
const PDF_EJEMPLO = Buffer.from(
  (FICHEROS.get("blob_upload.json")?.["request"] as Obj)["body_utf8"] as string,
  "utf8",
);
const pdf = (buffer: Buffer, name = "revision.pdf") => ({
  name,
  mimeType: "application/pdf",
  buffer,
});

async function montar(page: Page, contacto?: string): Promise<void> {
  await page.goto("/pruebas/navegador/pagina-revision.html");
  await expect(page.locator("body[data-preparada='1']")).toHaveCount(1);
  await page.evaluate(
    ([kb, c]) => {
      (globalThis as unknown as { pruebasRevision: PruebasRevision }).pruebasRevision.montar(
        kb,
        c ?? undefined,
      );
    },
    [KB, contacto ?? null] as const,
  );
  await expect(page.locator("#revision[data-listo='1']")).toHaveCount(1);
}

test("la solicitud pendiente: sus filas, a qué espera y qué actos ofrece (sin «Revisado»)", async ({
  page,
}) => {
  const pedidos = await demonio(page);
  await montar(page);
  expect(pedidos).toEqual([{ method: "kb/review.pending", params: { kb_id: KB } }]);
  const s = page.locator("article[data-solicitud='rq-01a7c2']");
  await expect(s.getByRole("heading", { name: "Purchasing procedures rq-01a7c2" })).toBeVisible();
  const filas = s.locator("tbody tr");
  await expect(filas).toHaveCount(3);
  await expect(filas.nth(0)).toHaveText(new RegExp(`PRO-1\\s*${T.conditions.aprobada}`));
  await expect(filas.nth(1)).toContainText(T.conditions.en_revision);
  await expect(filas.nth(1)).toContainText(`${T.capacities["approve"] ?? ""}: quality-approvers`);
  await expect(filas.nth(0).locator("td.actos").getByRole("button")).toHaveCount(0);
  await expect(filas.nth(0).locator("td.pdf").getByRole("button")).toHaveText([
    AA.pdf_firmado,
    AA.anular,
  ]);
  for (const i of [1, 2]) {
    await expect(filas.nth(i).locator("td.actos").getByRole("button")).toHaveText([
      A.aprobar,
      A.rechazar,
    ]);
    await expect(filas.nth(i).locator("td.pdf").getByRole("button")).toHaveText([
      AA.pdf_revision,
      AA.anular,
    ]);
  }
  await expect(s.getByRole("button", { name: A.revisado })).toHaveCount(0);
  await expect(
    s.getByRole("button", { name: T.page.on(A.retirar, "Purchasing procedures") }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: T.page.more })).toBeHidden();
});

test("rechazar pide un motivo (con solo blancos, no); confirmado, manda el acto y vuelve a pedir la lista", async ({
  page,
}) => {
  const pedidos = await demonio(page, (p) =>
    p.method === "kb/review.reject"
      ? respuesta("reject.json", "reject one member of the set of three")
      : PENDIENTE,
  );
  await montar(page);
  await page.getByRole("button", { name: T.page.on(A.rechazar, "PRO-2") }).click();
  const motivo = page.getByLabel(T.page.reasonRequired);
  await expect(motivo).toBeFocused();
  const confirmar = page.getByRole("button", { name: T.page.confirm(A.rechazar, "PRO-2") });
  await expect(confirmar).toBeDisabled();
  await motivo.fill("   \n ");
  await expect(confirmar).toBeDisabled();
  await motivo.fill("  La sección 4 contradice el procedimiento.\n");
  await confirmar.click();
  // «Hecho» sale cuando ya llegó la lista nueva.
  await expect(page.getByRole("status")).toHaveText(T.page.done(`${A.rechazar} PRO-2`));
  expect(pedidos).toEqual([
    { method: "kb/review.pending", params: { kb_id: KB } },
    {
      method: "kb/review.reject",
      params: {
        kb_id: KB,
        request_id: "rq-01a7c2",
        revision_id: "rv-01a7c2-2",
        reason: "La sección 4 contradice el procedimiento.",
      },
    },
    { method: "kb/review.pending", params: { kb_id: KB } },
  ]);
});

test("una clave aún sin confirmar como de una persona (agent_forbidden): a quién pedirlo, con el buzón de la sesión", async ({
  page,
}) => {
  await demonio(
    page,
    conLectura((p) =>
      p.method === "kb/review.approve"
        ? respuesta("approve.json", "an agent, even when listed")
        : PENDIENTE,
    ),
  );
  await montar(page, "acceso@empresa.example");
  await page.getByRole("button", { name: T.page.on(A.aprobar, "PRO-3") }).click();
  await page.getByRole("button", { name: T.page.confirm(A.aprobar, "PRO-3") }).click();
  const error = page.locator("article[data-solicitud='rq-01a7c2'] [role='alert']");
  await expect(error).toHaveText(
    `${T.page.agentForbidden("acceso@empresa.example")} agent_forbidden`,
  );
});

test("una negativa del demonio se muestra con su texto y su kind, y la lista no se vuelve a pedir", async ({
  page,
}) => {
  const pedidos = await demonio(
    page,
    conLectura((p) =>
      p.method === "kb/review.approve"
        ? respuesta("approve.json", "not on the approver list")
        : PENDIENTE,
    ),
  );
  await montar(page);
  await page.getByRole("button", { name: T.page.on(A.aprobar, "PRO-3") }).click();
  await page.getByRole("button", { name: T.page.confirm(A.aprobar, "PRO-3") }).click();
  const error = page.locator("article[data-solicitud='rq-01a7c2'] [role='alert']");
  await expect(error).toHaveText(`${T.page.errors["not_approver"] ?? ""} not_approver`);
  await expect(error.locator("code")).toHaveText("not_approver");
  expect(pedidos.map((p) => p.method)).toEqual([
    "kb/review.pending",
    "kb/query.get",
    "kb/review.approve",
  ]);
  expect(pedidos[2]?.params).toEqual({
    kb_id: KB,
    revision_id: "rv-01a7c2-3",
    rendered_pdf_sha256: "8f2e4d6c8a0b2d4f6e8a0c2e4f6a8b0d2f4e6a8c0b2d4f6e8a0c2e4f6a8b0d2f",
  });
});

test("adjuntar el PDF de la revisión: su fuente (status), la subida y attach_rendered_pdf; quieto mientras sube", async ({
  page,
}) => {
  const pedidos = await demonio(
    page,
    conLectura((p) => {
      if (p.method === "kb/review.status") return ESTADO_PRO1;
      if (p.method === "kb/review.attach_rendered_pdf")
        return respuesta("attach_rendered_pdf.json", "attach");
      return PENDIENTE_PRO1_EN_REVISION;
    }),
  );
  let soltar = (): void => undefined;
  await subidas(
    page,
    pedidos,
    new Promise<void>((r) => {
      soltar = r;
    }),
  );
  await montar(page);
  await page.getByRole("button", { name: T.page.on(AA.pdf_revision, "PRO-1") }).click();
  const confirmar = page.getByRole("button", {
    name: T.page.confirm(AA.pdf_revision, "PRO-1"),
  });
  await expect(confirmar).toBeDisabled();
  // La revisión previa, antes de nada: el texto congelado del ejemplo no tiene nada que impida.
  await expect(page.locator(".revision-previa")).toHaveText(T.page.preExport.clean);
  const bytes = Buffer.from("%PDF-1.7\n% el PDF de la revisión 1 de PRO-1\n%%EOF\n", "utf8");
  await page
    .getByLabel(T.page.attachmentKinds.rendered_pdf, { exact: true })
    .setInputFiles(pdf(bytes));
  await confirmar.click();
  // Mientras sube: «Subiendo…», y nada de la solicitud se puede pulsar.
  const s = page.locator("article[data-solicitud='rq-01a7c2']");
  await expect(s.locator(".subida-progreso")).toHaveText(T.page.uploading);
  await expect(confirmar).toBeDisabled();
  await expect(s.getByRole("button", { name: T.page.on(A.rechazar, "PRO-2") })).toBeDisabled();
  await expect(s.getByRole("button", { name: T.request.cancel })).toBeDisabled();
  soltar();
  await expect(page.getByRole("status").first()).toHaveText(
    T.page.done(`${AA.pdf_revision} PRO-1`),
  );
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  expect(capsPedidas(pedidos)).toEqual([{ method: CAPS, params: { kb_id: KB } }]);
  expect(sinCaps(pedidos)).toEqual([
    { method: "kb/review.pending", params: { kb_id: KB } },
    // La revisión previa: el texto congelado de la revisión, al abrir el formulario.
    {
      method: "kb/query.get",
      params: { kb_id: KB, node_id: NODO_PRO1, revision: "rv-01a7c2-1" },
    },
    { method: "kb/review.status", params: { kb_id: KB, node_id: NODO_PRO1 } },
    {
      method: "subida",
      params: {
        sha256,
        digest: `sha-256=:${createHash("sha256").update(bytes).digest("base64")}:`,
      },
    },
    {
      method: "kb/review.attach_rendered_pdf",
      params: {
        kb_id: KB,
        revision_id: "rv-01a7c2-1",
        blob_sha256: sha256,
        source_sha256: FUENTE_PRO1,
      },
    },
    { method: "kb/review.pending", params: { kb_id: KB } },
  ]);
});

test("una negativa al adjuntar (source_mismatch) sale con su texto y su kind, y se puede volver a intentar", async ({
  page,
}) => {
  const pedidos = await demonio(
    page,
    conLectura((p) => {
      if (p.method === "kb/review.status") return ESTADO_PRO1;
      if (p.method === "kb/review.attach_rendered_pdf")
        return respuesta("attach_rendered_pdf.json", "declared source is another revision's");
      return PENDIENTE_PRO1_EN_REVISION;
    }),
  );
  await subidas(page, pedidos);
  await montar(page);
  await page.getByRole("button", { name: T.page.on(AA.pdf_revision, "PRO-1") }).click();
  await page
    .getByLabel(T.page.attachmentKinds.rendered_pdf, { exact: true })
    .setInputFiles(pdf(PDF_EJEMPLO));
  const confirmar = page.getByRole("button", {
    name: T.page.confirm(AA.pdf_revision, "PRO-1"),
  });
  await confirmar.click();
  const error = page.locator("article[data-solicitud='rq-01a7c2'] p.solicitud-error");
  await expect(error).toHaveText(`${T.page.errors["source_mismatch"] ?? ""} source_mismatch`);
  await expect(error.locator("code")).toHaveText("source_mismatch");
  await expect(confirmar).toBeEnabled();
  await expect(page.locator(".subida-progreso")).toHaveText("");
  expect(capsPedidas(pedidos)).toHaveLength(1);
  expect(sinCaps(pedidos).map((p) => p.method)).toEqual([
    "kb/review.pending",
    "kb/query.get",
    "kb/review.status",
    "subida",
    "kb/review.attach_rendered_pdf",
  ]);
});

test("la revisión previa: un marcador, o un lenguaje que MAE no colorea, impide adjuntar el PDF, y se dice dónde", async ({
  page,
}) => {
  const res = REVISION_LEIDA["result"] as Obj;
  const pedidos = await demonio(page, (p) =>
    p.method === "kb/query.get"
      ? {
          ...REVISION_LEIDA,
          result: {
            ...res,
            body:
              "* Purpose\nOwner: [TODO: name]\n" +
              "#+begin_src sh\necho a\n#+end_src\n#+begin_src cobol\nDISPLAY 'A'.\n#+end_src\n",
            revision: { ...(res["revision"] as Obj), revision_id: p.params["revision"] },
          },
        }
      : p.method === CAPS
        ? CAPACIDADES
        : PENDIENTE_PRO1_EN_REVISION,
  );
  await subidas(page, pedidos);
  await montar(page);
  await page.getByRole("button", { name: T.page.on(AA.pdf_revision, "PRO-1") }).click();
  const previa = page.locator(".revision-previa");
  await expect(previa.locator("p").first()).toHaveText(T.page.preExport.blocked);
  const impide = previa.locator("li.previa-impide");
  await expect(impide).toHaveCount(2);
  await expect(impide.first()).toContainText(T.page.preExport.line(2));
  await expect(impide.first().locator("code")).toHaveText("[TODO: name]");
  // El de sh lo colorea MAE (alias de bash); el de cobol, no.
  await expect(impide.nth(1)).toContainText(T.page.preExport.line(6));
  await expect(impide.nth(1)).toContainText(
    T.page.preExport.reason({ code: "code-block-unknown-language", language: "cobol" }),
  );
  await page
    .getByLabel(T.page.attachmentKinds.rendered_pdf, { exact: true })
    .setInputFiles(pdf(PDF_EJEMPLO));
  await expect(
    page.getByRole("button", { name: T.page.confirm(AA.pdf_revision, "PRO-1") }),
  ).toBeDisabled();
  expect(capsPedidas(pedidos)).toEqual([{ method: CAPS, params: { kb_id: KB } }]);
  expect(sinCaps(pedidos).map((p) => p.method)).toEqual(["kb/review.pending", "kb/query.get"]);
});

test("aprobar lee antes la revisión y aprueba la huella de su PDF vigente; si no se puede leer, no se aprueba", async ({
  page,
}) => {
  let leer = false;
  const pedidos = await demonio(page, (p) => {
    if (p.method === "kb/query.get")
      return leer
        ? revisionLeida(p.params["revision"])
        : respuesta(
            "query_get_revision.json",
            "a revision id the node does not hold (or a non-reader: not_member, identically for every case)",
          );
    if (p.method === "kb/review.approve")
      return respuesta("approve.json", "first member of three approved");
    return PENDIENTE_PRO1_EN_REVISION;
  });
  await montar(page);
  const s = page.locator("article[data-solicitud='rq-01a7c2']");
  const aprobar = page.getByRole("button", { name: T.page.on(A.aprobar, "PRO-1") });
  await aprobar.click();
  await expect(s.locator("p.solicitud-error")).toHaveText(
    `${T.page.errors["unknown_revision"] ?? ""} unknown_revision`,
  );
  await expect(page.getByRole("button", { name: T.page.confirm(A.aprobar, "PRO-1") })).toHaveCount(
    0,
  );

  leer = true;
  await aprobar.click();
  const nota = s.locator(".aprobacion-pdf");
  await expect(nota).toHaveText(T.page.approvesPdf("8f2e4d6c8a0b…"));
  const huella = "8f2e4d6c8a0b2d4f6e8a0c2e4f6a8b0d2f4e6a8c0b2d4f6e8a0c2e4f6a8b0d2f";
  await expect(nota).toHaveAttribute("title", huella);
  await page.getByRole("button", { name: T.page.confirm(A.aprobar, "PRO-1") }).click();
  await expect(page.getByRole("status").first()).toHaveText(T.page.done(`${A.aprobar} PRO-1`));
  const lectura = { kb_id: KB, node_id: NODO_PRO1, revision: "rv-01a7c2-1" };
  expect(pedidos).toEqual([
    { method: "kb/review.pending", params: { kb_id: KB } },
    { method: "kb/query.get", params: lectura },
    { method: "kb/query.get", params: lectura },
    {
      method: "kb/review.approve",
      params: { kb_id: KB, revision_id: "rv-01a7c2-1", rendered_pdf_sha256: huella },
    },
    { method: "kb/review.pending", params: { kb_id: KB } },
  ]);
});

test("el bloqueo suave: siendo autor, aviso y motivo; si sale el otro, otra vez con el motivo puesto; al final, los dos reconocidos", async ({
  page,
}) => {
  let aprobaciones = 0;
  const pedidos = await demonio(
    page,
    conLectura((p) => {
      if (p.method === "kb/review.approve") {
        aprobaciones++;
        if (aprobaciones === 1) return respuesta("act.json", "the caller edited this revision");
        if (aprobaciones === 2) return respuesta("act.json", "the author record is incomplete");
        return respuesta("approve.json", "first member of three approved");
      }
      return PENDIENTE_PRO1_EN_REVISION;
    }),
  );
  await montar(page);
  const s = page.locator("article[data-solicitud='rq-01a7c2']");
  await page.getByRole("button", { name: T.page.on(A.aprobar, "PRO-1") }).click();
  await page.getByRole("button", { name: T.page.confirm(A.aprobar, "PRO-1") }).click();
  // Siendo autor: el aviso, y no se puede seguir sin motivo.
  await expect(s.locator(".aviso-bloqueo")).toHaveText([
    T.page.blockWarnings.author_cannot_approve,
  ]);
  const igual = page.getByRole("button", { name: T.page.anyway(A.aprobar, "PRO-1") });
  await expect(igual).toBeDisabled();
  const motivo = s.getByLabel(T.page.overrideReason);
  await motivo.fill("  Solo estaba yo de guardia  ");
  await igual.click();
  // Sale el otro: los dos avisos, con el motivo puesto.
  await expect(s.locator(".aviso-bloqueo")).toHaveText([
    T.page.blockWarnings.author_cannot_approve,
    T.page.blockWarnings.authors_unknown,
  ]);
  await expect(motivo).toHaveValue("  Solo estaba yo de guardia  ");
  await igual.click();
  await expect(page.getByRole("status").first()).toHaveText(T.page.done(`${A.aprobar} PRO-1`));
  const aprobadas = pedidos.filter((p) => p.method === "kb/review.approve").map((p) => p.params);
  expect(aprobadas).toHaveLength(3);
  expect(aprobadas[0]).not.toHaveProperty("override_reason");
  expect(aprobadas[1]).toMatchObject({
    acknowledge_self_approval: true,
    override_reason: "Solo estaba yo de guardia",
  });
  expect(aprobadas[1]).not.toHaveProperty("acknowledge_unknown_authors");
  expect(aprobadas[2]).toMatchObject({
    acknowledge_self_approval: true,
    acknowledge_unknown_authors: true,
    override_reason: "Solo estaba yo de guardia",
  });
});

test("subir el PDF firmado: más de 10 MiB no se sube; uno bueno va por la subida y attach_signed_pdf", async ({
  page,
}) => {
  const pedidos = await demonio(page, (p) =>
    p.method === "kb/review.attach_signed_pdf"
      ? respuesta("attach_signed_pdf.json", "attach after the upload")
      : PENDIENTE,
  );
  await subidas(page, pedidos);
  await montar(page);
  await page.getByRole("button", { name: T.page.on(AA.pdf_firmado, "PRO-1") }).click();
  const confirmar = page.getByRole("button", { name: T.page.confirm(AA.pdf_firmado, "PRO-1") });
  const fichero = page.getByLabel(T.page.attachmentKinds.signed_pdf, { exact: true });
  await fichero.setInputFiles(pdf(Buffer.alloc(10 * 1024 * 1024 + 1, 0x25), "grande.pdf"));
  await expect(page.locator(".subida-aviso")).toHaveText(T.page.pdfTooBig);
  await expect(confirmar).toBeDisabled();
  await fichero.setInputFiles(pdf(PDF_EJEMPLO, "firmado.pdf"));
  await expect(page.locator(".subida-aviso")).toHaveText("");
  await confirmar.click();
  await expect(page.getByRole("status").first()).toHaveText(T.page.done(`${AA.pdf_firmado} PRO-1`));
  expect(pedidos.map((p) => p.method)).toEqual([
    "kb/review.pending",
    "subida",
    "kb/review.attach_signed_pdf",
    "kb/review.pending",
  ]);
  // La huella de los bytes del ejemplo es la de su attach_signed_pdf.
  const ej = (FICHEROS.get("attach_signed_pdf.json")?.["examples"] as Obj[])[0]?.["request"] as Obj;
  expect(pedidos[2]?.params).toEqual(ej["params"]);
});

test("anular un adjunto: cuál y por qué (obligatorio)", async ({ page }) => {
  const pedidos = await demonio(page, (p) =>
    p.method === "kb/review.annul_attachment"
      ? respuesta("annul_attachment.json", "annul")
      : PENDIENTE,
  );
  await montar(page);
  await page.getByRole("button", { name: T.page.on(AA.anular, "PRO-1") }).click();
  const tipo = page.getByLabel(T.page.attachment, { exact: true });
  // Aprobada: por omisión, el firmado (el PDF de la revisión de una aprobación no se anula).
  await expect(tipo).toHaveValue("signed_pdf");
  await expect(tipo.locator("option")).toHaveText([
    T.page.attachmentKinds.rendered_pdf,
    T.page.attachmentKinds.signed_pdf,
  ]);
  const confirmar = page.getByRole("button", { name: T.page.confirm(AA.anular, "PRO-1") });
  await expect(confirmar).toBeDisabled();
  await page
    .getByLabel(T.page.reasonRequired)
    .fill("  Wrong file: the scan of another procedure. ");
  await confirmar.click();
  await expect(page.getByRole("status").first()).toHaveText(T.page.done(`${AA.anular} PRO-1`));
  expect(pedidos[1]).toEqual({
    method: "kb/review.annul_attachment",
    params: {
      kb_id: KB,
      revision_id: "rv-01a7c2-1",
      kind: "signed_pdf",
      reason: "Wrong file: the scan of another procedure.",
    },
  });
});

test("«Más» pide la página siguiente con su cursor y añade sus solicitudes", async ({ page }) => {
  const res = PENDIENTE["result"] as Obj;
  const [s] = res["requests"] as Obj[];
  const primera = { ...PENDIENTE, result: { ...res, next_cursor: "c-2" } };
  const segunda = {
    ...PENDIENTE,
    result: { ...res, requests: [{ ...s, request_id: "rq-otra" }], next_cursor: null },
  };
  const pedidos = await demonio(page, (p) => (p.params["cursor"] === "c-2" ? segunda : primera));
  await montar(page);
  const mas = page.getByRole("button", { name: T.page.more });
  await expect(page.locator("article.solicitud")).toHaveCount(1);
  await mas.click();
  await expect(page.locator("article.solicitud")).toHaveCount(2);
  await expect(page.locator("article[data-solicitud='rq-otra']")).toBeVisible();
  await expect(mas).toBeHidden();
  expect(pedidos.map((p) => p.params)).toEqual([{ kb_id: KB }, { kb_id: KB, cursor: "c-2" }]);
});

/** Monta la parte `parte` de la página (sin pendientes) y espera a que esté lista, si pide algo. */
async function montarParte(
  page: Page,
  parte: "montarListaMaestra" | "montarHistoria" | "montarPolitica",
  espera: string | null,
): Promise<void> {
  await page.goto("/pruebas/navegador/pagina-revision.html");
  await expect(page.locator("body[data-preparada='1']")).toHaveCount(1);
  await page.evaluate(
    ([kb, p]) => {
      (globalThis as unknown as { pruebasRevision: PruebasRevision }).pruebasRevision[p](kb);
    },
    [KB, parte] as const,
  );
  if (espera !== null) await expect(page.locator(espera)).toHaveCount(1);
}

test("la lista maestra: sus filas, «Más», y el CSV con la lista entera (BOM, cabecera, CRLF)", async ({
  page,
}) => {
  const pedidos = await demonio(page, (p) =>
    respuesta("in_force.json", p.params["cursor"] === "c2" ? "page 2 (last)" : "page 1"),
  );
  await montarParte(page, "montarListaMaestra", "#seccion-en-vigor[data-listo='1']");
  const filas = page.locator("#en-vigor tbody tr");
  await expect(filas).toHaveCount(2);
  await expect(filas.nth(0).locator("td")).toHaveText([
    "IT-3",
    "Receiving goods",
    "2",
    T.conditions.en_vigor,
    /2000/,
    "Approver",
    T.inForce.records.act,
    "—",
    // La clasificación registrada al aprobar (marking; MAE #1325): el ejemplo de MAE la trae.
    "internal",
    T.inForce.derogate,
  ]);
  await expect(filas.nth(1)).toContainText(T.inForce.imported("Example Approver"));
  await expect(page.locator("#en-vigor-mas")).toBeVisible();

  // El CSV pide antes la página que falta: no sale incompleto.
  const descarga = page.waitForEvent("download");
  await page.getByRole("button", { name: T.inForce.downloadCsvLabel }).click();
  const d = await descarga;
  expect(d.suggestedFilename()).toBe(`lista-maestra-${KB}.csv`);
  const bytes = await readFile(await d.path());
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  const lineas = bytes.subarray(3).toString("utf8").split("\r\n");
  // El CSV, siempre en español (un registro de las revisiones), con la interfaz en inglés.
  expect(lineas[0]).toBe(
    [...REVISION_TEXT.es.inForce.columns, REVISION_TEXT.es.inForce.classification].join(","),
  );
  expect(lineas[0]).not.toBe(T.inForce.columns.join(","));
  expect(lineas.slice(1, 4).map((l) => l.split(",")[0])).toEqual(["IT-3", "PRO-1", "PRO-2"]);
  await expect(filas).toHaveCount(3);
  await expect(page.locator("#en-vigor-mas")).toBeHidden();
  expect(pedidos.map((p) => p.params)).toEqual([{ kb_id: KB }, { kb_id: KB, cursor: "c2" }]);
});

test("la historia de una solicitud: lee la cadena entera y muestra sus eventos; una negativa, con su kind", async ({
  page,
}) => {
  let negar = false;
  const pedidos = await demonio(page, (p) =>
    negar
      ? respuesta("events.json", "a member who is not owner or auditor")
      : respuesta("events.json", p.params["cursor"] === "2" ? "page 2 (last)" : "page 1"),
  );
  await montarParte(page, "montarHistoria", null);
  await page.getByRole("textbox", { name: T.history.requestOptional }).fill(" rq-01a7c2 ");
  await page.getByRole("button", { name: T.history.view }).click();
  await expect(page.locator("#seccion-historia[data-listo='1']")).toHaveCount(1);
  const filas = page.locator("#historia tbody tr");
  // La solicitud, sus tres documentos sin autoría atestiguada (los ejemplos no la tienen) y el acto.
  await expect(filas).toHaveCount(5);
  await expect(filas.nth(0).locator("td")).toHaveText([
    /2000/,
    T.history.acts.request,
    "SHA256:Qm9vZXhhbXBsZXJlcXVlc3Rlcg",
    "rv-01a7c2-1, rv-01a7c2-2, rv-01a7c2-3",
    "Annual revision of the purchasing procedures.",
  ]);
  for (const i of [1, 2, 3])
    await expect(filas.nth(i).locator("td").nth(1)).toHaveText(T.history.noAttestedAuthor);
  await expect(filas.nth(1).locator("td")).toHaveText([
    /2000/,
    T.history.noAttestedAuthor,
    "—",
    "1d0c4a2e-6b7f-4e18-9a3c-2f5d6e7a8b91",
    T.history.noAttestedAuthorDetail,
  ]);
  await expect(filas.nth(4).locator("td").nth(1)).toHaveText(T.history.acts["act:reviewed"]);
  await expect(page.locator("#historia-csv")).toBeVisible();
  expect(pedidos.map((p) => p.params)).toEqual([{ kb_id: KB }, { kb_id: KB, cursor: "2" }]);

  negar = true;
  await page.getByRole("button", { name: T.history.view }).click();
  const error = page.locator("#historia-error");
  await expect(error).toHaveText(`${T.page.errors["role_forbidden"] ?? ""} role_forbidden`);
  await expect(page.locator("#historia")).toBeHidden();
  await expect(page.locator("#historia-csv")).toBeHidden();
});

test("el registro entero: con el campo vacío, una fila por evento de la cadena", async ({
  page,
}) => {
  const pedidos = await demonio(page, (p) =>
    respuesta("events.json", p.params["cursor"] === "2" ? "page 2 (last)" : "page 1"),
  );
  await montarParte(page, "montarHistoria", null);
  await page.getByRole("button", { name: T.history.view }).click();
  await expect(page.locator("#seccion-historia[data-listo='1']")).toHaveCount(1);
  const eventos = ["page 1", "page 2 (last)"].flatMap(
    (n) => (respuesta("events.json", n)["result"] as Obj)["events"] as Obj[],
  );
  const filas = page.locator("#historia tbody tr");
  await expect(filas).toHaveCount(eventos.length);
  expect(await filas.evaluateAll((trs) => trs.map((tr) => tr.getAttribute("data-seq")))).toEqual(
    eventos.map((e) => String(e["seq"])),
  );
  await expect(page.locator("#historia-csv")).toBeVisible();
  await expect(page.locator("#historia-error")).toHaveText("");
  expect(pedidos.map((p) => p.params)).toEqual([{ kb_id: KB }, { kb_id: KB, cursor: "2" }]);
});

/**
 * La sección de la política, como la ve su propietario: montada, con «Ver» y nada pedido aún; al
 * pulsarlo, leída (kb/review.policy).
 */
async function abrirPolitica(page: Page): Promise<void> {
  await montarParte(page, "montarPolitica", "#seccion-politica:not([hidden])");
  await expect(page.locator("#politica-ver")).toHaveText(T.policy.show);
  await expect(page.locator("#seccion-politica[data-listo='1']")).toHaveCount(0);
  await page.locator("#politica-ver").click();
  await expect(page.locator("#seccion-politica[data-listo='1']")).toHaveCount(1);
}

/** La política leída (policy.json, la del propietario) con `cambios`, y `mas` en el resultado. */
const POLITICA_LEIDA = respuesta("policy.json", "the owner reads it");
function leida(cambios: Obj = {}, mas: Obj = {}): Obj {
  const res = POLITICA_LEIDA["result"] as Obj;
  return {
    ...POLITICA_LEIDA,
    result: { ...res, policy: { ...(res["policy"] as Obj), ...cambios }, ...mas },
  };
}
/** Leer la política nunca es un set_policy (antes sí: con solo kb_id, y el servidor lo registraba). */
const LECTURA = { method: "kb/review.policy", params: { kb_id: KB } };
function sinSetPolicyDeLectura(pedidos: readonly { method: string; params: Obj }[]): void {
  expect(
    pedidos.filter(
      (p) => p.method === "kb/review.set_policy" && Object.keys(p.params).length === 1,
    ),
  ).toEqual([]);
}

/** La política del ejemplo (set_policy.json) con `cambios`, como la contesta el demonio. */
const POLITICA_EJEMPLO = respuesta("set_policy.json", "turn review on");
function politicaContestada(cambios: Obj, event_id: string | null): Obj {
  const res = POLITICA_EJEMPLO["result"] as Obj;
  return {
    ...POLITICA_EJEMPLO,
    result: { event_id, policy: { ...(res["policy"] as Obj), ...cambios } },
  };
}

test("la política: el propietario la ve; el cambio se confirma (antes → después) y manda solo lo que cambió, con su motivo; una negativa, con su kind; el CSV, en español", async ({
  page,
}) => {
  let guardados = 0;
  const pedidos = await demonio(page, (p) => {
    if (p.method === "kb/review.policy") return leida();
    if (p.method !== "kb/review.set_policy") return PENDIENTE;
    const cambios = Object.fromEntries(
      Object.entries(p.params).filter(([k]) => k !== "kb_id" && k !== "reason"),
    );
    // El primer cambio, negado; el segundo, hecho.
    return ++guardados === 1
      ? respuesta("set_policy.json", "a named approver is not a person")
      : politicaContestada(cambios, "ev-0000000003");
  });
  await abrirPolitica(page);
  await expect(page.locator("#seccion-politica")).toBeVisible();
  await expect(page.locator("#h-politica")).toHaveText(T.policy.heading);
  await expect(page.locator("#politica thead th")).toHaveText(T.policy.columns);
  const aprobador = page.locator("#politica tbody tr").nth(2).locator("td");
  await expect(aprobador).toHaveText([
    T.policy.sections.approves,
    T.policy.performerKinds.group,
    "quality-approvers",
  ]);
  expect(pedidos.map((p) => p.params)).toEqual([{ kb_id: KB }]);

  await page.getByRole("button", { name: T.policy.change }).click();
  // El segundo factor solo se muestra: no se puede cambiar desde aquí.
  await expect(page.locator("#politica-approval_requires_mfa")).toBeChecked();
  await expect(page.locator("#politica-approval_requires_mfa")).toBeDisabled();
  await expect(page.locator("#politica-form")).toContainText(T.policy.mfaNote);
  const motivo = "Cambio de responsables.";
  await page.locator("#politica-motivo").fill(motivo);
  await page.getByRole("button", { name: T.policy.reviewChanges }).click();
  await expect(page.locator("#politica-form .error-lista").first()).toHaveText(
    T.policy.problems.no_change,
  );
  await page.locator("#politica-approvers-valor-0").fill("otros-aprobadores");
  await page.getByRole("button", { name: T.policy.reviewChanges }).click();
  await expect(page.locator(".politica-confirmacion li")).toHaveText([
    T.policy.changeLine(
      T.policy.fields.approvers,
      `${T.policy.performerKinds.group}: quality-approvers`,
      `${T.policy.performerKinds.group}: otros-aprobadores`,
    ),
  ]);
  // Nada se manda hasta confirmar.
  expect(pedidos).toHaveLength(1);
  const enviado = {
    method: "kb/review.set_policy",
    params: { kb_id: KB, reason: motivo, approvers: [{ group: "otros-aprobadores" }] },
  };
  await page.getByRole("button", { name: T.policy.save }).click();
  await expect(page.locator(".politica-confirmacion .error-lista")).toHaveText(
    `${T.page.errors["performer_not_person"] ?? ""} performer_not_person`,
  );
  expect(pedidos.at(-1)).toEqual(enviado);
  await expect(aprobador.nth(2)).toHaveText("quality-approvers");

  await page.getByRole("button", { name: T.policy.save }).click();
  await expect(page.locator("#politica-estado")).toHaveText(T.policy.saved("ev-0000000003"));
  expect(pedidos.at(-1)).toEqual(enviado);
  // Cada «Guardar» lee la política antes de mandar el cambio: la lectura, y dos veces (leer, cambiar).
  expect(pedidos).toEqual([LECTURA, LECTURA, enviado, LECTURA, enviado]);
  sinSetPolicyDeLectura(pedidos);
  await expect(aprobador.nth(2)).toHaveText("otros-aprobadores");
  await expect(page.locator("#politica-form")).toBeHidden();

  const descarga = page.waitForEvent("download");
  await page.getByRole("button", { name: T.policy.downloadCsvLabel }).click();
  const d = await descarga;
  expect(d.suggestedFilename()).toBe(`declaracion-permisos-${KB}.csv`);
  const bytes = await readFile(await d.path());
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  const lineas = bytes.subarray(3).toString("utf8").split("\r\n");
  expect(lineas[0]).toBe(REVISION_TEXT.es.policy.columns.join(","));
  expect(lineas).toContain("Aprueba,Grupo,otros-aprobadores");
});

test("la política: si otro la cambió desde que se leyó, «Guardar» no manda nada, pinta la de ahora y lo dice", async ({
  page,
}) => {
  let lecturas = 0;
  const pedidos = await demonio(page, (p) => {
    if (p.method !== "kb/review.policy") return PENDIENTE;
    // La primera lectura, la del ejemplo; la de antes de guardar, con otro aprobador (el de otra persona).
    return ++lecturas === 1 ? leida() : leida({ approvers: [{ group: "de-otra-persona" }] });
  });
  await abrirPolitica(page);
  await page.locator("#politica-cambiar").click();
  await page.locator("#politica-motivo").fill("Cambio de responsables.");
  await page.locator("#politica-approvers-valor-0").fill("otros-aprobadores");
  await page.getByRole("button", { name: T.policy.reviewChanges }).click();
  await page.getByRole("button", { name: T.policy.save }).click();
  await expect(page.locator("#politica-estado")).toHaveText(T.policy.changedMeanwhile);
  await expect(page.locator("#politica-form")).toBeHidden();
  await expect(page.locator("#politica tbody")).toContainText("de-otra-persona");
  // Solo las dos lecturas: el cambio no salió.
  expect(pedidos).toEqual([LECTURA, LECTURA]);
});

test("la política: quien no puede cambiarla la lee sin «Cambiar» (no es el propietario, o la KB es del demonio); a uno no propietario, cada grupo o miembro por su etiqueta", async ({
  page,
}) => {
  let contestar = respuesta("policy.json", "an approver who is not the owner reads it");
  const pedidos = await demonio(page, () => contestar);
  await abrirPolitica(page);
  await expect(page.locator("#politica")).toBeVisible();
  await expect(page.locator("#politica-cambiar")).toBeHidden();
  await expect(page.locator("#politica-csv")).toBeVisible();
  // MAE no le dice el grupo (null): su etiqueta.
  await expect(page.locator("#politica tbody tr").nth(2).locator("td")).toHaveText([
    T.policy.sections.approves,
    T.policy.performerKinds.label,
    "Quality approvers",
  ]);
  // Del demonio: el propietario lo lee, pero no se cambia por aquí.
  contestar = leida({}, { owner_kind: "daemon" });
  await abrirPolitica(page);
  await expect(page.locator("#politica")).toBeVisible();
  await expect(page.locator("#politica-cambiar")).toBeHidden();
  expect(pedidos).toEqual([LECTURA, LECTURA]);
});

test("la política: a quien no es miembro no se le muestra; otra negativa al leerla, sí, con su kind", async ({
  page,
}) => {
  let contestar = respuesta("policy.json", "not a member, or no such KB");
  await demonio(page, () => contestar);
  await abrirPolitica(page);
  await expect(page.locator("#seccion-politica")).toBeHidden();
  await expect(page.locator("#politica-error")).toHaveText("");

  contestar = {
    jsonrpc: "2.0",
    error: {
      code: -32603,
      message: "a fresh second factor is required",
      data: { kind: "mfa_required" },
    },
  };
  await abrirPolitica(page);
  await expect(page.locator("#seccion-politica")).toBeVisible();
  // Se arregla confirmando (step-up.ts): la negativa lleva el enlace, de vuelta a esta página.
  await expect(page.locator("#politica-error")).toHaveText(
    `${T.page.errors["mfa_required"] ?? ""} mfa_required ${T.page.confirmIdentity}`,
  );
  const volver = new URLSearchParams({ confirmar: "1", a: new URL(page.url()).pathname });
  await expect(page.locator("#politica-error a")).toHaveAttribute(
    "href",
    `/_/entrar?${volver.toString()}`,
  );
  await expect(page.locator("#politica-cambiar")).toBeHidden();
  await expect(page.locator("#politica")).toBeHidden();
});

for (const lang of ["en", "es"] as const) {
  test(`la página sigue el idioma de la interfaz (${lang}): lo estático de la plantilla, las filas, los actos y las tres secciones`, async ({
    page,
  }) => {
    const t = REVISION_TEXT[lang];
    await page.addInitScript(
      ([clave, valor]) => {
        localStorage.setItem(clave, valor);
      },
      [LANGUAGE_KEY, lang] as const,
    );
    await demonio(page, (p) =>
      p.method === "kb/review.in_force" ? respuesta("in_force.json", "page 1") : PENDIENTE,
    );
    await montar(page);
    await page.evaluate((kb) => {
      (
        globalThis as unknown as { pruebasRevision: PruebasRevision }
      ).pruebasRevision.montarListaMaestra(kb);
      (
        globalThis as unknown as { pruebasRevision: PruebasRevision }
      ).pruebasRevision.montarHistoria(kb);
    }, KB);
    await expect(page.locator("#seccion-en-vigor[data-listo='1']")).toHaveCount(1);
    await expect(page.locator("#revision h1")).toHaveText(t.page.title);
    await expect(page.locator("#h-pendientes")).toHaveText(t.page.pending);
    await expect(page.locator("#h-en-vigor")).toHaveText(t.inForce.heading);
    await expect(page.locator("#h-historia")).toHaveText(t.history.heading);
    // Tras la primera carga: con la clasificación (el ejemplo la trae, MAE #1325).
    await expect(page.locator("#en-vigor thead th")).toHaveText([
      ...t.inForce.columns,
      t.inForce.classification,
      t.inForce.actionsColumn,
    ]);
    await expect(page.locator("#historia thead th")).toHaveText(t.history.columns);
    await expect(page.locator("#en-vigor-csv")).toHaveText(t.inForce.downloadCsv);
    await expect(page.locator("#en-vigor-csv")).toHaveAttribute(
      "aria-label",
      t.inForce.downloadCsvLabel,
    );
    await expect(page.locator("#en-vigor-imprimir")).toHaveText(t.inForce.print);
    await expect(page.locator("#en-vigor-mas")).toHaveAttribute("aria-label", t.inForce.moreLabel);
    await expect(page.locator("#historia-form button[type='submit']")).toHaveText(t.history.view);
    await expect(page.locator("#historia-csv")).toHaveAttribute(
      "aria-label",
      t.history.downloadCsvLabel,
    );
    const s = page.locator("article[data-solicitud='rq-01a7c2']");
    await expect(s.locator("thead th")).toHaveText(Object.values(t.page.columns));
    await expect(s.locator("dt")).toHaveText([t.page.requestedBy, t.page.date, t.request.reason]);
    await expect(
      s.getByRole("button", { name: t.page.on(t.page.actions.aprobar, "PRO-3") }),
    ).toBeVisible();
    await expect(page.locator("#en-vigor tbody tr").nth(0)).toContainText(t.conditions.en_vigor);
  });
}

test("derogar, tras seguir con un motivo: una negativa que no es el freno no vuelve a ofrecer «hacerlo igual»; dice el kind y deja «Cancelar»", async ({
  page,
}) => {
  let derogaciones = 0;
  const pedidos = await demonio(page, (p) => {
    if (p.method === "kb/review.derogate") {
      derogaciones++;
      return derogaciones === 1
        ? respuesta("act.json", "the author record is incomplete")
        : respuesta("derogate.json", "nothing in force");
    }
    return respuesta("in_force.json", p.params["cursor"] === "c2" ? "page 2 (last)" : "page 1");
  });
  await montarParte(page, "montarListaMaestra", "#seccion-en-vigor[data-listo='1']");
  await page.getByRole("button", { name: T.page.on(T.inForce.derogate, "IT-3") }).click();
  const form = page.locator("#en-vigor-derogar");
  await form.getByLabel(T.page.reasonRequired).fill("Acordado en el comité");
  await page.getByRole("button", { name: T.page.confirm(T.inForce.derogate, "IT-3") }).click();
  const igual = page.getByRole("button", { name: T.page.anyway(T.inForce.derogate, "IT-3") });
  await form.getByLabel(T.page.overrideReason).fill("Sembrado sin autor");
  await igual.click();
  await expect(page.locator("#en-vigor-error-acto code")).toHaveText("invalid_transition");
  await expect(igual).toHaveCount(0);
  await expect(form.getByRole("button")).toHaveText([T.request.cancel]);
  expect(pedidos.filter((p) => p.method === "kb/review.derogate")).toHaveLength(2);
});

test("derogar desde la lista maestra: qué se deroga, motivo obligatorio, con efecto al confirmar; el bloqueo suave, con su motivo y otra hora", async ({
  page,
}) => {
  let derogaciones = 0;
  const pedidos = await demonio(page, (p) => {
    if (p.method === "kb/review.derogate") {
      derogaciones++;
      return derogaciones === 1
        ? respuesta("act.json", "the author record is incomplete")
        : respuesta("derogate.json", "derogate");
    }
    return respuesta("in_force.json", p.params["cursor"] === "c2" ? "page 2 (last)" : "page 1");
  });
  await montarParte(page, "montarListaMaestra", "#seccion-en-vigor[data-listo='1']");
  const antes = new Date().toISOString();
  await page.getByRole("button", { name: T.page.on(T.inForce.derogate, "IT-3") }).click();
  const form = page.locator("#en-vigor-derogar");
  await expect(form).toContainText(T.inForce.derogateWhat("IT-3", "2", "Receiving goods"));
  await expect(form).toContainText(T.inForce.derogateNow);
  const confirmar = page.getByRole("button", { name: T.page.confirm(T.inForce.derogate, "IT-3") });
  await expect(confirmar).toBeDisabled();
  await form.getByLabel(T.page.reasonRequired).fill("  Acordado en el comité del 3 de enero  ");
  await confirmar.click();
  // Autores no establecidos: el aviso, y no se sigue sin el motivo de la excepción.
  await expect(form.locator(".aviso-bloqueo")).toHaveText([T.page.blockWarnings.authors_unknown]);
  const igual = page.getByRole("button", { name: T.page.anyway(T.inForce.derogate, "IT-3") });
  await expect(igual).toBeDisabled();
  await form.getByLabel(T.page.overrideReason).fill("Sembrado sin autor");
  await igual.click();
  await expect(page.locator("#en-vigor-estado")).toHaveText(
    T.page.done(`${T.inForce.derogate} IT-3`),
  );
  await expect(form).toBeHidden();
  const derogadas = pedidos.filter((p) => p.method === "kb/review.derogate").map((p) => p.params);
  expect(derogadas).toHaveLength(2);
  const ms = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
  expect(derogadas[0]).toEqual({
    kb_id: KB,
    node_id: "3f2e6c40-8d91-4a3a-9c5e-4b7f8a9cadb3",
    effective_at: expect.stringMatching(ms) as unknown,
    reason: "Acordado en el comité del 3 de enero",
  });
  expect(derogadas[1]).toEqual({
    kb_id: KB,
    node_id: "3f2e6c40-8d91-4a3a-9c5e-4b7f8a9cadb3",
    effective_at: expect.stringMatching(ms) as unknown,
    reason: "Acordado en el comité del 3 de enero",
    acknowledge_unknown_authors: true,
    override_reason: "Sembrado sin autor",
  });
  // Con efecto al confirmar: nunca antes de abrir el formulario, y la del reenvío, de su momento.
  const [h0, h1] = derogadas.map((d) => String(d["effective_at"]));
  expect(h0 !== undefined && h0 >= antes).toBe(true);
  expect(h1 !== undefined && h0 !== undefined && h1 >= h0).toBe(true);
  // Hecho: la lista otra vez desde el principio.
  expect(pedidos.at(-1)).toEqual({ method: "kb/review.in_force", params: { kb_id: KB } });
});

test("derogar: la negativa del demonio se muestra con su kind, y se puede cancelar sin mandar nada", async ({
  page,
}) => {
  const pedidos = await demonio(page, (p) =>
    p.method === "kb/review.derogate"
      ? respuesta("derogate.json", "nothing in force")
      : respuesta("in_force.json", p.params["cursor"] === "c2" ? "page 2 (last)" : "page 1"),
  );
  await montarParte(page, "montarListaMaestra", "#seccion-en-vigor[data-listo='1']");
  await page.getByRole("button", { name: T.page.on(T.inForce.derogate, "PRO-1") }).click();
  await page.locator("#en-vigor-derogar").getByLabel(T.page.reasonRequired).fill("Ya no se usa");
  await page.getByRole("button", { name: T.page.confirm(T.inForce.derogate, "PRO-1") }).click();
  await expect(page.locator("#en-vigor-error-acto code")).toHaveText("invalid_transition");
  await page.getByRole("button", { name: T.request.cancel }).click();
  await expect(page.locator("#en-vigor-derogar")).toBeHidden();
  // Abrir y cancelar no manda nada.
  await page.getByRole("button", { name: T.page.on(T.inForce.derogate, "IT-3") }).click();
  await page.getByRole("button", { name: T.request.cancel }).click();
  expect(pedidos.filter((p) => p.method === "kb/review.derogate")).toHaveLength(1);
});

test("derogar: mientras va, quietos los «Derogar» de las filas y el motivo; lo hecho siempre recarga la lista", async ({
  page,
}) => {
  let soltar: () => void = () => undefined;
  const parada = new Promise<void>((r) => {
    soltar = r;
  });
  const pedidos = await demonio(page, (p) =>
    p.method === "kb/review.derogate"
      ? respuesta("derogate.json", "derogate")
      : respuesta("in_force.json", p.params["cursor"] === "c2" ? "page 2 (last)" : "page 1"),
  );
  // La derogación se queda parada hasta soltarla (la ruta más reciente atiende primero).
  await page.route("**/_/kb/review", async (r) => {
    const cuerpo = r.request().postDataJSON() as { method: string };
    if (cuerpo.method === "kb/review.derogate") await parada;
    await r.fallback();
  });
  await montarParte(page, "montarListaMaestra", "#seccion-en-vigor[data-listo='1']");
  await page.getByRole("button", { name: T.page.on(T.inForce.derogate, "IT-3") }).click();
  const motivo = page.locator("#en-vigor-derogar").getByLabel(T.page.reasonRequired);
  await motivo.fill("Ya no se usa");
  await page.getByRole("button", { name: T.page.confirm(T.inForce.derogate, "IT-3") }).click();
  await expect(
    page.getByRole("button", { name: T.page.on(T.inForce.derogate, "PRO-1") }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: T.page.on(T.inForce.derogate, "IT-3") }),
  ).toBeDisabled();
  await expect(motivo).toBeDisabled();
  await expect(page.getByRole("button", { name: T.request.cancel })).toBeDisabled();
  soltar();
  await expect(page.locator("#en-vigor-estado")).toHaveText(
    T.page.done(`${T.inForce.derogate} IT-3`),
  );
  await expect(
    page.getByRole("button", { name: T.page.on(T.inForce.derogate, "PRO-1") }),
  ).toBeEnabled();
  expect(pedidos.filter((p) => p.method === "kb/review.derogate")).toHaveLength(1);
  expect(pedidos.at(-1)).toEqual({ method: "kb/review.in_force", params: { kb_id: KB } });
});

/**
 * La página como la monta la app (leerPolitica: lee kb/review.policy), que pagina-revision no monta:
 * se importa la vista del servidor de pruebas y se monta sobre su #revision.
 */
async function montarLeyendoPolitica(page: Page): Promise<void> {
  await page.goto("/pruebas/navegador/pagina-revision.html");
  await expect(page.locator("body[data-preparada='1']")).toHaveCount(1);
  await page.evaluate(
    async ([ruta, kb]) => {
      const vista = (await import(ruta)) as typeof import("../../src/editor/revision-vista.ts");
      const raiz = document.getElementById("revision");
      if (raiz === null) throw new Error("falta #revision");
      vista.montarRevision(raiz, { kb, leerPolitica: true });
    },
    ["/src/editor/revision-vista.ts", KB] as const,
  );
  await expect(page.locator("#revision[data-listo='1']")).toHaveCount(1);
}

/** La negativa al autor (act.json), como la da MAE desde 0.14.343 con la regla suave: `acknowledgeable: true`. */
const NEGADA_AL_AUTOR = respuesta("act.json", "the caller edited this revision");

/** NEGADA_AL_AUTOR con lo que añade MAE #1330 a error.data: si se puede reconocer (y por qué no). */
function negadaDiciendo(datos: Obj): Obj {
  const error = NEGADA_AL_AUTOR["error"] as Obj;
  return { ...NEGADA_AL_AUTOR, error: { ...error, data: { ...(error["data"] as Obj), ...datos } } };
}

/** La misma negativa de un demonio de antes de 0.14.343: error.data no dice si se puede reconocer. */
const NEGADA_SIN_DECIR = (() => {
  const error = NEGADA_AL_AUTOR["error"] as Obj;
  const datos = Object.fromEntries(
    Object.entries(error["data"] as Obj).filter(([k]) => k !== "acknowledgeable"),
  );
  return { ...NEGADA_AL_AUTOR, error: { ...error, data: datos } };
})();

/** Con forbid_self_approval, MAE (desde 0.14.343) lo dice en la negativa misma. */
const NEGADA_SIN_EXCEPCION = negadaDiciendo({
  acknowledgeable: false,
  policy: "forbid_self_approval",
});

/** Sin excepción: el aviso con su kind, y en el formulario solo «Cancelar». */
async function soloCancelar(page: Page): Promise<void> {
  const s = page.locator("article[data-solicitud='rq-01a7c2']");
  await expect(s.locator("p.solicitud-error")).toHaveText(
    `${T.page.selfApprovalForbidden} author_cannot_approve`,
  );
  const formulario = s.locator(".solicitud-acto");
  await expect(formulario.getByRole("button")).toHaveText([T.request.cancel]);
  await expect(formulario.getByRole("button", { name: T.request.cancel })).toBeEnabled();
  await expect(formulario.locator("textarea")).toHaveCount(0);
}

test("sin excepción al segundo intento: «hacerlo igual» negado otra vez deja solo «Cancelar», y teclear no lo devuelve", async ({
  page,
}) => {
  const pedidos = await demonio(
    page,
    conLectura((p) => {
      if (p.method === "kb/review.policy") return leida({ forbid_self_approval: false });
      if (p.method === "kb/review.approve") return NEGADA_AL_AUTOR;
      return PENDIENTE_PRO1_EN_REVISION;
    }),
  );
  await montarLeyendoPolitica(page);
  await page.getByRole("button", { name: T.page.on(A.aprobar, "PRO-1") }).click();
  await page.getByRole("button", { name: T.page.confirm(A.aprobar, "PRO-1") }).click();
  const s = page.locator("article[data-solicitud='rq-01a7c2']");
  const igual = page.getByRole("button", { name: T.page.anyway(A.aprobar, "PRO-1") });
  await s.getByLabel(T.page.overrideReason).fill("Solo estaba yo de guardia");
  await igual.click();
  await soloCancelar(page);
  // Teclear (con el foco donde haya quedado, y tabulando) no devuelve nada. Sin espacios ni Intro,
  // que pulsarían «Cancelar» si tiene el foco.
  await page.keyboard.type("otromotivo");
  await page.keyboard.press("Tab");
  await page.keyboard.type("otromotivo");
  await soloCancelar(page);
  await expect(igual).toHaveCount(0);
  await expect(page.getByRole("button", { name: T.page.confirm(A.aprobar, "PRO-1") })).toHaveCount(
    0,
  );
  expect(pedidos.filter((p) => p.method === "kb/review.approve")).toHaveLength(2);
});

test("tras seguir con un motivo, una negativa que no es el freno (otro kind) no vuelve a ofrecer «hacerlo igual»: dice el kind y deja «Cancelar»", async ({
  page,
}) => {
  let aprobaciones = 0;
  const pedidos = await demonio(
    page,
    conLectura((p) => {
      if (p.method === "kb/review.approve") {
        aprobaciones++;
        return aprobaciones === 1
          ? respuesta("approve.json", "an author, not acknowledged")
          : respuesta("approve.json", "not on the approver list");
      }
      return PENDIENTE_PRO1_EN_REVISION;
    }),
  );
  await montar(page);
  const s = page.locator("article[data-solicitud='rq-01a7c2']");
  await page.getByRole("button", { name: T.page.on(A.aprobar, "PRO-1") }).click();
  await page.getByRole("button", { name: T.page.confirm(A.aprobar, "PRO-1") }).click();
  const igual = page.getByRole("button", { name: T.page.anyway(A.aprobar, "PRO-1") });
  await s.getByLabel(T.page.overrideReason).fill("Solo estaba yo de guardia");
  await igual.click();
  // MAE no lo hace por otra cosa que el freno: se dice con su kind, y no se ofrece otra vez.
  await expect(s.locator("p.solicitud-error")).toContainText("not_approver");
  await expect(igual).toHaveCount(0);
  const formulario = s.locator(".solicitud-acto");
  await expect(formulario.getByRole("button")).toHaveText([T.request.cancel]);
  await expect(formulario.getByRole("button", { name: T.request.cancel })).toBeEnabled();
  expect(pedidos.filter((p) => p.method === "kb/review.approve")).toHaveLength(2);
});

test("el interruptor encendido con la página abierta, con un demonio que no lo dice en la negativa: tras ella se lee otra vez la política y no se ofrece hacerlo igual", async ({
  page,
}) => {
  let lecturas = 0;
  const pedidos = await demonio(
    page,
    conLectura((p) => {
      if (p.method === "kb/review.policy") return leida({ forbid_self_approval: ++lecturas > 1 });
      if (p.method === "kb/review.approve") return NEGADA_SIN_DECIR;
      return PENDIENTE_PRO1_EN_REVISION;
    }),
  );
  await montarLeyendoPolitica(page);
  await page.getByRole("button", { name: T.page.on(A.aprobar, "PRO-1") }).click();
  await page.getByRole("button", { name: T.page.confirm(A.aprobar, "PRO-1") }).click();
  await soloCancelar(page);
  await expect(page.getByRole("button", { name: T.page.anyway(A.aprobar, "PRO-1") })).toHaveCount(
    0,
  );
  expect(pedidos.filter((p) => p.method === "kb/review.policy")).toEqual([LECTURA, LECTURA]);
  expect(pedidos.filter((p) => p.method === "kb/review.approve")).toHaveLength(1);
});

test("la negativa dice que no se puede reconocer (MAE #1330): sin excepción, aunque la política leída diga que sí, y sin leerla otra vez", async ({
  page,
}) => {
  const pedidos = await demonio(
    page,
    conLectura((p) => {
      if (p.method === "kb/review.policy") return leida({ forbid_self_approval: false });
      if (p.method === "kb/review.approve")
        return negadaDiciendo({ acknowledgeable: false, policy: "forbid_self_approval" });
      return PENDIENTE_PRO1_EN_REVISION;
    }),
  );
  await montarLeyendoPolitica(page);
  await page.getByRole("button", { name: T.page.on(A.aprobar, "PRO-1") }).click();
  await page.getByRole("button", { name: T.page.confirm(A.aprobar, "PRO-1") }).click();
  await soloCancelar(page);
  await expect(page.getByRole("button", { name: T.page.anyway(A.aprobar, "PRO-1") })).toHaveCount(
    0,
  );
  expect(pedidos.filter((p) => p.method === "kb/review.policy")).toEqual([LECTURA]);
  expect(pedidos.filter((p) => p.method === "kb/review.approve")).toHaveLength(1);
});

test("la negativa dice que se puede reconocer (MAE #1330): se ofrece hacerlo igual, aunque la política leída lo prohíba", async ({
  page,
}) => {
  const pedidos = await demonio(
    page,
    conLectura((p) => {
      if (p.method === "kb/review.policy") return leida({ forbid_self_approval: true });
      if (p.method === "kb/review.approve") return negadaDiciendo({ acknowledgeable: true });
      return PENDIENTE_PRO1_EN_REVISION;
    }),
  );
  await montarLeyendoPolitica(page);
  await page.getByRole("button", { name: T.page.on(A.aprobar, "PRO-1") }).click();
  await page.getByRole("button", { name: T.page.confirm(A.aprobar, "PRO-1") }).click();
  const s = page.locator("article[data-solicitud='rq-01a7c2']");
  await expect(s.getByLabel(T.page.overrideReason)).toBeVisible();
  await expect(page.getByRole("button", { name: T.page.anyway(A.aprobar, "PRO-1") })).toHaveCount(
    1,
  );
  expect(pedidos.filter((p) => p.method === "kb/review.policy")).toEqual([LECTURA]);
});

for (const caso of ["al primer intento", "al reconocerlo"] as const) {
  test(`derogar negado sin excepción ${caso} (acknowledgeable: false): no se ofrece derogar igual y solo queda «Cancelar»`, async ({
    page,
  }) => {
    let derogaciones = 0;
    const pedidos = await demonio(page, (p) => {
      if (p.method === "kb/review.derogate")
        return ++derogaciones === 1 && caso === "al reconocerlo"
          ? NEGADA_AL_AUTOR
          : NEGADA_SIN_EXCEPCION;
      return respuesta("in_force.json", "page 1");
    });
    await montarParte(page, "montarListaMaestra", "#seccion-en-vigor[data-listo='1']");
    await page.getByRole("button", { name: T.page.on(T.inForce.derogate, "IT-3") }).click();
    const form = page.locator("#en-vigor-derogar");
    await form.getByLabel(T.page.reasonRequired).fill("Ya no se usa");
    await page.getByRole("button", { name: T.page.confirm(T.inForce.derogate, "IT-3") }).click();
    if (caso === "al reconocerlo") {
      await form.getByLabel(T.page.overrideReason).fill("Solo estaba yo de guardia");
      await page.getByRole("button", { name: T.page.anyway(T.inForce.derogate, "IT-3") }).click();
    }
    await expect(page.locator("#en-vigor-error-acto")).toHaveText(
      `${T.page.selfApprovalForbidden} author_cannot_approve`,
    );
    await expect(form.getByRole("button")).toHaveText([T.request.cancel]);
    await expect(form.getByRole("button", { name: T.request.cancel })).toBeEnabled();
    await expect(form.locator("textarea")).toHaveCount(0);
    expect(pedidos.filter((p) => p.method === "kb/review.derogate")).toHaveLength(derogaciones);
    expect(derogaciones).toBe(caso === "al reconocerlo" ? 2 : 1);
  });
}

test("«Revisado» negado sin excepción: el aviso dice también que no puede revisarla", async ({
  page,
}) => {
  const pedidos = await demonio(page, (p) => {
    if (p.method === "kb/review.policy")
      return leida({ forbid_self_approval: true, required_acts: ["reviewed", "approved"] });
    if (p.method === "kb/review.act") return NEGADA_SIN_EXCEPCION;
    return PENDIENTE_PRO1_POR_REVISAR;
  });
  await montarLeyendoPolitica(page);
  await page.getByRole("button", { name: T.page.on(A.revisado, "PRO-1") }).click();
  await page.getByRole("button", { name: T.page.confirm(A.revisado, "PRO-1") }).click();
  await expect(page.locator("article[data-solicitud='rq-01a7c2'] p.solicitud-error")).toContainText(
    "review it, approve it or bring it into force",
  );
  await soloCancelar(page);
  expect(pedidos.filter((p) => p.method === "kb/review.act")).toHaveLength(1);
});

/** Como la app: la política leída (la del propietario, u otra) y el enlace a cada revisión. */
async function montarComoLaApp(page: Page): Promise<void> {
  await page.goto("/pruebas/navegador/pagina-revision.html");
  await expect(page.locator("body[data-preparada='1']")).toHaveCount(1);
  await page.evaluate((kb) => {
    (globalThis as unknown as { pruebasRevision: PruebasRevision }).pruebasRevision.montarComoLaApp(
      kb,
    );
  }, KB);
  await expect(page.locator("#revision[data-listo='1']")).toHaveCount(1);
}

const POLITICA_DEL_PROPIETARIO = respuesta("policy.json", "the owner reads it");

test("cada fila pendiente: el título congelado de su revisión y el enlace a leerla", async ({
  page,
}) => {
  const pedidos = await demonio(
    page,
    conLectura((p) =>
      p.method === "kb/review.policy"
        ? respuesta("policy.json", "an approver who is not the owner reads it")
        : PENDIENTE,
    ),
  );
  await montarComoLaApp(page);
  const fila = page.locator("tr[data-revision='rv-01a7c2-1']");
  await expect(fila.locator(".titulo-revision")).toHaveText("Purchasing");
  await expect(
    fila.getByRole("link", { name: T.page.on(T.page.readRevision, "PRO-1") }),
  ).toHaveAttribute("href", `/editor/k/${NODO_PRO1}?revision=rv-01a7c2-1`);
  await expect(page.locator(".titulo-revision")).toHaveText([
    "Purchasing",
    "Purchasing",
    "Purchasing",
  ]);
  expect(
    pedidos.filter((p) => p.method === "kb/query.get").map((p) => p.params["revision"]),
  ).toEqual(["rv-01a7c2-1", "rv-01a7c2-2", "rv-01a7c2-3"]);
  // Quien no es el propietario no puede poner códigos.
  await expect(page.locator("[data-accion='codigo']")).toHaveCount(0);
});

/** La solicitud del ejemplo con toda revisión aprobada, y el estado de cada documento. */
const TODA_APROBADA = ((): Obj => {
  const res = PENDIENTE["result"] as Obj;
  const [s] = res["requests"] as Obj[];
  const revisions = (s?.["revisions"] as Obj[]).map((r) => ({ ...r, state: "approved" }));
  return {
    ...PENDIENTE,
    result: { ...res, requests: [{ ...s, state: "approved", revisions, waiting_for: [] }] },
  };
})();
const estadoEsperando = (waiting_for: string): Obj => {
  const e = respuesta(
    "status.json",
    "approved under signed_pdf, waiting for its signed PDF before entry into force (O19)",
  );
  const res = e["result"] as Obj;
  return {
    ...e,
    result: { ...res, approved: { ...(res["approved"] as Obj), waiting_for } },
  };
};

test("poner en vigor: se ofrece si todo documento espera ese acto; confirmado, con su fecha de efecto", async ({
  page,
}) => {
  let negar = true;
  const pedidos = await demonio(page, (p) => {
    if (p.method === "kb/review.status") return estadoEsperando("enter_into_force");
    if (p.method === "kb/review.enter_into_force")
      return negar
        ? respuesta("enter_into_force.json", "one member not approved")
        : respuesta("enter_into_force.json", "set enters into force");
    return TODA_APROBADA;
  });
  await montar(page);
  const boton = page.getByRole("button", {
    name: T.page.on(A.publicar, "Purchasing procedures"),
  });
  await boton.click();
  // Sin fecha que elegir: con efecto el momento en que se confirma.
  await expect(page.locator("input[type=date]")).toHaveCount(0);
  const confirmar = page.getByRole("button", {
    name: T.page.confirm(A.publicar, "Purchasing procedures"),
  });
  await confirmar.click();
  await expect(page.locator("p.solicitud-error")).toHaveText(
    `${T.page.errors["set_incomplete"] ?? ""} set_incomplete`,
  );
  negar = false;
  await confirmar.click();
  await expect(page.getByRole("status")).toHaveText(
    T.page.done(`${A.publicar} Purchasing procedures`),
  );
  const enVigor = pedidos.filter((p) => p.method === "kb/review.enter_into_force").at(-1)?.params;
  expect(enVigor).toMatchObject({ kb_id: KB, request_id: "rq-01a7c2" });
  const efecto = Date.parse(String(enVigor?.["effective_at"]));
  expect(Math.abs(Date.now() - efecto)).toBeLessThan(60_000);
});

test("poner en vigor no se ofrece mientras un documento espera su PDF firmado", async ({
  page,
}) => {
  const pedidos = await demonio(page, (p) =>
    p.method === "kb/review.status" ? estadoEsperando("signed_pdf") : TODA_APROBADA,
  );
  await montar(page);
  await expect.poll(() => pedidos.filter((p) => p.method === "kb/review.status").length).toBe(1);
  await expect(page.locator("[data-accion='publicar']")).toHaveCount(0);
});

test("poner código: solo el propietario, con la forma y el prefijo de la KB; la negativa, con su kind", async ({
  page,
}) => {
  const res = PENDIENTE["result"] as Obj;
  const [s] = res["requests"] as Obj[];
  const revisions = (s?.["revisions"] as Obj[]).map((r) =>
    r["revision_id"] === "rv-01a7c2-2" ? { ...r, doc_code: null } : r,
  );
  const sinCodigo = { ...PENDIENTE, result: { ...res, requests: [{ ...s, revisions }] } };
  let negar = true;
  const pedidos = await demonio(
    page,
    conLectura((p) => {
      if (p.method === "kb/review.policy") return POLITICA_DEL_PROPIETARIO;
      if (p.method === "kb/review.set_code")
        return negar
          ? respuesta("set_code.json", "number already used for that prefix")
          : respuesta("set_code.json", "assign");
      return sinCodigo;
    }),
  );
  await montarComoLaApp(page);
  await expect(page.locator("[data-accion='codigo']")).toHaveCount(1);
  await page.getByRole("button", { name: T.page.on(T.page.setCode, "rv-01a7c2-2") }).click();
  const campo = page.getByLabel(T.page.codeLabel);
  const confirmar = page.getByRole("button", {
    name: T.page.confirm(T.page.setCode, "rv-01a7c2-2"),
  });
  await campo.fill("XX-2");
  await confirmar.click();
  await expect(page.locator("p.solicitud-error")).toHaveText(T.page.badCode);
  expect(pedidos.filter((p) => p.method === "kb/review.set_code")).toHaveLength(0);
  await campo.fill("PRO-2");
  await confirmar.click();
  await expect(page.locator("p.solicitud-error")).toHaveText(
    `${T.page.errors["doc_code_taken"] ?? ""} doc_code_taken`,
  );
  negar = false;
  await confirmar.click();
  await expect(page.getByRole("status")).toHaveText(T.page.done(`${T.page.setCode} PRO-2`));
  expect(pedidos.filter((p) => p.method === "kb/review.set_code").at(-1)?.params).toEqual({
    kb_id: KB,
    node_id: "2e1d5b3f-7c80-4f29-8b4d-3a6e7f8b9ca2",
    doc_code: "PRO-2",
  });
});
