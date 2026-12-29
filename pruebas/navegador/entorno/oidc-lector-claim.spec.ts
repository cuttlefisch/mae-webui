// SPDX-License-Identifier: GPL-3.0-or-later
// Quien lee solo por el grupo del token al entrar (MAE #1294, ADR-117 enmienda 2; [directory] source =
// "claims"), como en un despliegue real: sin clave, sin ser miembro, la KB de solo lectura del demonio
// (`kb set-writers --none`, el espejo de un repositorio) se le lee por HTTPS (/_/kb/query, con su
// token): mis KB la dicen «via: directory», capabilities dice read_only, y la página llega con su
// título; nunca por /ws. Lo que no le toca (una KB que su grupo no lee, o una que no existe) contesta
// lo mismo (not_member, #1291) y sin título: el control de cada ausencia es la lectura que sí llega.
// Con npm run test:navegador:oidc, en los dos navegadores.
import { expect, test, type Page } from "@playwright/test";
import { GRUPO_DEMONIO } from "../../../desarrollo/authentik.ts";
import { origenLector } from "../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  filas,
  KB_LECTOR,
  PAGINAS_LECTOR,
} from "../../../desarrollo/demonio-lector.ts";
import { montarEntornoServidor, type EntornoServidor } from "./entorno-servidor.ts";
import { AUTHENTIK, irAEntrar, rellenarEntrada } from "./oidc-comun.ts";

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });
test.describe.configure({ mode: "default", timeout: 240_000 });

const ORIGEN = origenLector();
/** Otra KB del mismo demonio, que el grupo no lee (el control de lo que no le toca). */
const AJENA = "claim-ajena";
const NODO_AJENA = "ajena-portada";
const TITULO_AJENA = "Una página ajena";
let entorno: EntornoServidor | undefined;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  entorno = await montarEntornoServidor({
    origen: ORIGEN,
    topeSesionS: 600,
    lectoresPorClaim: { [KB_LECTOR]: [GRUPO_DEMONIO] },
    kbs: [
      {
        kb: AJENA,
        paginas: {
          [`${NODO_AJENA}.org`]: `:PROPERTIES:\n:ID: ${NODO_AJENA}\n:END:\n#+title: ${TITULO_AJENA}\n\nTexto.\n`,
        },
      },
    ],
  });
  // De solo lectura, como una réplica.
  await entorno.demonio.cli(["kb", "set-writers", "--kb-id", KB_LECTOR, "--none"]);
});
test.afterAll(async () => {
  await entorno?.cerrar();
});

/** Una consulta por la pasarela, con la sesión de la página (como la app). */
async function consulta(
  page: Page,
  method: string,
  params: Record<string, unknown>,
): Promise<{ estado: number; cuerpo: string }> {
  return page.evaluate(
    async ([m, p]) => {
      const r = await fetch("/_/kb/query", {
        method: "POST",
        headers: { "X-Mae-Web": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: m, params: p }),
      });
      return { estado: r.status, cuerpo: await r.text() };
    },
    [method, params] as const,
  );
}

