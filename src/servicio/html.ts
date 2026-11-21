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
