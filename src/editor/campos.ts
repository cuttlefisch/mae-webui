// SPDX-License-Identifier: GPL-3.0-or-later
// Los campos tipados de un nodo (ADR-0016), fuera del cuerpo: dónde los pone MAE en el Y.Doc,
// cómo se leen, qué se valida y cómo se escribe un cambio de una pestaña sobre lo que ya escribieron
// otros. Sin DOM ni estado: lo usan el nodo compartido (nodo.ts) y las pruebas.
//
// Hoy solo el título (paso 1). El título es un Y.Text, como el cuerpo: un cambio se escribe como la
// diferencia mínima, no borrando y volviendo a escribir, para que dos cambios a la vez se fusionen
// letra a letra.
import { ChangeSet } from "@codemirror/state";
import * as Y from "yjs";
import { aplicarAYText } from "./yjs.ts";

/** Los campos de un nodo que ven las pestañas (serializable). */
export interface CamposNodo {
  titulo: string;
}

/** Un cambio de campo que no se puede escribir nunca (no es un fallo del nodo). */
export class CampoInvalido extends Error {
  override name = "CampoInvalido";
}

const SALTO = /[\r\n]/;

/** El Y.Text del título. MAE siempre lo pone; si falta, no se inventa (dos lo crearían a la vez). */
export function tituloDe(doc: Y.Doc): Y.Text {
  const t = doc.getMap("node").get("title");
  if (!(t instanceof Y.Text)) throw new TypeError("el nodo no tiene un título Y.Text");
  return t;
}

/** Leer nunca falla: un título que no es un Y.Text (no debería pasar) se lee vacío. */
export function leerCampos(doc: Y.Doc): CamposNodo {
  const t = doc.getMap("node").get("title");
  return { titulo: t instanceof Y.Text ? t.toJSON() : "" };
}

/**
 * Lo que un fichero org no puede llevar en el título: un salto de línea (sería otra línea del
 * fichero). Y más de `topeBytes` de UTF-8 (0, sin tope): un cambio tan grande que MAE no lo aceptara
 * pararía el nodo para siempre (ver NodoCompartido.pendiente).
 */
export function validarTitulo(valor: string, topeBytes: number): void {
  if (SALTO.test(valor)) throw new CampoInvalido("el título no puede llevar un salto de línea");
  if (topeBytes > 0 && new TextEncoder().encode(valor).length > topeBytes) {
    throw new CampoInvalido(`el título pasa del tope del nodo (${String(topeBytes)} bytes)`);
  }
}

const esAlta = (c: number) => c >= 0xd800 && c <= 0xdbff;
const esBaja = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/**
 * Lo más que se compara carácter a carácter (Myers), en caracteres de lo de en medio de los dos
 * textos juntos (sin lo común al principio y al final). Lo que guarda Myers crece con el cuadrado
 * de las diferencias: con 512, unos 2 MB en el peor caso. Un título se cambia tecla a tecla, o se
 * pega entero: lo de en medio más largo es casi siempre un texto que se sustituye entero, y entonces
 * un solo tramo es la diferencia que vale.
 */
export const MAX_COMPARAR = 512;

type Paso = "igual" | "quitar" | "poner";

/** Los pasos de una diferencia mínima de `a` a `b` (Myers, O((N+M)·D)), del principio al final. */
function pasosMyers(a: readonly string[], b: readonly string[]): Paso[] {
  const n = a.length;
  const m = b.length;
  const off = n + m + 1;
  const v = new Int32Array(2 * off + 1);
  const traza: Int32Array[] = [];
  let fin = -1;
  for (let d = 0; d <= n + m && fin < 0; d++) {
    traza.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      const bajar = k === -d || (k !== d && (v[off + k - 1] ?? 0) < (v[off + k + 1] ?? 0));
      let x = bajar ? (v[off + k + 1] ?? 0) : (v[off + k - 1] ?? 0) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        fin = d;
        break;
      }
    }
  }
  const pasos: Paso[] = [];
  let x = n;
  let y = m;
  for (let d = fin; d > 0; d--) {
    const w = traza[d] ?? v;
    const k = x - y;
    const bajar = k === -d || (k !== d && (w[off + k - 1] ?? 0) < (w[off + k + 1] ?? 0));
    const kAntes = bajar ? k + 1 : k - 1;
    const xAntes = w[off + kAntes] ?? 0;
    const yAntes = xAntes - kAntes;
    while (x > xAntes && y > yAntes) {
      pasos.push("igual");
      x--;
      y--;
    }
    pasos.push(bajar ? "poner" : "quitar");
    x = xAntes;
    y = yAntes;
  }
  while (x > 0 && y > 0) {
    pasos.push("igual");
    x--;
    y--;
  }
  return pasos.reverse();
}

/**
 * La diferencia mínima de `a` a `b` como un ChangeSet sobre `a`: lo común se conserva y solo se
 * cambia lo que cambia (con varios tramos, si hay cambios en varios sitios). Se compara por
 * caracteres, no por unidades UTF-16: nunca parte un par sustituto (partido, Yjs guardaría medio
 * carácter). Lo de en medio de más de MAX_COMPARAR caracteres, en un solo tramo.
 */
