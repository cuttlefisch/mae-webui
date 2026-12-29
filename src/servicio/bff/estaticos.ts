// SPDX-License-Identifier: GPL-3.0-or-later
// El editor, servido por el servidor (npm run construir:editor deja dist-editor/): sus dos páginas en las
// rutas del editor (ADR-0020; src/editor/rutas.ts), la carcasa (app.html) en las de sus vistas y la de
// la clave (clave.html) en /_/editor/<kb>/clave, y lo demás en /assets/, con su huella en el nombre.
// Las páginas no se sirven en su propia ruta (/src/editor/…): solo en las del editor. Así el
// SharedWorker, /ws y /_/ son del mismo origen que las páginas, y la cookie de la sesión no sale de él.
//
// Lo que se cuida aquí:
// - todo se lee al arrancar, a memoria: lo que se sirve es exactamente lo que había entonces, y una
//   ruta solo es una de ellas, tal cual (sin descodificar, sin «..», sin carpetas, sin enlaces
//   simbólicos: uno, o un fichero de un tipo que no está en la lista, para el arranque);
// - solo GET y HEAD; el tipo, por la extensión, de una lista cerrada, con nosniff;
// - la CSP del editor en todas las respuestas (también en la del SharedWorker y la del Worker, que la
//   toman de la suya): solo lo propio, y WebAssembly (mae-org y mae-crypto) con 'wasm-unsafe-eval';
//   estilos propios y en línea ('unsafe-inline': CodeMirror pone los suyos en <style>, y el marco de la
//   vista previa hereda esta CSP; un estilo inyectado no puede sacar nada, porque img-src, connect-src
//   y lo demás solo dejan el propio origen);
//   ningún marco, ninguna base, y los formularios solo al propio origen (salir, POST /_/salir); y
//   Trusted Types en todo sumidero de guion o de HTML, con solo las dos políticas del editor
//   (src/editor/confianza.ts): con la clave abierta, un script inyectado podría hacer firmar (ADR-0017).
//   La carcasa, además, la de Lit, «lit-html», con la que Web Awesome escribe sus plantillas
//   (src/componentes/web-awesome.ts): solo ella carga Lit, que
//   crea la política al cargar, antes que nadie; sin 'allow-duplicates', nadie la vuelve a crear. En
//   las demás respuestas (la página de la clave, los guiones de los Worker) ese nombre no se admite: allí
//   nadie la crea, y un guion inyectado podría crearla él, sin comprobar nada;
// - lo de /assets/ lleva su huella: inmutable; una página se vuelve a pedir siempre (no-cache).
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, relative, sep } from "node:path";
import { entrarDesde, volverA } from "./volver.ts";
import { PATRON_KB_ID } from "../../comun/ids.ts";

/** La CSP de lo que sirve el editor. */
export const CSP_EDITOR =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; " +
  "connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; base-uri 'none'; " +
  "form-action 'self'; frame-ancestors 'none'; require-trusted-types-for 'script'; " +
  "trusted-types default mae-web-vista-previa";

/** La CSP de la carcasa (app.html): la del editor y, además, la política de Lit (Web Awesome). */
export const CSP_CARCASA = `${CSP_EDITOR} lit-html`;

/** Los tipos que se sirven, por extensión: ninguno más. */
export const TIPOS: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
};

/** La carcasa del editor y la página de la clave, en la construcción (y en Vite). */
export const PAGINA_CARCASA = "/src/editor/app.html";
export const PAGINA_CLAVE = "/src/editor/clave.html";

/** Una ruta del editor (ADR-0020): /_/editor/<kb-id>/ y lo que sigue. */
const RUTA_EDITOR = new RegExp(
  `^/_/editor/${PATRON_KB_ID}/(?:revisiones|plantas|clave|nodo/([^/]+))?$`,
);

/**
 * La página que se sirve en la ruta `ruta` (el pathname, sin consulta): la de la clave en
 * /_/editor/<kb>/clave, la carcasa en las demás rutas del editor (el índice, un nodo y la revisión), o
 * null si no es una ruta del editor. Lo mismo que src/editor/rutas.ts (leerRuta), que lo comprueba una
 * prueba; aquí sin el código del navegador.
 */
export function paginaDelEditor(ruta: string): string | null {
  const m = RUTA_EDITOR.exec(ruta);
  if (m === null) return null;
  const nodo = m[1];
  if (nodo !== undefined) {
    try {
      if (decodeURIComponent(nodo) === "") return null;
    } catch {
      return null;
    }
  }
  return ruta.endsWith("/clave") && nodo === undefined ? PAGINA_CLAVE : PAGINA_CARCASA;
}

/**
 * La forma canónica de una ruta del editor, la que arma src/editor/rutas.ts (rutaDe): el id del nodo,
 * descodificado y codificado entero otra vez. null si no es una ruta del editor (paginaDelEditor).
 */
