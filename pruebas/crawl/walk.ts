// SPDX-License-Identifier: GPL-3.0-or-later
// El recorrido del rastreo de lo servido, con una página que ya tiene la sesión del lector: lo
// usan el rastreo de verdad (crawl.spec.ts) y su prueba en el entorno, con una orden de mentira
// (pruebas/navegador/entorno/flujos/kb-espejo.spec.ts).
//
// Vuelca lo que mae-web sirve a esa sesión (el texto pintado del índice y de cada página de la lista,
// con lo que añade la app, y las respuestas JSON de la pasarela), de cada KB de la lista en su
// subdirectorio del volcado (<volcado>/<kb>/), y se lo da a la orden de las comprobaciones, una vez por
// KB y sobre su subdirectorio. Falla (una aserción) si quedó una página de la lista sin ver o sin
// pintar, si la lista no vino entera, si una respuesta no se pudo leer, o si un secreto quedó en el
// volcado; devuelve lo que dijo la orden de cada KB y el conjunto. Lo que imprime son cuentas y lo de
// la orden; nada del contenido.
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, type Page, type Response as PwResponse } from "@playwright/test";
import type { Pedir } from "../../src/editor/revisiones.ts";
import { llamarListaTrabajo } from "../../src/editor/solo-lectura.ts";
import {
  INDEX_FILE,
  reconcile,
  responseDisposition,
  pageFile,
  responseFile,
  verdictOf,
  type Verdict,
  kbDumpDir,
  overallVerdict,
} from "../../src/crawl/crawl.ts";

export interface CrawlOptions {
  /** El origen de mae-web (sin ruta). */
  baseUrl: string;
  /** Las KB que se recorren (sin repetir); cada una va a su subdirectorio del volcado. */
  kbs: string[];
  /** Un directorio propio y vacío. */
  dump: string;
  /** La orden de las comprobaciones; se le añade el volcado de cada KB como último argumento. */
  checker: string[];
  /** Lo que no puede quedar en el volcado: la contraseña de la cuenta y su semilla, en cada forma. */
  secrets: string[];
}

export interface KbCrawl {
  kb: string;
  verdict: Verdict;
  pages: number;
  responses: number;
  attachments: number;
}

export interface CrawlResult {
  /** Limpio solo si lo está cada KB (overallVerdict). */
  verdict: Verdict;
  perKb: KbCrawl[];
}

function write(dump: string, rel: string, bytes: string | Buffer): void {
  const file = join(dump, rel);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, bytes, { mode: 0o600, flag: "wx" });
}

function filesIn(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? filesIn(p) : [p];
  });
}

/**
 * Lo que sirve un documento, tal como lo ve quien lo lee: su título, el texto de cada nodo y los
 * atributos que llevan palabras (enlaces, títulos, textos alternativos, aria-*, data-*), y lo mismo
 * dentro de cada marco del mismo origen (la página pintada va en uno: vista-previa.ts). Sin el código
 * ni los estilos de la app (script, style, template): son los mismos para toda KB. Corre en la página.
 */
function servedText(): { texto: string; unreadFrames: number } {
  const parts: string[] = [];
  let unreadFrames = 0;
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);
  const ATTRIBUTE = /^(?:href|src|srcset|title|alt|placeholder|value|content|aria-.+|data-.+)$/i;
  const walk = (n: Node): void => {
    if (n.nodeType === Node.TEXT_NODE) {
      parts.push(n.textContent ?? "");
      return;
    }
    if (n.nodeType !== Node.ELEMENT_NODE && n.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
    if (n.nodeType === Node.ELEMENT_NODE) {
      const e = n as Element;
      if (SKIP.has(e.tagName.toUpperCase())) return;
      for (const a of Array.from(e.attributes)) if (ATTRIBUTE.test(a.name)) parts.push(a.value);
      if (e.shadowRoot !== null) walk(e.shadowRoot);
      if (e instanceof HTMLIFrameElement) {
        const d = e.contentDocument;
        if (d === null) unreadFrames++;
        else {
          parts.push(d.title);
          walk(d.documentElement);
        }
      }
    }
    for (const c of Array.from(n.childNodes)) walk(c);
  };
  parts.push(document.title);
  walk(document.documentElement);
  return { texto: parts.join("\n"), unreadFrames };
}

