// SPDX-License-Identifier: GPL-3.0-or-later
// La vuelta de una página nueva: una página creada en el navegador sale en la exportación de la KB
// (`kb export --new-pages`), y la revisión que la lleva se siembra encima (`kb seed --update`) sin
// `--discard-edits`: el repositorio de la KB queda como la KB, sin tirar nada de lo escrito en el navegador.
//
// Con el demonio de verdad y su CLI, en el orden de quien opera:
//   1. usuario1 crea la página (con su título) y escribe en ella; se guarda.
//   2. Con el demonio parado (kb export abre el almacén él solo), `kb export --new-pages new`: la página va a
//      new/<id>.org, con su ID, su título y lo escrito; las páginas sembradas salen igual que en el repositorio.
//   3. Esa exportación, como la revisión siguiente del repositorio (etiqueta v2): su prueba en seco no pide
//      `--discard-edits` (edits_hash nulo, would_apply), y la siembra con el plan_hash de la prueba en seco pasa.
//   4. Exportada otra vez: el fichero de la página, igual byte a byte. La siembra no le cambió nada.
//
// Qué demonio hace falta (MAE, leído en su código, 22/12):
//   - 0.14.330 no tiene --new-pages: falla en el paso 2.
//   - 0.14.333/0.14.334 exportan (#1311), pero la siembra cuenta la página como editada fuera de la semilla
//     (edited_outside_seed) y pide el token: falla en el paso 3.
//   - Con la adopción (#1316, en la versión siguiente a 0.14.334), pasa entera.
// Lo que no se prueba aquí (una página cuyo único cambio es una propiedad sale en el historial y se restaura)
// es de otra prueba.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { expect, test } from "@playwright/test";
import { abrirColumnaIzq } from "../columnas.ts";
import { origenLector } from "../../../desarrollo/bff.ts";
import {
  cuentaLector,
  desvincular,
  KB_LECTOR,
  vincular,
} from "../../../desarrollo/demonio-lector.ts";
import { TODO_GUARDADO } from "../../../src/editor/estado-conexion.ts";
import { CONTROLS_TEXT } from "../../../src/editor/textos-controles.ts";
import { editar } from "../editar.ts";
import { montarEntornoServidor, type EntornoServidor } from "./entorno-servidor.ts";
import { entrarComo } from "./flujos/sesion.ts";

const T = CONTROLS_TEXT.en;
const TITULO = "Página hecha en el navegador";
const CUERPO = "Escrito en el navegador, para la exportación.";
const CARPETA = "new";

test.use({ ignoreHTTPSErrors: true, launchOptions: { args: ["--ignore-certificate-errors"] } });

const ORIGEN = origenLector();
let entorno: EntornoServidor | undefined;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  entorno = await montarEntornoServidor({ origen: ORIGEN, topeSesionS: 600 });
  const d = entorno.demonio;
  if (d.editora === undefined) throw new Error("el demonio no tiene huella editora");
  await vincular(d, await cuentaLector("usuario1"), d.editora);
});
test.afterAll(async () => {
  // Con el demonio parado (paso 2), desvincular no llega a él: lo borra cerrar.
  await entorno?.cerrar();
});

/** Los ficheros de un árbol (ruta relativa → texto), sin .git. */
function arbol(raiz: string): Map<string, string> {
  const out = new Map<string, string>();
  const andar = (dir: string) => {
    for (const n of readdirSync(dir)) {
      if (n === ".git") continue;
      const p = join(dir, n);
      if (statSync(p).isDirectory()) andar(p);
      else out.set(relative(raiz, p), readFileSync(p, "utf-8"));
    }
  };
  andar(raiz);
  return out;
}

const git = (repo: string, args: string[]) =>
  execFileSync(
    "git",
    ["-C", repo, "-c", "user.name=lector", "-c", "user.email=lector@example.invalid", ...args],
    { encoding: "utf-8" },
  );

interface Seco {
  plan_hash: string;
  ok: boolean;
  update: {
    edits_hash: string | null;
    would_apply: boolean;
    edited_outside_seed: { node_id: string }[];
  };
}

