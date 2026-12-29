// SPDX-License-Identifier: GPL-3.0-or-later
// Una KB que el operador hace de solo lectura (MAE v0.14.299: `kb set-writers --none`;
// la réplica de un repositorio de publicación), de punta a punta: el demonio
// de verdad, el servidor y la app construida. No es un flujo del catálogo (docs/flujos.org): va con
// ellos porque necesita su entorno, y corre una vez por navegador, no en la matriz.
// Al final, la KB retirada por su operador (v0.14.303: `kb withdraw`/`kb restore`): la página
// fija en el índice y en una página, y de vuelta al devolverla.
// Y el rastreo de lo servido, sobre esta KB, con una orden de mentira: al final del fichero.
//
// Lo que pide la fijación de v0.14.299: antes de set-writers, la KB se escribe
// (una subida de un adjunto por la pasarela, aceptada) y kb/query.capabilities dice read_only false;
// después, read_only true, una escritura igual se niega con kb_read_only, y la app lo dice: «Read
// only» en la cabecera, sin «New page», la lista de la copia de trabajo y su página.
//
// La escritura es la subida (POST /_/kb/<kb>/blobs, la de los PDF de la revisión): es una de las que
// MAE niega (kb-writers/upload_read_only.json: 403, kind arriba) y la única que se ve desde la página
// sin el SharedWorker, donde va el WebSocket del editor.
//
// Y, en la misma KB, el enlace a un apartado en la forma de un sitio
// anterior: /<id del apartado>, una 301 a /kb/<kb>/<id>, abre su página en ese apartado (kb/query.get lo
// resuelve: ancla.ts; la 301, antiguas.ts).
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { origenLector } from "../../../../desarrollo/bff.ts";
import { cuentaLector, desvincular, vincular } from "../../../../desarrollo/demonio-lector.ts";
import { HEADER_TEXT } from "../../../../src/editor/textos-cabecera.ts";
import { montarEntornoServidor, type EntornoServidor } from "../entorno-servidor.ts";
import { entrarComo } from "./sesion.ts";
import { WITHDRAWN_TEXT } from "../../../../src/editor/retirada.ts";
import { editar } from "../../editar.ts";
import { TODO_GUARDADO } from "../../../../src/editor/estado-conexion.ts";
import { crawl } from "../../../crawl/walk.ts";

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });

/** La interfaz, en inglés (el idioma por omisión, ADR-0022). */
const H = HEADER_TEXT.en;
const ORIGEN = origenLector();
/** La KB que pasa a solo lectura: sembrada (del demonio, como la réplica), con Usuario 1 de editora. */
const KB_ESPEJO = "lector-espejo";
/**
 * La portada, con un id que no es «index»: la declara el operador ([oauth.site_home], MAE ADR-119
 * enmienda 2 B3), y la app la toma de home_node.
 */
const PORTADA = { id: "5e1ec70a-0000-4000-8000-0000000018a0", titulo: "Portada del espejo" };
const PAGINA = { id: "5e1ec70a-0000-4000-8000-0000000018a1", titulo: "Una página del espejo" };
/** Un apartado de PAGINA con su :ID:, tras bastante texto para que quede fuera de la vista al abrirla. */
const APARTADO = { id: "5e1ec70a-0000-4000-8000-0000000018a2", titulo: "Un apartado lejano" };
const RELLENO = Array.from(
  { length: 80 },
  (_, i) => `Párrafo ${String(i + 1)} del espejo, para que la página sea larga.`,
).join("\n\n");
const org = (p: { id: string; titulo: string }, texto: string, cajon = "") =>
  `:PROPERTIES:\n:ID: ${p.id}\n${cajon}:END:\n#+title: ${p.titulo}\n\n${texto}\n`;

let entorno: EntornoServidor | undefined;
const elEntorno = (): EntornoServidor => {
  if (entorno === undefined) throw new Error("el entorno no arrancó");
  return entorno;
};