export function rutaDelEditor(ruta: string): string | null {
  if (paginaDelEditor(ruta) === null) return null;
  const nodo = RUTA_EDITOR.exec(ruta)?.[1];
  if (nodo === undefined) return ruta;
  return ruta.slice(0, ruta.length - nodo.length) + encodeURIComponent(decodeURIComponent(nodo));
}

/** La carpeta de lo que lleva huella en el nombre. */
const CON_HUELLA = "/assets/";

interface Fichero {
  cuerpo: Buffer;
  tipo: string;
  inmutable: boolean;
}

/** Los ficheros de `dir`, por su ruta (con «/» delante), o un error si hay algo que no se sirve. */
export function leerConstruccion(dir: string): Map<string, Fichero> {
  const ficheros = new Map<string, Fichero>();
  const recorrer = (d: string) => {
    for (const nombre of readdirSync(d)) {
      const ruta = join(d, nombre);
      const st = lstatSync(ruta);
      if (st.isSymbolicLink())
        throw new Error(`la construcción del editor tiene un enlace: ${ruta}`);
      if (st.isDirectory()) {
        recorrer(ruta);
        continue;
      }
      if (!st.isFile()) throw new Error(`la construcción del editor tiene algo raro: ${ruta}`);
      const punto = nombre.lastIndexOf(".");
      const tipo = punto > 0 ? TIPOS[nombre.slice(punto)] : undefined;
      if (tipo === undefined)
        throw new Error(`la construcción del editor tiene un tipo que no se sirve: ${ruta}`);
      const url = `/${relative(dir, ruta).split(sep).join("/")}`;
      // Solo rutas que el navegador pide tal cual (sin nada que codificar).
      if (!/^(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]*)+$/.test(url))
        throw new Error(`la construcción del editor tiene un nombre que no se sirve: ${url}`);
      ficheros.set(url, {
        cuerpo: readFileSync(ruta),
        tipo,
        inmutable: url.startsWith(CON_HUELLA),
      });
    }
  };
  recorrer(dir);
  if (![...ficheros.keys()].some((u) => u.endsWith(".html")))
    throw new Error(`la construcción del editor no tiene ninguna página: ${dir}`);
  return ficheros;
}

export interface Estaticos {
  /** Si la petición es de un fichero del editor (y ya se contestó). */
  atender(req: IncomingMessage, res: ServerResponse): boolean;
}

export interface OpcionesEstaticos {
  /**
   * Si la petición trae una sesión viva. Con esto, una página del editor sin sesión no se sirve: se va
   * a entrar (`entrar`, /_/entrar) con esa misma página como vuelta, y la respuesta de una página
   * depende de la cookie (Vary). Sin esto (el servidor de Vite), las páginas se sirven siempre.
   */
  conSesion?: (req: IncomingMessage) => boolean;
  entrar?: string;
}

export function crearEstaticos(dir: string, op: OpcionesEstaticos = {}): Estaticos {
  const ficheros = leerConstruccion(dir);
  const { conSesion } = op;
  const entrar = op.entrar ?? "/_/entrar";
  return {
    atender(req, res) {
      const url = req.url ?? "";
      const q = url.indexOf("?");
      const ruta = q === -1 ? url : url.slice(0, q);
      // Las páginas, solo en las rutas del editor; lo demás de la construcción, en la suya.
      const pagina = paginaDelEditor(ruta);
      const f =
        pagina !== null
          ? ficheros.get(pagina)
          : ruta.endsWith(".html")
            ? undefined
            : ficheros.get(ruta);
      if (f === undefined) return false;
      const comunes = {
        "Content-Security-Policy": pagina === PAGINA_CARCASA ? CSP_CARCASA : CSP_EDITOR,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Cross-Origin-Resource-Policy": "same-origin",
      };
      if (req.method !== "GET" && req.method !== "HEAD") {
        // Sin Cache-Control, un 405 se puede guardar por heurística (RFC 9111, 4.2.2).
        res.writeHead(405, {
          ...comunes,
          Allow: "GET, HEAD",
          "Cache-Control": "no-store",
          "Content-Length": "0",
        });
        res.end();
        return true;
      }
      // Una página sin sesión: a entrar, y de vuelta aquí (volver.ts, por la forma canónica).
      const segunSesion = pagina !== null && conSesion !== undefined;
      if (segunSesion && !conSesion(req)) {
        res.writeHead(302, {
          ...comunes,
          Location: entrarDesde(entrar, volverA(ruta, { editor: rutaDelEditor })),
          "Cache-Control": "private, no-store",
          Vary: "Cookie",
          "Content-Length": "0",
        });
        res.end();
        return true;
      }
      res.writeHead(200, {
        ...comunes,
        "Content-Type": f.tipo,
        "Content-Length": String(f.cuerpo.length),
        "Cache-Control": f.inmutable ? "public, max-age=31536000, immutable" : "no-cache",
        ...(segunSesion ? { Vary: "Cookie" } : {}),
      });
      res.end(req.method === "HEAD" ? undefined : f.cuerpo);
      return true;
    },
  };
}
