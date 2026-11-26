// SPDX-License-Identifier: GPL-3.0-or-later
// La vista de la revisión de una KB (la plantilla t-revisiones de app.html y revision-vista.ts) con las
// respuestas de los ejemplos de MAE (pruebas/datos/revisiones/), servidas por la prueba en
// /_/kb/review: la solicitud pendiente con sus filas y sus actos, rechazar con un motivo obligatorio
// (y la lista otra vez tras el acto), una negativa con su texto y su kind, y «Más» con el cursor. Los
// PDF: adjuntar el de la revisión (con su fuente), aprobar la huella leída con kb/query.get (en
// /_/kb/query), subir el firmado y anular uno. La lista maestra con su CSV, y la historia de una
// solicitud.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { ficherosRevision } from "../comun/datos-revisiones";
import type { PruebasRevision } from "./pagina-revision";

type Obj = Record<string, unknown>;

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

/** Lo que contesta el demonio de mentira por omisión a kb/query.get, o `otro` a lo demás. */
const conLectura =
  (otro: (p: Pedido) => Obj) =>
  (p: Pedido): Obj =>
    p.method === "kb/query.get" ? revisionLeida(p.params["revision"]) : otro(p);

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

async function montar(page: Page): Promise<void> {
  await page.goto("/pruebas/navegador/pagina-revision.html");
  await expect(page.locator("body[data-preparada='1']")).toHaveCount(1);
  await page.evaluate((kb) => {
    (globalThis as unknown as { pruebasRevision: PruebasRevision }).pruebasRevision.montar(kb);
  }, KB);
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
  await expect(filas.nth(0)).toHaveText(/PRO-1\s*Aprobada/);
  await expect(filas.nth(1)).toContainText("En revisión");
  await expect(filas.nth(1)).toContainText("aprobar: quality-approvers");
  await expect(filas.nth(0).locator("td.actos").getByRole("button")).toHaveCount(0);
  await expect(filas.nth(0).locator("td.pdf").getByRole("button")).toHaveText([
    "Subir el PDF firmado",
    "Anular un adjunto",
  ]);
  for (const i of [1, 2]) {
    await expect(filas.nth(i).locator("td.actos").getByRole("button")).toHaveText([
      "Aprobar",
      "Rechazar",
    ]);
    await expect(filas.nth(i).locator("td.pdf").getByRole("button")).toHaveText([
      "Adjuntar el PDF de la revisión",
      "Anular un adjunto",
    ]);
  }
  await expect(s.getByRole("button", { name: "Revisado" })).toHaveCount(0);
  await expect(s.getByRole("button", { name: "Retirar: Purchasing procedures" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Más" })).toBeHidden();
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
  await page.getByRole("button", { name: "Rechazar: PRO-2" }).click();
  const motivo = page.getByLabel("Motivo (obligatorio)");
  await expect(motivo).toBeFocused();
  const confirmar = page.getByRole("button", { name: "Confirmar: Rechazar PRO-2" });
  await expect(confirmar).toBeDisabled();
  await motivo.fill("   \n ");
  await expect(confirmar).toBeDisabled();
  await motivo.fill("  La sección 4 contradice el procedimiento.\n");
  await confirmar.click();
  // «Hecho» sale cuando ya llegó la lista nueva.
  await expect(page.getByRole("status")).toHaveText("Hecho: Rechazar PRO-2.");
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
  await page.getByRole("button", { name: "Aprobar: PRO-3" }).click();
  await page.getByRole("button", { name: "Confirmar: Aprobar PRO-3" }).click();
  const error = page.locator("article[data-solicitud='rq-01a7c2'] [role='alert']");
  await expect(error).toHaveText("No estás en la lista de aprobadores de esta KB. not_approver");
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
  const pedidos = await demonio(page, (p) => {
    if (p.method === "kb/review.status") return ESTADO_PRO1;
    if (p.method === "kb/review.attach_rendered_pdf")
      return respuesta("attach_rendered_pdf.json", "attach");
    return PENDIENTE_PRO1_EN_REVISION;
  });
  let soltar = (): void => undefined;
  await subidas(
    page,
    pedidos,
    new Promise<void>((r) => {
      soltar = r;
    }),
  );
  await montar(page);
  await page.getByRole("button", { name: "Adjuntar el PDF de la revisión: PRO-1" }).click();
  const confirmar = page.getByRole("button", {
    name: "Confirmar: Adjuntar el PDF de la revisión PRO-1",
  });
  await expect(confirmar).toBeDisabled();
  const bytes = Buffer.from("%PDF-1.7\n% el PDF de la revisión 1 de PRO-1\n%%EOF\n", "utf8");
  await page.getByLabel("PDF de la revisión", { exact: true }).setInputFiles(pdf(bytes));
  await confirmar.click();
  // Mientras sube: «Subiendo…», y nada de la solicitud se puede pulsar.
  const s = page.locator("article[data-solicitud='rq-01a7c2']");
  await expect(s.locator(".subida-progreso")).toHaveText("Subiendo…");
  await expect(confirmar).toBeDisabled();
  await expect(s.getByRole("button", { name: "Rechazar: PRO-2" })).toBeDisabled();
  await expect(s.getByRole("button", { name: "Cancelar" })).toBeDisabled();
  soltar();
  await expect(page.getByRole("status").first()).toHaveText(
    "Hecho: Adjuntar el PDF de la revisión PRO-1.",
  );
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  expect(pedidos).toEqual([
    { method: "kb/review.pending", params: { kb_id: KB } },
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
  const pedidos = await demonio(page, (p) => {
    if (p.method === "kb/review.status") return ESTADO_PRO1;
    if (p.method === "kb/review.attach_rendered_pdf")
      return respuesta("attach_rendered_pdf.json", "declared source is another revision's");
    return PENDIENTE_PRO1_EN_REVISION;
  });
  await subidas(page, pedidos);
  await montar(page);
  await page.getByRole("button", { name: "Adjuntar el PDF de la revisión: PRO-1" }).click();
  await page.getByLabel("PDF de la revisión", { exact: true }).setInputFiles(pdf(PDF_EJEMPLO));
  const confirmar = page.getByRole("button", {
    name: "Confirmar: Adjuntar el PDF de la revisión PRO-1",
  });
  await confirmar.click();
  const error = page.locator("article[data-solicitud='rq-01a7c2'] p.solicitud-error");
  await expect(error).toHaveText("Ese no es el texto congelado de esta revisión. source_mismatch");
  await expect(error.locator("code")).toHaveText("source_mismatch");
  await expect(confirmar).toBeEnabled();
  await expect(page.locator(".subida-progreso")).toHaveText("");
  expect(pedidos.map((p) => p.method)).toEqual([
    "kb/review.pending",
    "kb/review.status",
    "subida",
    "kb/review.attach_rendered_pdf",
  ]);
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
  const aprobar = page.getByRole("button", { name: "Aprobar: PRO-1" });
  await aprobar.click();
  await expect(s.locator("p.solicitud-error")).toHaveText(
    "Esa revisión no existe en esta KB. unknown_revision",
  );
  await expect(page.getByRole("button", { name: "Confirmar: Aprobar PRO-1" })).toHaveCount(0);

  leer = true;
  await aprobar.click();
  const nota = s.locator(".aprobacion-pdf");
  await expect(nota).toHaveText("Se aprueba el PDF 8f2e4d6c8a0b…");
  const huella = "8f2e4d6c8a0b2d4f6e8a0c2e4f6a8b0d2f4e6a8c0b2d4f6e8a0c2e4f6a8b0d2f";
  await expect(nota).toHaveAttribute("title", huella);
  await page.getByRole("button", { name: "Confirmar: Aprobar PRO-1" }).click();
  await expect(page.getByRole("status").first()).toHaveText("Hecho: Aprobar PRO-1.");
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
  await page.getByRole("button", { name: "Aprobar: PRO-1" }).click();
  await page.getByRole("button", { name: "Confirmar: Aprobar PRO-1" }).click();
  // Siendo autor: el aviso, y no se puede seguir sin motivo.
  await expect(s.locator(".aviso-bloqueo")).toHaveText([/^Eres autor de alguna revisión/]);
  const igual = page.getByRole("button", { name: "Aprobar igual: PRO-1" });
  await expect(igual).toBeDisabled();
  const motivo = s.getByLabel("Motivo (obligatorio; queda registrado)");
  await motivo.fill("  Solo estaba yo de guardia  ");
  await igual.click();
  // Sale el otro: los dos avisos, con el motivo puesto.
  await expect(s.locator(".aviso-bloqueo")).toHaveText([
    /^Eres autor de alguna revisión/,
    /^No se sabe quién escribió/,
  ]);
  await expect(motivo).toHaveValue("  Solo estaba yo de guardia  ");
  await igual.click();
  await expect(page.getByRole("status").first()).toHaveText("Hecho: Aprobar PRO-1.");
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
  await page.getByRole("button", { name: "Subir el PDF firmado: PRO-1" }).click();
  const confirmar = page.getByRole("button", { name: "Confirmar: Subir el PDF firmado PRO-1" });
  const fichero = page.getByLabel("PDF firmado", { exact: true });
  await fichero.setInputFiles(pdf(Buffer.alloc(10 * 1024 * 1024 + 1, 0x25), "grande.pdf"));
  await expect(page.locator(".subida-aviso")).toHaveText("El PDF pasa de 10 MiB: no se sube.");
  await expect(confirmar).toBeDisabled();
  await fichero.setInputFiles(pdf(PDF_EJEMPLO, "firmado.pdf"));
  await expect(page.locator(".subida-aviso")).toHaveText("");
  await confirmar.click();
  await expect(page.getByRole("status").first()).toHaveText("Hecho: Subir el PDF firmado PRO-1.");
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
  await page.getByRole("button", { name: "Anular un adjunto: PRO-1" }).click();
  const tipo = page.getByLabel("Adjunto", { exact: true });
  // Aprobada: por omisión, el firmado (el PDF de la revisión de una aprobación no se anula).
  await expect(tipo).toHaveValue("signed_pdf");
  await expect(tipo.locator("option")).toHaveText(["PDF de la revisión", "PDF firmado"]);
  const confirmar = page.getByRole("button", { name: "Confirmar: Anular un adjunto PRO-1" });
  await expect(confirmar).toBeDisabled();
  await page
    .getByLabel("Motivo (obligatorio)")
    .fill("  Wrong file: the scan of another procedure. ");
  await confirmar.click();
  await expect(page.getByRole("status").first()).toHaveText("Hecho: Anular un adjunto PRO-1.");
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
  const mas = page.getByRole("button", { name: "Más" });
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
  parte: "montarListaMaestra" | "montarHistoria",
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
    "En vigor",
    /2000/,
    "Approver",
    "acto en el sistema",
    "—",
  ]);
  await expect(filas.nth(1)).toContainText("Example Approver (importada)");
  await expect(page.locator("#en-vigor-mas")).toBeVisible();

  // El CSV pide antes la página que falta: no sale incompleto.
  const descarga = page.waitForEvent("download");
  await page.getByRole("button", { name: "Descargar CSV de la lista maestra" }).click();
  const d = await descarga;
  expect(d.suggestedFilename()).toBe(`lista-maestra-${KB}.csv`);
  const bytes = await readFile(await d.path());
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  const lineas = bytes.subarray(3).toString("utf8").split("\r\n");
  expect(lineas[0]).toBe(
    "Código,Título,Revisión,Estado,En vigor desde,Aprobado por,Registro de aprobación,Huella del PDF firmado (SHA-256)",
  );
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
  await page.getByRole("textbox", { name: "Solicitud" }).fill(" rq-01a7c2 ");
  await page.getByRole("button", { name: "Ver la historia" }).click();
  await expect(page.locator("#seccion-historia[data-listo='1']")).toHaveCount(1);
  const filas = page.locator("#historia tbody tr");
  await expect(filas).toHaveCount(2);
  await expect(filas.nth(0).locator("td")).toHaveText([
    /2000/,
    "Solicitud",
    "SHA256:Qm9vZXhhbXBsZXJlcXVlc3Rlcg",
    "rv-01a7c2-1, rv-01a7c2-2, rv-01a7c2-3",
    "Annual revision of the purchasing procedures.",
  ]);
  await expect(filas.nth(1).locator("td").nth(1)).toHaveText("Revisado");
  await expect(page.locator("#historia-csv")).toBeVisible();
  expect(pedidos.map((p) => p.params)).toEqual([{ kb_id: KB }, { kb_id: KB, cursor: "2" }]);

  negar = true;
  await page.getByRole("button", { name: "Ver la historia" }).click();
  const error = page.locator("#historia-error");
  await expect(error).toHaveText("Tu papel en esta KB no permite hacerlo. role_forbidden");
  await expect(page.locator("#historia")).toBeHidden();
  await expect(page.locator("#historia-csv")).toBeHidden();
});