async function dumpText(page: Page, dump: string, rel: string): Promise<void> {
  const { texto, unreadFrames } = await page.evaluate(servedText);
  expect(unreadFrames, `${rel}: un marco que no se pudo leer`).toBe(0);
  write(dump, rel, texto);
}

interface KbCounts {
  pages: number;
  responses: number;
  attachments: number;
}

/** Recorre la KB `kb` con la sesión de `page` y vuelca lo servido en `dump` (su subdirectorio). */
async function crawlKb(
  page: Page,
  op: { baseUrl: string; kb: string; dump: string },
): Promise<KbCounts> {
  // Desde aquí, cada respuesta del servidor que lleva palabras va al volcado, tal cual.
  let n = 0;
  let attachments = 0;
  let noBody = 0;
  const writes: Promise<void>[] = [];
  const onResponse = (r: PwResponse): void => {
    const contentType = r.headers()["content-type"] ?? "";
    const d = responseDisposition(r.url(), op.baseUrl, contentType);
    if (d === "unchecked") attachments++;
    if (d !== "save") return;
    let rel: string;
    try {
      rel = responseFile(++n, contentType);
    } catch {
      // Más de las que caben en el volcado: no se vería todo.
      noBody++;
      return;
    }
    writes.push(
      r.body().then(
        (b) => {
          write(op.dump, rel, b);
        },
        () => {
          // Una redirección no tiene cuerpo; cualquier otra que no se pueda leer, cuenta.
          if (r.status() < 300 || r.status() >= 400) noBody++;
        },
      ),
    );
  };
  page.on("response", onResponse);

  // La lista, como la pide la app: con la sesión de esta página.
  const fetcher: Pedir = async (u, init) => {
    const r = await page.request.fetch(new URL(u, op.baseUrl).href, {
      method: init.method ?? "GET",
      headers: init.headers as Record<string, string>,
      data: init.body as string,
      maxRedirects: 0,
    });
    return new Response(new Uint8Array(await r.body()), {
      status: r.status(),
      headers: r.headers(),
    });
  };
  const { nodes, entera } = await llamarListaTrabajo(op.kb, fetcher);
  expect(entera, "la lista de la KB no vino entera").toBe(true);
  expect(nodes.length, "la KB no tiene páginas").toBeGreaterThan(0);

  // El índice, entero (data-listo: su lista ya puesta), y a qué páginas lleva: las mismas que la lista,
  // ni una menos ni una más (lo que un lector alcanza desde él).
  await page.goto(`${op.baseUrl}/_/editor/${op.kb}/`);
  await expect(page.locator('#solo-lectura-indice[data-listo="1"]')).toBeVisible({
    timeout: 60_000,
  });
  const PREFIX = `/_/editor/${op.kb}/nodo/`;
  const fromIndex = (
    await page
      .locator(".publicada-lista li a")
      .evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""))
  ).map((h) => {
    // Solo un enlace a una página, exacto: sin consulta ni fragmento; cualquier otro queda tal cual y
    // sale en «sobran».
    const u = new URL(h, op.baseUrl);
    return u.origin === op.baseUrl &&
      u.search === "" &&
      u.hash === "" &&
      u.pathname.startsWith(PREFIX)
      ? decodeURIComponent(u.pathname.slice(PREFIX.length))
      : h;
  });
  expect(new Set(fromIndex).size, "enlaces repetidos en el índice").toBe(fromIndex.length);
  expect(new Set(nodes.map((x) => x.node_id)).size, "ids repetidos en la lista").toBe(nodes.length);
  const { missing, extra } = reconcile(
    nodes.map((x) => x.node_id),
    fromIndex,
  );
  expect(missing, "páginas de la lista que el índice no enlaza").toEqual([]);
  expect(extra, "enlaces del índice que no son de la lista").toEqual([]);
  await dumpText(page, op.dump, INDEX_FILE);

  const seen: string[] = [];
  for (const { node_id } of nodes) {
    const rel = pageFile(node_id);
    await page.goto(`${op.baseUrl}${PREFIX}${encodeURIComponent(node_id)}`);
    // Pintada de verdad (vista-solo-lectura.ts y vista-previa.ts): data-pagina solo lo pone una página
    // que llegó; data-meta, la línea bajo el título ya resuelta; data-painted, el cuerpo ya escrito en
    // su marco (no antes de su load). Un fallo al componer no pone data-painted: la página no cuenta.
    const ready = page.locator(
      `#solo-lectura[data-pagina="${node_id}"][data-listo="1"]:has(.banda-solo-lectura[data-meta="1"]):has(#vista-previa iframe[data-painted="1"])`,
    );
    await expect(ready, `${rel}: la página no se pintó`).toBeAttached({ timeout: 60_000 });
    await dumpText(page, op.dump, rel);
    seen.push(node_id);
  }

  // Ninguna respuesta más al volcado: las que ya llegaron, escritas, antes de mirarlo.
  page.off("response", onResponse);
  await Promise.all(writes);
  expect(noBody, "respuestas que no se pudieron leer").toBe(0);
  expect(n, "ninguna respuesta de la pasarela").toBeGreaterThan(0);

  console.log(
    `rastreo ${op.kb}: ${String(seen.length)} página(s) y el índice, ${String(n)} respuesta(s); ` +
      `${String(attachments)} adjunto(s) sin mirar por dentro`,
  );
  return { pages: seen.length, responses: n, attachments };
}