export function diferencia(a: string, b: string): ChangeSet {
  const max = Math.min(a.length, b.length);
  let ini = 0;
  while (ini < max && a.charCodeAt(ini) === b.charCodeAt(ini)) ini++;
  // Si el común acaba en la mitad alta de un par, el par entero va en lo que cambia.
  if (ini > 0 && esAlta(a.charCodeAt(ini - 1))) ini--;
  let fin = 0;
  while (fin < max - ini && a.charCodeAt(a.length - 1 - fin) === b.charCodeAt(b.length - 1 - fin)) {
    fin++;
  }
  // Si el común del final empieza en la mitad baja de un par, el par entero va en lo que cambia.
  if (fin > 0 && esBaja(a.charCodeAt(a.length - fin))) fin--;
  if (ini === a.length && ini === b.length) return ChangeSet.empty(a.length);
  const ca = Array.from(a.slice(ini, a.length - fin));
  const cb = Array.from(b.slice(ini, b.length - fin));
  if (ca.length + cb.length > MAX_COMPARAR) {
    return ChangeSet.of({ from: ini, to: a.length - fin, insert: cb.join("") }, a.length, "\n");
  }
  const tramos: { from: number; to: number; insert: string }[] = [];
  let abierto: { from: number; to: number; insert: string } | undefined;
  let pos = ini;
  let i = 0;
  let j = 0;
  for (const paso of pasosMyers(ca, cb)) {
    if (paso === "igual") {
      if (abierto) tramos.push(abierto);
      abierto = undefined;
      pos += (ca[i++] ?? "").length;
      j++;
      continue;
    }
    abierto ??= { from: pos, to: pos, insert: "" };
    if (paso === "quitar") {
      pos += (ca[i++] ?? "").length;
      abierto.to = pos;
    } else {
      abierto.insert += cb[j++] ?? "";
    }
  }
  if (abierto) tramos.push(abierto);
  return ChangeSet.of(tramos, a.length, "\n");
}

/** Un ChangeSet aplicado a una cadena (sin partirla en líneas: vale con saltos o sin ellos). */
export function aplicarACadena(texto: string, cambio: ChangeSet): string {
  let fuera = "";
  let pos = 0;
  cambio.iterChanges((desde, hasta, _db, _hb, insertado) => {
    fuera += texto.slice(pos, desde) + insertado.sliceString(0, insertado.length, "\n");
    pos = hasta;
  });
  return fuera + texto.slice(pos);
}

/**
 * Lo que hay que hacerle al título de ahora (`actual`) para llevar el cambio de una pestaña que pasó
 * de `base` a `valor`: la diferencia de la pestaña, llevada por encima de lo que cambió entre `base` y
 * `actual` (lo que escribieron otros, o la pestaña misma antes). Lo de otros no se pisa: si no se
 * tocan, quedan los dos; si se tocan, lo borrado por uno no vuelve.
 */
export function cambioSobre(base: string, valor: string, actual: string): ChangeSet {
  const mio = diferencia(base, valor);
  if (base === actual) return mio;
  return mio.map(diferencia(base, actual));
}

/**
 * En una KB org-literal-v1 (el nodo tiene =org_header=, ADR-093 enmienda 1 de MAE), un título en un
 * nodo cuyo fichero no tenía línea =#+title:= la pone: si no, el título no saldría al exportar. Sin
 * =org_header= no se crea (no es una KB org-literal-v1). Dentro de la transacción de quien llama.
 */
export function marcarLineaDeTitulo(doc: Y.Doc, titulo: string): void {
  const cabecera = doc.getMap("node").get("org_header");
  if (!(cabecera instanceof Y.Map)) return;
  if (titulo !== "" && cabecera.get("has_title_line") === false) {
    cabecera.set("has_title_line", true);
  }
}

/**
 * Escribe en `hacia` lo que hace falta para que sus campos sean los de `desde` (al reautorizar: lo
 * que pedía lo pendiente, sobre lo que tiene MAE), como operaciones nuevas. Dentro de la transacción
 * de quien llama.
 */
export function igualarCampos(desde: Y.Doc, hacia: Y.Doc): void {
  const titulo = tituloDe(desde).toJSON();
  const destino = tituloDe(hacia);
  const actual = destino.toJSON();
  if (actual !== titulo) aplicarAYText(destino, diferencia(actual, titulo));
  const linea = (d: Y.Doc) => {
    const c = d.getMap("node").get("org_header");
    return c instanceof Y.Map ? (c.get("has_title_line") as unknown) : undefined;
  };
  const quiere = linea(desde);
  const cabecera = hacia.getMap("node").get("org_header");
  if (typeof quiere === "boolean" && cabecera instanceof Y.Map && linea(hacia) !== quiere) {
    cabecera.set("has_title_line", quiere);
  }
}
