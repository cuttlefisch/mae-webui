// SPDX-License-Identifier: GPL-3.0-or-later
// El editor, servido por el servidor (npm run construir:editor deja dist-editor/): las páginas en las
// mismas rutas que con Vite (/src/editor/indice.html, editor.html, clave.html, revision.html; se
// enlazan entre ellas por rutas relativas) y lo demás en /assets/, con su huella en el nombre. Así el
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
//   ningún marco, ninguna base, y los formularios solo al propio origen (salir, POST /_/salir);
// - lo de /assets/ lleva su huella: inmutable; una página se vuelve a pedir siempre (no-cache).
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, relative, sep } from "node:path";

/** La CSP de lo que sirve el editor. */
export const CSP_EDITOR =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; " +
  "connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; base-uri 'none'; " +
  "form-action 'self'; frame-ancestors 'none'";

/** Los tipos que se sirven, por extensión: ninguno más. */
export const TIPOS: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
};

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

export function crearEstaticos(dir: string): Estaticos {
  const ficheros = leerConstruccion(dir);
  return {
    atender(req, res) {
      const url = req.url ?? "";
      const q = url.indexOf("?");
      const ruta = q === -1 ? url : url.slice(0, q);
      const f = ficheros.get(ruta);
      if (f === undefined) return false;
      const comunes = {
        "Content-Security-Policy": CSP_EDITOR,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Cross-Origin-Resource-Policy": "same-origin",
      };
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { ...comunes, Allow: "GET, HEAD", "Content-Length": "0" });
        res.end();
        return true;
      }
      res.writeHead(200, {
        ...comunes,
        "Content-Type": f.tipo,
        "Content-Length": String(f.cuerpo.length),
        "Cache-Control": f.inmutable ? "public, max-age=31536000, immutable" : "no-cache",
      });
      res.end(req.method === "HEAD" ? undefined : f.cuerpo);
      return true;
    },
  };
}