test("solo por el grupo al entrar, sin clave ni alta: la KB de solo lectura del demonio se lee por HTTPS, con su título, nunca por /ws; lo que su grupo no lee, y lo que no existe, contestan lo mismo y sin título", async ({
  page,
}) => {
  if (entorno === undefined) throw new Error("el entorno no arrancó");
  const d = entorno.demonio;
  const usuario1 = await cuentaLector("usuario1");
  await desvincular(d, usuario1);
  expect(
    (await filas(d)).filter((f) => f.issuer === usuario1.iss && f.subject === usuario1.sub),
  ).toEqual([]);
  const sockets: string[] = [];
  page.on("websocket", (w) => sockets.push(w.url()));

  await irAEntrar(page, ORIGEN);
  await expect(page).toHaveURL(new RegExp(`^${AUTHENTIK}/`), { timeout: 30_000 });
  await rellenarEntrada(page, "usuario1", true);
  await expect(page).toHaveURL(`${ORIGEN}/_/`, { timeout: 30_000 });

  // Por donde se entra en un despliegue (MAE_WEB_INICIO=/kb/<kb>/): a quien lee la KB, también solo por
  // su grupo, lo lleva a la app; la portada, con sus páginas, y el enlace de una página, a ella.
  const { portada, otra } = PAGINAS_LECTOR;
  await page.goto(`${ORIGEN}/kb/${KB_LECTOR}/`);
  await expect(page).toHaveURL(new RegExp(`^${ORIGEN}/_/editor/${KB_LECTOR}/(?:\\?|$)`));
  await expect(page.locator("#vista").getByRole("link", { name: otra.titulo })).toBeVisible({
    timeout: 30_000,
  });
  await page.goto(`${ORIGEN}/kb/${KB_LECTOR}/${encodeURIComponent(portada.id)}`);
  await expect(page).toHaveURL(new RegExp(`/_/editor/${KB_LECTOR}/nodo/${portada.id}`));
  // La página: su título y su texto (en el marco aislado del cuerpo). Y desde ella, las consultas de
  // abajo: la página de la sesión (/_/) no deja hacer ninguna (su CSP es default-src 'none').
  await expect(page.locator("#vista h1")).toHaveText(portada.titulo, { timeout: 30_000 });
  await expect(
    page.frameLocator("#vista-previa iframe").getByRole("link", { name: "la otra página" }),
  ).toBeVisible({ timeout: 30_000 });
  // La columna de quien lee, con el grafo por HTTPS (kb/query.graph en una KB de solo lectura): la otra
  // página tiene a la portada entre sus retroenlaces. Las capacidades llegan tras el primer pintado (sin
  // clave, primero se la ve como de solo lo publicado): la columna se rehace con su fuente.
  await page.goto(`${ORIGEN}/kb/${KB_LECTOR}/${encodeURIComponent(otra.id)}`);
  await expect(page.locator("#vista h1")).toHaveText(otra.titulo, { timeout: 30_000 });
  await expect(page.locator("#retroenlaces li a")).toHaveText([portada.titulo], {
    timeout: 30_000,
  });
  await page.goto(`${ORIGEN}/kb/${KB_LECTOR}/${encodeURIComponent(portada.id)}`);
  await expect(page.locator("#vista h1")).toHaveText(portada.titulo, { timeout: 30_000 });

  // Mis KB: la del grupo, «via: directory» y viewer; la ajena, no.
  const mias = await consulta(page, "kb/query.my_kbs", {});
  expect(mias.estado).toBe(200);
  const kbs = (
    JSON.parse(mias.cuerpo) as { result: { kbs: { kb_id: string; via?: string; role?: string }[] } }
  ).result.kbs;
  expect(kbs.find((k) => k.kb_id === KB_LECTOR)).toMatchObject({
    via: "directory",
    role: "viewer",
  });
  expect(kbs.map((k) => k.kb_id)).not.toContain(AJENA);

  // capabilities, a ella: read_only (lo que la pasarela pide para dejar leer la copia de trabajo).
  const caps = await consulta(page, "kb/query.capabilities", { kb_id: KB_LECTOR });
  expect(caps.estado).toBe(200);
  expect(JSON.parse(caps.cuerpo)).toMatchObject({ result: { kb_id: KB_LECTOR, read_only: true } });

  // La copia de trabajo, como la pide la app. El control de las ausencias de abajo: lo que su grupo lee
  // llega, con su título.
  const leer = (kb_id: string, node_id: string, vista: Record<string, string> = {}) =>
    consulta(page, "kb/query.get", { kb_id, node_id, ...vista });
  const leida = await leer(KB_LECTOR, portada.id);
  expect(leida.estado).toBe(200);
  expect(leida.cuerpo).toContain(portada.titulo);
  // Lo que su grupo no lee, y una KB que no existe: lo mismo, y sin título. Por los dos caminos: la copia
  // de trabajo (la pasarela pregunta antes capabilities con el token de la persona, y si no, 403 suyo) y
  // la vista publicada (la contesta el demonio, con su negativa).
  const publicada = { view: "published" };
  for (const vista of [{}, publicada]) {
    const donde = JSON.stringify(vista);
    const ajena = await leer(AJENA, NODO_AJENA, vista);
    const noExiste = await leer("claim-no-existe", NODO_AJENA, vista);
    if (vista === publicada) expect(ajena.cuerpo, donde).toContain('"kind":"not_member"');
    else expect(ajena.estado, donde).toBe(403);
    expect(ajena.cuerpo, donde).not.toContain(TITULO_AJENA);
    expect([noExiste.estado, noExiste.cuerpo.replaceAll("claim-no-existe", AJENA)], donde).toEqual([
      ajena.estado,
      ajena.cuerpo,
    ]);
  }
  // La publicada de la KB que sí lee, sin revisión: 502 y sin título (la pasarela no da una copia de
  // trabajo por publicada, bff-pasarela.test.ts); no es la negativa de las otras.
  const sinRevision = await leer(KB_LECTOR, portada.id, publicada);
  expect(sinRevision.estado).toBe(502);
  expect(sinRevision.cuerpo).not.toContain(portada.titulo);
  expect(sinRevision.cuerpo).not.toContain("not_member");

  // Sigue en la página (no la llevó a «Termina de preparar tu cuenta») y no abrió /ws.
  await expect(page).toHaveURL(new RegExp(`/_/editor/${KB_LECTOR}/nodo/`));
  expect(sockets.filter((u) => new URL(u).pathname === "/ws")).toEqual([]);
  // Ni se creó una clave por leer.
  expect(
    (await filas(d)).filter((f) => f.issuer === usuario1.iss && f.subject === usuario1.sub),
  ).toEqual([]);
});
