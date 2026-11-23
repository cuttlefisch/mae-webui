// SPDX-License-Identifier: GPL-3.0-or-later
// El servicio de lectura, la capa de acceso. Sirve
// las páginas del almacén con una carcasa mínima, sin scripts; la presentación llega con el motor de
// MAE. Lo que sí es de aquí:
// - toda ruta con KB pasa por autorizar(sesion, kb): el almacén no se alcanza de otra forma;
// - sin acceso y no existe contestan lo mismo: el mismo estado, las mismas cabeceras y el mismo
//   cuerpo, que nunca repite la ruta pedida;
// - las cabeceras de seguridad en todas las respuestas;
// - solo HTML escapado o comprobado contra la lista cerrada (html.ts).
// Va detrás del proxy y su control de sesión. Por ahora, la sesión es la de la única persona
// (sesionDe).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { FueraDeLista } from "../mae-org/lista-cerrada.ts";
import type { Autorizador, KbAutorizada, Sesion } from "./acceso.ts";
import { comprobado, html, type HtmlSeguro } from "./html.ts";

/** Las cabeceras de seguridad, en todas las respuestas. */
export const CABECERAS: Readonly<Record<string, string>> = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; " +
    "connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; " +
    "object-src 'none'; require-trusted-types-for 'script'; trusted-types mae-cuerpo",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  // Todo va detrás de la sesión: nada en cachés compartidas.
  "Cache-Control": "private, no-cache",
};

export interface OpcionesServicio {
  autorizador: Autorizador;
  /**
   * El enlace «Editar» al editor: de la KB (sin `id`) o de un nodo. Sin él, las páginas no lo llevan.
   * Sale de la configuración del servicio, nunca de la petición.
   */
  editar?: (kb: string, id?: string) => string;
  /** La sesión de quien pide, o null si no hay (más adelante, de la cookie de sesión). */
  sesionDe(req: IncomingMessage): Sesion | null;
}

function carcasa(titulo: string, cuerpo: HtmlSeguro): HtmlSeguro {
  return html`<!doctype html>
    <html lang="es">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${titulo}</title>
      </head>
      <body>
        ${cuerpo}
      </body>
    </html> `;
}

/** La única respuesta para «no existe», «sin acceso» y «sin sesión»: la misma para todos. */
const NO_EXISTE = carcasa(
  "No existe",
  html`<main>
    <h1>No existe</h1>
    <p><a href="/">Inicio</a></p>
  </main>`,
);
const NO_SE_PUEDE_MOSTRAR = carcasa(
  "No se puede mostrar",
  html`<main>
    <h1>Esta página no se puede mostrar</h1>
    <p>Su contenido no pasó la comprobación del lector.</p>
  </main>`,
);

function responder(
  req: IncomingMessage,
  res: ServerResponse,
  estado: number,
  cuerpo: HtmlSeguro | null,
  extra: Record<string, string> = {},
): void {
  const texto = cuerpo?.texto ?? "";
  const cabeceras: Record<string, string> = { ...CABECERAS, ...extra };
  if (cuerpo !== null) {
    cabeceras["Content-Type"] = "text/html; charset=utf-8";
    cabeceras["Content-Length"] = String(Buffer.byteLength(texto));
  }
  res.writeHead(estado, cabeceras);
  res.end(req.method === "HEAD" ? undefined : texto);
}

const noExiste = (req: IncomingMessage, res: ServerResponse) => {
  responder(req, res, 404, NO_EXISTE);
};

/** Un tramo de ruta, descodificado; null si no se puede (y entonces la ruta no existe). */
function tramo(t: string): string | null {
  try {
    return decodeURIComponent(t);
  } catch {
    return null;
  }
}

const hrefKb = (kb: string) => `/${encodeURIComponent(kb)}/`;
const hrefNodo = (kb: string, id: string) => `/${encodeURIComponent(kb)}/${encodeURIComponent(id)}`;

async function inicio(o: OpcionesServicio, sesion: Sesion): Promise<HtmlSeguro> {
  const kbs = await o.autorizador.kbsDe(sesion);
  return carcasa(
    "Lector",
    html`<main>
      <h1>Tus KB</h1>
      <ul>
        ${kbs.map((k) => html`<li><a href="${hrefKb(k)}">${k}</a></li>`)}
      </ul>
    </main>`,
  );
}

/** El enlace «Editar», si el servicio lo tiene configurado. */
function editarEn(o: OpcionesServicio, kb: string, id?: string): HtmlSeguro {
  return o.editar ? html` <a id="mw-editar" href="${o.editar(kb, id)}">Editar</a>` : html``;
}

