// SPDX-License-Identifier: GPL-3.0-or-later
// El HTML que arma el servicio de lectura (§1): la carcasa sale de la plantilla `html`,
// que escapa TODO lo que se interpola. Lo único que entra sin escapar es un HtmlSeguro: lo que dio
// otra plantilla `html` (ya escapado) o un cuerpo que pasó la lista cerrada (comprobado()). Así, meter
// un título sin escapar no compila, y un cuerpo sin comprobar tampoco.
import { comprobarHtml } from "../mae-org/lista-cerrada.ts";

const MARCA: unique symbol = Symbol("HtmlSeguro");

/** HTML que se puede poner tal cual: escapado por `html` o comprobado contra la lista cerrada. */
export interface HtmlSeguro {
  readonly [MARCA]: true;
  readonly texto: string;
}

function seguro(texto: string): HtmlSeguro {
  return { [MARCA]: true, texto };
}

function esSeguro(v: unknown): v is HtmlSeguro {
  return typeof v === "object" && v !== null && (v as { [MARCA]?: unknown })[MARCA] === true;
}

/** Texto como contenido o valor de atributo (entre comillas dobles). */
export function escapar(v: string): string {
  return v
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

type Valor = string | number | HtmlSeguro | readonly Valor[];

function poner(v: Valor): string {
  if (typeof v === "string") return escapar(v);
  if (typeof v === "number") return escapar(String(v));
  if (esSeguro(v)) return v.texto;
  return v.map(poner).join("");
}

/** La plantilla de la carcasa: cada valor interpolado se escapa, salvo un HtmlSeguro. */
export function html(partes: TemplateStringsArray, ...valores: Valor[]): HtmlSeguro {
  let out = partes[0] ?? "";
  for (let i = 0; i < valores.length; i++)
    out += poner(valores[i] as Valor) + (partes[i + 1] ?? "");
  return seguro(out);
}

/** Un cuerpo del almacén, si pasa la lista cerrada; si no, lanza FueraDeLista. */
export function comprobado(cuerpo: string): HtmlSeguro {
  comprobarHtml(cuerpo);
  return seguro(cuerpo);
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
