// SPDX-License-Identifier: GPL-3.0-or-later
// El HTML de las páginas propias del servidor (la 404, el 502, entrar y salir).

/** Texto como contenido o valor de atributo (entre comillas dobles). */
export function escapar(v: string): string {
  return v
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * El nombre del sitio en las páginas propias del servidor (la 404, el 502, entrar y salir): el del
 * paquete, el mismo para todas. Nunca el título de una KB: en la 404 diría que la KB existe.
 */
export const SITIO = "mae-web";

/**
 * Una página propia del servidor, como se hace una página de error: «<título> — mae-web» en <title>,
 * el nombre del sitio en una cabecera fuera de <main>, un h1 con el título, y fuera de los índices.
 * `titulo` se escapa; `cuerpo` y `cabeza` son HTML que quien llama ya escapó, y nunca llevan nada de
 * la petición que no haya pasado por escapar().
 */
export function paginaPropia(titulo: string, cuerpo = "", cabeza = ""): string {
  const t = escapar(titulo);
  return (
    `<!doctype html><html lang="es"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="robots" content="noindex">${cabeza}` +
    `<title>${t} — ${SITIO}</title></head>` +
    `<body><header>${SITIO}</header><main><h1>${t}</h1>${cuerpo}</main></body></html>`
  );
}

/**
 * La única 404 del servidor, la del lector y la de /_/: dice lo mismo en todos los casos (no existe,
 * no se puede leer, no es una ruta), y nada de la petición.
 */
export const NO_EXISTE = paginaPropia(
  "No existe",
  "<p>Esta página no existe, o no la puedes leer.</p>",
);
