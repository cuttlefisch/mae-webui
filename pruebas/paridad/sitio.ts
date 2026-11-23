// SPDX-License-Identifier: GPL-3.0-or-later
// El sitio que juzga la batería de paridad (ADR-0019; la lista de paridad, §4.2): o una URL que ya se
// sirve (PARIDAD_SITIO_URL), o un directorio construido que se sirve aquí, en el bucle local, de solo
// lectura (PARIDAD_SITIO_DIR). Con direcciones limpias, como las del sitio de referencia: /a/b sirve
// a/b.html, y /a/ sirve a/index.html.
import { readFileSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, resolve, sep } from "node:path";

const TIPOS: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".xml": "application/xml",
  ".wasm": "application/wasm",
};

function fichero(raiz: string, ruta: string): string | null {
  let rel: string;
  try {
    rel = decodeURIComponent(ruta.split("?")[0] ?? "/");
  } catch {
    return null;
  }
  const base = resolve(raiz);
  const candidatos = rel.endsWith("/")
    ? [join(rel, "index.html")]
    : [rel, `${rel}.html`, join(rel, "index.html")];
  for (const c of candidatos) {
    const f = resolve(base, normalize(`.${sep}${c}`));
    if (f !== base && !f.startsWith(base + sep)) return null;
    try {
      if (statSync(f).isFile()) return f;
    } catch {
      // el siguiente candidato
    }
  }
  return null;
}

/** Sirve `raiz` en 127.0.0.1, en un puerto libre; devuelve su origen y cómo pararlo. */
export async function servir(
  raiz: string,
): Promise<{ origen: string; parar: () => Promise<void> }> {
  const servidor: Server = createServer((req, res) => {
    const f = fichero(raiz, req.url ?? "/");
    if (f === null || (req.method !== "GET" && req.method !== "HEAD")) {
      const no = fichero(raiz, "/404");
      res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
      res.end(no ? readFileSync(no) : "no existe");
      return;
    }
    res.writeHead(200, { "Content-Type": TIPOS[extname(f)] ?? "application/octet-stream" });
    res.end(req.method === "HEAD" ? undefined : readFileSync(f));
  });
  await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
  const { port } = servidor.address() as AddressInfo;
  return {
    origen: `http://127.0.0.1:${String(port)}`,
    parar: () =>
      new Promise((ok) =>
        servidor.close(() => {
          ok();
        }),
      ),
  };
}

/**
 * El sitio de esta ejecución: una URL dada, o el directorio servido aquí. Sin ninguno, null. `origen`
 * es la base de las páginas: el origen, más la ruta de la URL dada si la lleva (la del candidato:
 * /kb/<kb-id>, donde cada página es <base>/<id>). Lo que mira si una petición es del sitio compara
 * con new URL(origen).origin.
 */
export async function sitio(): Promise<{ origen: string; parar: () => Promise<void> } | null> {
  const url = process.env["PARIDAD_SITIO_URL"];
  if (url) {
    const u = new URL(url);
    return { origen: (u.origin + u.pathname).replace(/\/+$/, ""), parar: () => Promise.resolve() };
  }
  const dir = process.env["PARIDAD_SITIO_DIR"];
  return dir ? servir(dir) : null;
}