test.beforeAll(async () => {
  test.setTimeout(240_000);
  entorno = await montarEntornoServidor({
    origen: ORIGEN,
    topeSesionS: 600,
    // Las direcciones de un sitio anterior: /<id> es de esta KB.
    kbPorOmision: KB_ESPEJO,
    kbs: [
      {
        kb: KB_ESPEJO,
        paginas: {
          // La línea bajo el título, de lo que pide la portada (la declarada, no «index»).
          "index.org": org(
            PORTADA,
            `Ver [[id:${PAGINA.id}][la página]].`,
            ":META_PROPERTIES: VIGENCIA\n",
          ),
          "pagina.org": org(
            PAGINA,
            `Un texto que solo cambia la siembra.\n\n${RELLENO}\n\n* ${APARTADO.titulo}\n:PROPERTIES:\n:ID: ${APARTADO.id}\n:END:\nEl texto del apartado.`,
            ":VIGENCIA: Vigente\n",
          ),
        },
        papel: "editor",
        portada: PORTADA.id,
      },
    ],
  });
  // Usuario 1, con la huella editora del demonio: editora de KB_ESPEJO.
  const editora = entorno.demonio.editora;
  if (editora === undefined) throw new Error("el demonio no tiene huella editora");
  await vincular(entorno.demonio, await cuentaLector("usuario1"), editora);
});
test.afterAll(async () => {
  if (entorno) await desvincular(entorno.demonio, await cuentaLector("usuario1"));
  await entorno?.cerrar();
});

/** kb/query.capabilities de KB_ESPEJO, por la pasarela, con la sesión de la página. */
async function capacidades(page: Page): Promise<Record<string, unknown>> {
  return page.evaluate(async (kb) => {
    const r = await fetch("/_/kb/query", {
      method: "POST",
      credentials: "same-origin",
      headers: { "X-Mae-Web": "1", "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "kb/query.capabilities",
        params: { kb_id: kb },
      }),
    });
    return (await r.json()) as Record<string, unknown>;
  }, KB_ESPEJO);
}

/** Sube un PDF nuevo (distinto cada vez) a KB_ESPEJO, por la pasarela: el estado y el cuerpo. */
async function subir(page: Page): Promise<{ estado: number; cuerpo: Record<string, unknown> }> {
  const bytes = Buffer.concat([
    Buffer.from("%PDF-1.4\n% "),
    Buffer.from(randomBytes(16).toString("hex")),
    Buffer.from("\n%%EOF\n"),
  ]);
  const digest = `sha-256=:${createHash("sha256").update(bytes).digest("base64")}:`;
  return page.evaluate(
    async ({ kb, datos, digest }) => {
      const r = await fetch(`/_/kb/${kb}/blobs`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "X-Mae-Web": "1", "Content-Type": "application/pdf", "Content-Digest": digest },
        body: new Uint8Array(datos),
      });
      let cuerpo: Record<string, unknown> = {};
      try {
        cuerpo = (await r.json()) as Record<string, unknown>;
      } catch {
        // Sin cuerpo JSON: el estado lo dice.
      }
      return { estado: r.status, cuerpo };
    },
    { kb: KB_ESPEJO, datos: [...bytes], digest },
  );
}