function indiceKb(o: OpcionesServicio, k: KbAutorizada): HtmlSeguro {
  const entradas = k
    .indice()
    .filter((e) => e.pagina)
    .sort((a, b) => a.titulo.localeCompare(b.titulo, "es") || a.id.localeCompare(b.id));
  return carcasa(
    k.kb,
    html`<main>
      <h1>${k.kb}</h1>
      <nav>${editarEn(o, k.kb)}</nav>
      <ul>
        ${entradas.map(
          (e) => html`<li><a href="${hrefNodo(k.kb, e.id)}">${e.titulo || e.id}</a></li>`,
        )}
      </ul>
    </main>`,
  );
}

/** La página de un nodo, o null si no la hay. Lanza FueraDeLista si el cuerpo no pasa la lista. */
function paginaNodo(o: OpcionesServicio, k: KbAutorizada, id: string): HtmlSeguro | null {
  const e = k.indice().find((x) => x.id === id);
  // pagina() vuelve a mirar el índice: una página solo se lee si el índice la tiene.
  const cuerpo = e?.pagina ? k.pagina(id) : null;
  if (e === undefined || cuerpo === null) return null;
  const aviso =
    e.estado === "al-dia"
      ? html``
      : html`<p role="status">
          Esta página no está al día${e.motivo ? html`: ${e.motivo}` : html``}.
        </p>`;
  return carcasa(
    e.titulo || e.id,
    html`<nav><a href="${hrefKb(k.kb)}">${k.kb}</a>${editarEn(o, k.kb, e.id)}</nav>
      <main>
        <h1>${e.titulo || e.id}</h1>
        ${aviso}
        <article>${comprobado(cuerpo)}</article>
      </main>`,
  );
}

/** /<id>: las KB de la sesión que tienen ese nodo con página (solo esas: nunca nombra otra). */
async function dondeEsta(o: OpcionesServicio, sesion: Sesion, id: string): Promise<string[]> {
  const en: string[] = [];
  for (const kb of await o.autorizador.kbsDe(sesion)) {
    const k = await o.autorizador.autorizar(sesion, kb);
    if (k?.indice().some((e) => e.id === id && e.pagina)) en.push(kb);
  }
  return en;
}

async function atender(
  o: OpcionesServicio,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (req.method !== "GET" && req.method !== "HEAD") {
    responder(req, res, 405, null, { Allow: "GET, HEAD" });
    return;
  }
  const sesion = o.sesionDe(req);
  if (sesion === null) {
    noExiste(req, res);
    return;
  }
  const ruta = (req.url ?? "/").split("?")[0] ?? "/";
  if (ruta === "/") {
    responder(req, res, 200, await inicio(o, sesion));
    return;
  }
  const partes = ruta.slice(1).split("/");
  // Lo propio del servicio cuelga de /_/; todavía no hay nada ahí.
  if (partes[0] === "_") {
    noExiste(req, res);
    return;
  }
  if (partes.length === 1) {
    const id = tramo(partes[0] ?? "");
    if (id === null || id === "") {
      noExiste(req, res);
      return;
    }
    const en = await dondeEsta(o, sesion, id);
    if (en.length === 0) {
      noExiste(req, res);
      return;
    }
    if (en.length === 1) {
      responder(req, res, 302, null, { Location: hrefNodo(en[0] ?? "", id) });
      return;
    }
    responder(
      req,
      res,
      200,
      carcasa(
        id,
        html`<main>
          <h1>${id}</h1>
          <p>Está en varias KB:</p>
          <ul>
            ${en.map((kb) => html`<li><a href="${hrefNodo(kb, id)}">${kb}</a></li>`)}
          </ul>
        </main>`,
      ),
    );
    return;
  }
  if (partes.length !== 2) {
    noExiste(req, res);
    return;
  }
  const kb = tramo(partes[0] ?? "");
  const id = tramo(partes[1] ?? "");
  if (kb === null || id === null || kb === "") {
    noExiste(req, res);
    return;
  }
  const k = await o.autorizador.autorizar(sesion, kb);
  if (k === null) {
    noExiste(req, res);
    return;
  }
  if (id === "") {
    responder(req, res, 200, indiceKb(o, k));
    return;
  }
  let pagina: HtmlSeguro | null;
  try {
    pagina = paginaNodo(o, k, id);
  } catch (e) {
    if (e instanceof FueraDeLista) {
      responder(req, res, 500, NO_SE_PUEDE_MOSTRAR);
      return;
    }
    throw e;
  }
  if (pagina === null) noExiste(req, res);
  else responder(req, res, 200, pagina);
}

/** El servidor HTTP del servicio (sin escuchar: quien lo arranca elige dónde, solo 127.0.0.1). */
export function crearServicio(o: OpcionesServicio): Server {
  return createServer((req, res) => {
    atender(o, req, res).catch((e: unknown) => {
      // Un fallo nuestro no dice nada de la KB: un 500 sin detalle, y el detalle a la consola.
      console.error("servicio:", e instanceof Error ? e.name : "error");
      if (!res.headersSent) responder(req, res, 500, null);
      else res.destroy();
    });
  });
}