/** Recorre las KB con la sesión de `page` y pasa lo servido de cada una a la orden. */
export async function crawl(page: Page, op: CrawlOptions): Promise<CrawlResult> {
  // El subdirectorio de cada KB, propio (0700), antes de nada: si un id no vale, no se escribe nada.
  const dirs = op.kbs.map((kb) => join(op.dump, kbDumpDir(kb)));
  expect(new Set(dirs).size, "KB repetidas").toBe(dirs.length);
  const counts: { kb: string; dir: string; counts: KbCounts }[] = [];
  for (const [i, kb] of op.kbs.entries()) {
    const dir = dirs[i] ?? "";
    mkdirSync(dir, { mode: 0o700 });
    counts.push({ kb, dir, counts: await crawlKb(page, { baseUrl: op.baseUrl, kb, dump: dir }) });
  }

  // Ningún secreto de la cuenta en todo lo volcado (no lo vería la orden: no son palabras de la KB). Por
  // bytes: la forma UTF-8 de cada uno, como quedaría escrito.
  const needles = op.secrets.filter((s) => s !== "").map((s) => Buffer.from(s, "utf8"));
  const withSecret = filesIn(op.dump).filter((f) => {
    const b = readFileSync(f);
    return needles.some((s) => b.includes(s));
  });
  if (withSecret.length > 0) {
    rmSync(op.dump, { recursive: true, force: true });
    mkdirSync(op.dump, { mode: 0o700 });
    throw new Error(
      `un secreto de la cuenta quedó en ${String(withSecret.length)} fichero(s): borrados`,
    );
  }

  // La orden, una vez por KB y sobre su subdirectorio.
  const [command, ...args] = op.checker;
  const perKb: KbCrawl[] = counts.map(({ kb, dir, counts: c }) => {
    const output = spawnSync(command ?? "", [...args, dir], {
      stdio: ["ignore", "inherit", "inherit"],
      timeout: 30 * 60_000,
      shell: false,
    });
    const verdict = verdictOf({
      status: output.status,
      signal: output.signal,
      ...(output.error === undefined ? {} : { error: output.error }),
    });
    return { kb, verdict, ...c };
  });
  return { verdict: overallVerdict(perKb), perKb };
}