// Estuvo en cuarentena del 25/12 al 28/12/2026 (incidencia #72 de GitHub): una vez de cinco se quedó en el
// paso 1. La causa: miraba al instante si «New page» se veía y, como no se ve hasta que la app sabe que
// quien entra puede escribir, plegaba la columna abierta. Ahora la abre por su estado (abrirColumnaIzq).
test("la página hecha en el navegador se exporta y su revisión se siembra encima sin --discard-edits", async ({
  page,
  context,
}) => {
  test.setTimeout(240_000);
  if (entorno === undefined) throw new Error("el entorno no arrancó");
  const d = entorno.demonio;

  // 1. usuario1 la crea y escribe en ella.
  await entrarComo(page, context, "usuario1", ORIGEN);
  await page.goto(`${ORIGEN}/_/editor/${KB_LECTOR}/`);
  await expect(page.locator("#estado")).toHaveAttribute("data-estado", "en-linea", {
    timeout: 30_000,
  });
  await abrirColumnaIzq(page, page.locator("#nueva-pagina"));
  await page.locator("#nueva-pagina").click();
  await page.locator("#titulo-nueva-pagina").fill(TITULO);
  await page.getByRole("button", { name: T.newPage.create, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/_/editor/${KB_LECTOR}/nodo/[0-9a-f-]{36}`), {
    timeout: 30_000,
  });
  const id = /\/nodo\/([0-9a-f-]{36})/.exec(page.url())?.[1];
  if (id === undefined) throw new Error(`sin id en ${page.url()}`);
  await editar(page);
  await page.locator(".cm-content").click();
  await page.keyboard.insertText(CUERPO);
  await expect(page.locator("#estado")).toHaveText(TODO_GUARDADO, { timeout: 30_000 });
  await page.close();
  await desvincular(d, await cuentaLector("usuario1"));

  // 2. Con el demonio parado, la exportación.
  await d.parar();
  const base = dirname(d.repo);
  const exportar = async (nombre: string) => {
    const out = join(base, nombre);
    await d.cli(["kb", "export", "--kb-id", KB_LECTOR, "--out", out, "--new-pages", CARPETA]);
    return out;
  };
  const uno = await exportar("exportacion-1");
  const fichero = join(uno, CARPETA, `${id}.org`);
  expect(existsSync(fichero), `la página, en ${CARPETA}/${id}.org`).toBe(true);
  const texto = readFileSync(fichero, "utf-8");
  expect(texto, "su ID").toContain(`:ID: ${id}`);
  expect(texto, "su título").toContain(`#+title: ${TITULO}`);
  expect(texto, "lo escrito").toContain(CUERPO);
  // Las sembradas, igual que en el repositorio: la exportación no reescribe lo que no cambió.
  const sembradas = arbol(d.repo);
  const exportadas = arbol(uno);
  for (const [ruta, t] of sembradas)
    expect(exportadas.get(ruta), `la sembrada ${ruta}, igual`).toBe(t);
  expect(
    [...exportadas.keys()].filter((r) => !sembradas.has(r)),
    "lo nuevo: sólo la página",
  ).toEqual([join(CARPETA, `${id}.org`)]);

  // 3. La exportación, como revisión v2; su prueba en seco y su siembra, sin --discard-edits.
  mkdirSync(join(d.repo, CARPETA), { recursive: true, mode: 0o700 });
  cpSync(fichero, join(d.repo, CARPETA, `${id}.org`));
  git(d.repo, ["add", "-A"]);
  git(d.repo, ["-c", "commit.gpgSign=false", "commit", "-qm", "la página nueva, exportada"]);
  git(d.repo, ["-c", "tag.gpgSign=false", "tag", "v2"]);
  const fuente = ["--git", d.repo, "--rev", "v2", "--kb-id", KB_LECTOR];
  // La prueba en seco sale con 1 si no se aplicaría, con su informe en la salida: se lee siempre.
  const enSeco = await d.cliCon(["kb", "seed", "--update", "--dry-run", ...fuente, "--json"]);
  let seco: Seco;
  try {
    seco = JSON.parse(enSeco.salida) as Seco;
  } catch {
    throw new Error(
      `la prueba en seco no dio JSON (código ${String(enSeco.codigo)}): ${enSeco.avisos.trim()}`,
    );
  }
  expect(seco.ok, "la prueba en seco, sin negativas").toBe(true);
  expect(
    seco.update.edited_outside_seed.map((e) => e.node_id),
    "nada editado fuera de la semilla que se fuera a tirar",
  ).toEqual([]);
  expect(seco.update.edits_hash, "sin token que dar").toBeNull();
  expect(seco.update.would_apply, "se aplicaría sin --discard-edits").toBe(true);
  expect(enSeco.codigo, "la prueba en seco sale con 0").toBe(0);
  await d.cli(["kb", "seed", "--update", ...fuente, "--plan-hash", seco.plan_hash]);

  // 4. Otra vez exportada: la página, igual byte a byte.
  const dos = await exportar("exportacion-2");
  expect(
    readFileSync(join(dos, CARPETA, `${id}.org`), "utf-8"),
    "la página, igual tras la siembra",
  ).toBe(texto);
});