test("una KB que el operador hace de solo lectura: MAE niega la escritura (kb_read_only) y la app lo dice", async ({
  page,
  context,
  browserName,
}) => {
  test.setTimeout(240_000);
  const d = elEntorno().demonio;
  await entrarComo(page, context, "usuario1", ORIGEN);

  // La portada del operador llega tarde, con lo escrito en el editor sin guardar: no se monta la vista
  // otra vez (se perdería lo escrito y el cursor); solo cambian las migas (app.ts, queRepintar). Las
  // capacidades se retienen hasta haber escrito.
  let soltar: () => void = () => undefined;
  const retenidas = new Promise<void>((r) => {
    soltar = r;
  });
  await page.route(`${ORIGEN}/_/kb/query`, async (ruta) => {
    const m = (ruta.request().postDataJSON() as { method?: unknown } | null)?.method;
    if (m === "kb/query.capabilities") await retenidas;
    await ruta.fallback();
  });
  await page.goto(`${ORIGEN}/_/editor/${KB_ESPEJO}/nodo/${PAGINA.id}`);
  await editar(page);
  const editor = page.locator("#vista .cm-content");
  // Sin la portada del operador todavía, las migas no la llevan («index» no está en esta KB).
  await expect(page.locator("#migas")).not.toContainText(PORTADA.titulo);
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(" Antes de la portada.");
  await page.evaluate(() => {
    const e = document.querySelector("#vista .cm-content");
    if (e) (e as unknown as { marcaEspejo: boolean }).marcaEspejo = true;
  });
  soltar();
  // Llegaron y se aplicaron: las migas empiezan por la portada del operador.
  await expect(page.locator("#migas")).toContainText(PORTADA.titulo, { timeout: 30_000 });
  // El mismo editor (no se montó otra vez), con el foco, y el cursor donde estaba: lo siguiente va
  // justo detrás de lo escrito.
  expect(
    await page.evaluate(() => {
      const e = document.querySelector("#vista .cm-content");
      return (
        (e as unknown as { marcaEspejo?: boolean } | null)?.marcaEspejo === true &&
        document.activeElement === e
      );
    }),
  ).toBe(true);
  await page.keyboard.insertText(" Y después.");
  await expect(editor).toContainText("Antes de la portada. Y después.");
  // Guardado antes de seguir: lo de después hace la KB de solo lectura.
  await expect(page.locator("#estado")).toHaveText(TODO_GUARDADO, { timeout: 30_000 });
  await page.unroute(`${ORIGEN}/_/kb/query`);

  // Las lecturas y la subida van desde la app (su CSP deja connect-src 'self'); /_/, la página de la
  // sesión, no deja ninguna (default-src 'none'), y el navegador cortaría la petición antes de salir.
  await page.goto(`${ORIGEN}/_/editor/${KB_ESPEJO}/`);
  await expect(page.locator("#estado")).toHaveAttribute("data-estado", /.+/, { timeout: 30_000 });

  // Antes: se escribe, y no es de solo lectura (lo que hace que lo de después sea por set-writers).
  const antes = await capacidades(page);
  expect(antes["error"]).toBeUndefined();
  expect(antes["result"]).toMatchObject({ kb_id: KB_ESPEJO, read_only: false });
  const aceptada = await subir(page);
  expect(aceptada.estado, JSON.stringify(aceptada.cuerpo)).toBeLessThan(300);

  await d.cli(["kb", "set-writers", "--kb-id", KB_ESPEJO, "--none"]);

  // Después: read_only, y la misma escritura, negada con su tipo.
  const despues = await capacidades(page);
  expect(despues["result"]).toMatchObject({ kb_id: KB_ESPEJO, read_only: true });
  const negada = await subir(page);
  expect(negada.estado).toBe(403);
  expect(negada.cuerpo["kind"]).toBe("kb_read_only");

  // La app: el índice de la KB, de solo lectura.
  await page.goto(`${ORIGEN}/_/editor/${KB_ESPEJO}/`);
  await expect(page.locator("#estado")).toHaveAttribute("data-estado", "solo-lectura", {
    timeout: 30_000,
  });
  await expect(page.locator("#estado")).toContainText(H.readOnly);
  await expect(page.locator("#nueva-pagina")).toHaveAttribute("hidden", "");
  await expect(page.locator("#solo-lectura-indice")).toBeVisible();
  const enlaces = page.locator(".publicada-lista li a");
  await expect(enlaces).toHaveText([PORTADA.titulo, PAGINA.titulo]);

  // Y su página: el título en la banda, sin editor; debajo, lo que pide la portada que declara el
  // operador (home_node; con «index» fijo no saldría nada).
  await enlaces.filter({ hasText: PAGINA.titulo }).click();
  await expect(page.locator(".banda-solo-lectura h1")).toHaveText(PAGINA.titulo, {
    timeout: 30_000,
  });
  await expect(page.locator('.meta-propiedad[data-clave="VIGENCIA"]')).toContainText("Vigente", {
    timeout: 30_000,
  });
  await expect(page.locator("#vista .cm-content")).toHaveCount(0);
  await expect(page.locator("#nueva-pagina")).toHaveAttribute("hidden", "");

  // El enlace a un apartado de un sitio anterior (/<id>, el que se compartió), una 301 a la
  // forma del lector (/kb/<kb>/<id>), lleva a la app con ese id, y la app enseña la página que lo tiene,
  // en ese apartado: su principio ya no se ve.
  const antigua = await page.request.get(`${ORIGEN}/${APARTADO.id}`, { maxRedirects: 0 });
  expect([antigua.status(), antigua.headers()["location"]]).toEqual([
    301,
    `/kb/${KB_ESPEJO}/${APARTADO.id}`,
  ]);
  await page.goto(`${ORIGEN}/${APARTADO.id}`);
  await expect
    .poll(() => new URL(page.url()).pathname, { timeout: 30_000 })
    .toBe(`/_/editor/${KB_ESPEJO}/nodo/${APARTADO.id}`);
  await expect(page.locator("#solo-lectura")).toHaveAttribute("data-pagina", PAGINA.id, {
    timeout: 30_000,
  });
  await expect(page.locator(".banda-solo-lectura h1")).toHaveText(PAGINA.titulo);
  const marco = page.frameLocator("#vista-previa iframe");
  await expect(marco.locator(`section[id="id-${APARTADO.id}"] h1`)).toHaveText(APARTADO.titulo);
  await expect(marco.locator(`section[id="id-${APARTADO.id}"]`)).toBeInViewport();
  await expect(marco.getByText("Párrafo 1 del espejo,")).not.toBeInViewport();

  // «Copiar enlace» en el apartado: con el teclado, el botón de su encabezado copia la ruta del
  // lector del apartado. En Chromium se lee lo copiado; en Firefox, la marca de hecho del botón.
  if (browserName === "chromium")
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: ORIGEN });
  const copiar = marco.locator(`section[id="id-${APARTADO.id}"] > h1 > .copiar-apartado`);
  await expect(copiar).toHaveAttribute("aria-label", "Copy this section's link");
  await copiar.focus();
  await expect(copiar).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(copiar).toHaveAttribute("data-copiado", "1");
  if (browserName === "chromium")
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      `${ORIGEN}/kb/${KB_ESPEJO}/${APARTADO.id}`,
    );
  // Copiar no pliega el apartado (el botón está dentro de su encabezado).
  await expect(marco.locator(`section[id="id-${APARTADO.id}"]`)).not.toHaveAttribute(
    "data-plegada",
    "",
  );

  // Retirada por el operador (MAE v0.14.303 `kb withdraw`): el índice y la página son la página
  // fija, sin nada de la KB; `kb restore` la devuelve, y al recargar se lee como antes.
  await d.cli(["kb", "withdraw", "--kb-id", KB_ESPEJO, "--reason", "prueba de la app"]);
  for (const ruta of [`/_/editor/${KB_ESPEJO}/`, `/_/editor/${KB_ESPEJO}/nodo/${PAGINA.id}`]) {
    await page.goto(`${ORIGEN}${ruta}`);
    await expect(page.locator("#kb-retirada h1"), ruta).toHaveText(WITHDRAWN_TEXT.en.heading, {
      timeout: 30_000,
    });
    await expect(page.locator("#kb-retirada p"), ruta).toHaveText(WITHDRAWN_TEXT.en.text);
    await expect(
      page.locator(".banda-solo-lectura, #solo-lectura-indice, .cm-content"),
      ruta,
    ).toHaveCount(0);
    await expect(page.getByText(PAGINA.titulo), ruta).toHaveCount(0);
  }
  await d.cli(["kb", "restore", "--kb-id", KB_ESPEJO, "--reason", "prueba de la app"]);
  await page.goto(`${ORIGEN}/_/editor/${KB_ESPEJO}/`);
  await expect(page.locator("#solo-lectura-indice")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".publicada-lista li a")).toHaveText([PORTADA.titulo, PAGINA.titulo]);
  await expect(page.locator("#kb-retirada")).toHaveCount(0);
});

// El rastreo de lo servido (pruebas/crawl/walk.ts), sobre esta KB, con una orden de mentira
// en lugar de las comprobaciones externas (no están en este repositorio): apunta qué le llegó
// y sale con lo que se le pida. Lo que se mira es que al volcado llegue lo que la app pinta (el título
// del apartado, dentro del marco de la página; el valor de la línea bajo el título; el índice) y lo
// que da la pasarela, y que lo que diga la orden sea lo que diga el rastreo: 1 problemas, 0 limpio, 2
// sin comprobar. Solo en Chromium, como el rastreo de verdad (playwright.crawl.config.ts).
const FAKE_COMMAND = `
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
const [notes, exitCode, dump] = process.argv.slice(2);
const needles = JSON.parse(process.env.CRAWL_SEARCH ?? "[]");
const walk = (d) => readdirSync(d).flatMap((n) => {
  const p = join(d, n);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
const found = [];
for (const f of walk(dump)) {
  const t = readFileSync(f, "utf8");
  for (const b of needles) if (t.includes(b)) found.push(relative(dump, f) + " " + b);
}
writeFileSync(notes, found.sort().join("\\n"));
process.exit(Number(exitCode));
`;

test("el rastreo de lo servido: lo pintado y lo de la pasarela llegan a la orden, y manda lo que diga", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "el rastreo corre en Chromium");
  test.setTimeout(240_000);
  await elEntorno().demonio.cli(["kb", "set-writers", "--kb-id", KB_ESPEJO, "--none"]);
  await entrarComo(page, context, "usuario1", ORIGEN);
  const command = test.info().outputPath("fake-command.mjs");
  writeFileSync(command, FAKE_COMMAND);
  // Lo que solo está en lo pintado: el apartado sale del marco y «Vigente», de la línea bajo el
  // título; el id de la página, en las respuestas de la pasarela.
  process.env["CRAWL_SEARCH"] = JSON.stringify([
    APARTADO.titulo,
    "Vigente",
    PAGINA.titulo,
    PAGINA.id,
  ]);
  const round = async (exitCode: number) => {
    const dump = mkdtempSync(join(test.info().outputPath(), "dump-"));
    chmodSync(dump, 0o700);
    const notes = test.info().outputPath(`notes-${String(exitCode)}.txt`);
    const r = await crawl(page, {
      baseUrl: ORIGEN,
      kbs: [KB_ESPEJO],
      dump,
      checker: [process.execPath, command, notes, String(exitCode)],
      secrets: [],
    });
    return { r, notes: readFileSync(notes, "utf8").split("\n") };
  };
  try {
    const withProblems = await round(1);
    expect(withProblems.r).toMatchObject({ verdict: "problems" });
    expect(withProblems.r.perKb).toMatchObject([{ kb: KB_ESPEJO, verdict: "problems", pages: 2 }]);
    expect(withProblems.notes).toEqual(
      expect.arrayContaining([
        `paginas/${PAGINA.id}.txt ${APARTADO.titulo}`,
        `paginas/${PAGINA.id}.txt Vigente`,
        `indice.txt ${PAGINA.titulo}`,
      ]),
    );
    expect(withProblems.notes.some((l) => /^respuestas\/\d{6}\.json /.test(l))).toBe(true);
    expect((await round(0)).r.verdict).toBe("clean");
    expect((await round(2)).r.verdict).toBe("unchecked");
  } finally {
    delete process.env["CRAWL_SEARCH"];
  }
});
