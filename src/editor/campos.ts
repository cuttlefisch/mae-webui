// SPDX-License-Identifier: GPL-3.0-or-later
// Los campos tipados de un nodo (ADR-0016), fuera del cuerpo: dónde los pone MAE en el Y.Doc,
// cómo se leen, qué se valida y cómo se escribe un cambio de una pestaña sobre lo que ya escribieron
// otros. Sin DOM ni estado: lo usan el nodo compartido (nodo.ts) y las pruebas.
//
// El título (paso 1) es un Y.Text, como el cuerpo: un cambio se escribe como la diferencia mínima, no
// borrando y volviendo a escribir, para que dos cambios a la vez se fusionen letra a letra. Las
// etiquetas y los alias (paso 2) son conjuntos sobre un Y.Array de textos: se pone un valor si no
// está y se quita en todas sus apariciones, y al leer se quitan repetidos (dos que ponen el mismo a la
// vez lo dejan dos veces en el Y.Array). Un repetido que ya estaba no se toca si no se quita ese
// valor: el fichero de una KB sembrada lo lleva así (MAE).
//
// En una KB org-literal-v1, los alias no van en el Y.Array: son la propiedad =ROAM_ALIASES= del cajón
// (=props=), en el formato de org-roam, lo único que lee la exportación de MAE. Ahí son
// una propiedad: gana la última escritura (ADR-0016, enmienda 1).
//
// El TODO y la prioridad (paso 3) son textos del nodo (=todo= y =prio=; en un fichero de MAE,
// =#+TODO_STATE:= y =#+PRIORITY:=, ADR-092 D3): gana la última escritura. Sin poner, la clave no
// está (quitar la borra; nunca se escribe la prioridad por defecto). Una KB org-literal-v1 no
// puede llevarlos (la exportación no los escribe; MAE #901 la para): ahí no se cambian.
import { ChangeSet } from "@codemirror/state";
import * as Y from "yjs";
import { aplicarAYText } from "./yjs.ts";

/** Los campos de un nodo que ven las pestañas (serializable). */
export interface CamposNodo {
  titulo: string;
  /** Sin repetidos, en el orden de su primera aparición. */
  etiquetas: string[];
  alias: string[];
  /** El TODO y la prioridad; null, sin poner. */
  todo: string | null;
  prioridad: string | null;
  /** Si el nodo es de una KB org-literal-v1 (ahí no hay TODO ni prioridad). */
  orgLiteral: boolean;
  /** Las propiedades, en el orden en que se enseñan. */
  propiedades: Propiedad[];
}

/** Una propiedad del nodo: la clave como está guardada, y si es de MAE (de solo lectura). */
export interface Propiedad {
  clave: string;
  valor: string;
  deMae: boolean;
}

/** El TODO y la prioridad, con su nombre en el esquema de MAE. */
export const MARCAS = { todo: "todo", prioridad: "prio" } as const;
export type Marca = keyof typeof MARCAS;

/**
 * Los valores que se ofrecen: los de org por defecto (TODO y DONE; prioridades A, B y C, la A la
 * más urgente, como ordena la agenda de MAE), hasta que la KB declare los suyos (ADR-0016; las
 * declaraciones de una KB aún no existen en MAE).
 */
export const VALORES_MARCA: Record<Marca, readonly string[]> = {
  todo: ["TODO", "DONE"],
  prioridad: ["A", "B", "C"],
};

/** Los campos que son conjuntos de textos, con su nombre en el esquema de MAE. */
export const CONJUNTOS = { etiquetas: "tags", alias: "aliases" } as const;
export type Conjunto = keyof typeof CONJUNTOS;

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

/** El Y.Array de un conjunto. Como el título, si falta no se inventa. */
export function conjuntoDe(doc: Y.Doc, c: Conjunto): Y.Array<unknown> {
  const a = doc.getMap("node").get(CONJUNTOS[c]);
  if (!(a instanceof Y.Array)) throw new TypeError(`el nodo no tiene ${CONJUNTOS[c]} como Y.Array`);
  return a;
}

/**
 * Si el nodo tiene dónde escribir el conjunto (si no, CampoInvalido: no se inventa): los alias de una
 * KB org-literal-v1, en =props=; lo demás, en su Y.Array.
 */
export function comprobarConjunto(doc: Y.Doc, c: Conjunto): void {
  if (c === "alias" && esOrgLiteral(doc)) {
    if (!(doc.getMap("node").get("props") instanceof Y.Map))
      throw new CampoInvalido("el nodo no tiene props como Y.Map");
    return;
  }
  try {
    conjuntoDe(doc, c);
  } catch (e) {
    throw new CampoInvalido(e instanceof Error ? e.message : String(e));
  }
}

/** Si el nodo es de una KB org-literal-v1 (tiene =org_header=). */
export function esOrgLiteral(doc: Y.Doc): boolean {
  return doc.getMap("node").get("org_header") instanceof Y.Map;
}

/** La propiedad de los alias en una KB org-literal-v1 (la de org-roam). */
export const PROPIEDAD_ALIAS = "ROAM_ALIASES";

/** Los textos de un conjunto, sin repetidos (lo que no es texto no cuenta: no debería haberlo). */
function leerConjunto(doc: Y.Doc, c: Conjunto): string[] {
  if (c === "alias" && esOrgLiteral(doc)) {
    const props = doc.getMap("node").get("props");
    const v = props instanceof Y.Map ? (props.get(PROPIEDAD_ALIAS) as unknown) : undefined;
    return [...new Set(typeof v === "string" ? leerAlias(v).map((t) => t.valor) : [])];
  }
  const a = doc.getMap("node").get(CONJUNTOS[c]);
  if (!(a instanceof Y.Array)) return [];
  const vistos = new Set<string>();
  for (const v of a.toArray()) if (typeof v === "string") vistos.add(v);
  return [...vistos];
}

// Lo que separa los alias para org-roam (=split-string-and-unquote=, =\s-=): espacios, tabuladores y
// saltos ASCII. No =\s= de JS, que también parte por un espacio duro (U+00A0) o U+3000: un alias con
// uno se leería como dos (y añadirlo otra vez lo repetiría).
const SEPARADOR = /[ \t\n\r\f\v]/u;

/**
 * Los alias de un =ROAM_ALIASES=, como los lee org-roam (=split-string-and-unquote=): separados por
 * espacios; entre comillas dobles, con «\» delante de una comilla o una barra, si llevan espacios.
 * Con dónde está cada uno en el texto (para quitar uno sin tocar los demás).
 */
export function leerAlias(texto: string): { valor: string; desde: number; hasta: number }[] {
  const fuera: { valor: string; desde: number; hasta: number }[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|[^ \t\n\r\f\v"]+/gu;
  for (const m of texto.matchAll(re)) {
    const valor = m[1] === undefined ? m[0] : m[1].replace(/\\(.)/gsu, "$1");
    fuera.push({ valor, desde: m.index, hasta: m.index + m[0].length });
  }
  return fuera;
}

/**
 * Si org-roam lee =ROAM_ALIASES= como leerAlias: sin una comilla sin cerrar (Emacs da un error y se
 * pierde la propiedad entera) y sin más escapes que =\"= y =\\= (Emacs lee =\n= como un salto).
 * Si no, no se cambia: se arregla en el fichero.
 */
export function aliasLegibles(texto: string): boolean {
  let resto = texto;
  for (const m of texto.matchAll(/"((?:[^"\\]|\\.)*)"/gu)) {
    if (/\\[^"\\]/u.test(m[1] ?? "")) return false;
    resto = resto.replace(m[0], " ");
  }
  return !resto.includes('"');
}

/** Un alias como lo escribe org-roam (=combine-and-quote-strings=): entre comillas si hace falta. */
export function escribirAlias(valor: string): string {
  return /[ "\\]/u.test(valor) ? `"${valor.replace(/["\\]/gu, (c) => `\\${c}`)}"` : valor;
}

/** Una marca, o null si no está puesta (un texto vacío cuenta como sin poner, como en MAE). */
function leerMarca(doc: Y.Doc, m: Marca): string | null {
  const v = doc.getMap("node").get(MARCAS[m]);
  return typeof v === "string" && v !== "" ? v : null;
}

/** Leer nunca falla: un campo que no tiene su tipo (no debería pasar) se lee vacío. */
export function leerCampos(doc: Y.Doc): CamposNodo {
  const t = doc.getMap("node").get("title");
  return {
    titulo: t instanceof Y.Text ? t.toJSON() : "",
    etiquetas: leerConjunto(doc, "etiquetas"),
    alias: leerConjunto(doc, "alias"),
    todo: leerMarca(doc, "todo"),
    prioridad: leerMarca(doc, "prioridad"),
    orgLiteral: esOrgLiteral(doc),
    propiedades: leerPropiedades(doc),
  };
}

/**
 * Lo que se puede escribir en una marca: uno de sus valores, o null (quitarla). En una KB
 * org-literal-v1, nada: la exportación no lo llevaría.
 */
export function validarMarca(doc: Y.Doc, m: Marca, valor: string | null): void {
  if (esOrgLiteral(doc)) {
    throw new CampoInvalido(
      `una KB org-literal-v1 no puede llevar ${m === "todo" ? "el TODO" : "la prioridad"}: no sale al exportar`,
    );
  }
  if (valor !== null && !VALORES_MARCA[m].includes(valor)) {
    throw new CampoInvalido(`${m}: «${valor}» no es uno de ${VALORES_MARCA[m].join(", ")}`);
  }
}

/** Pone una marca (null: la quita, borrando la clave). Si cambió algo. En la transacción de quien llama. */
export function ponerMarca(doc: Y.Doc, m: Marca, valor: string | null): boolean {
  const nodo = doc.getMap("node");
  if (leerMarca(doc, m) === valor && (valor !== null || !nodo.has(MARCAS[m]))) return false;
  if (valor === null) nodo.delete(MARCAS[m]);
  else nodo.set(MARCAS[m], valor);
  return true;
}

// Las propiedades (paso 4, enmienda 2): =props=, un Y.Map de textos. En una KB org-literal-v1, su
// orden en el fichero es =org_header.property_order=; =ID=, =KIND= y =ROAM_ALIASES= son de MAE. En una
// nativa, MAE saca =ID=, =KIND= y =ALIASES= a sus campos: no pueden ser propiedades.
const DE_MAE_ORG = ["id", "kind", "roam_aliases"];
const RESERVADAS_NATIVA = ["id", "kind", "aliases"];
// Sin blancos (los de Emacs: ni el espacio de ancho cero U+200B, que \s no cubre; uno solo
// y org deja de leer el cajón entero), sin «:» y sin caracteres de control (U+0085, el
// nulo…): MAE.
const CLAVE = /^[^\s:\u200b\p{Cc}]+$/u;

function propsDe(doc: Y.Doc): Y.Map<unknown> {
  const props = doc.getMap("node").get("props");
  if (!(props instanceof Y.Map)) throw new TypeError("el nodo no tiene props como Y.Map");
  return props as Y.Map<unknown>;
}

function ordenDe(doc: Y.Doc): Y.Array<unknown> | undefined {
  const cabecera = doc.getMap("node").get("org_header");
  const orden = cabecera instanceof Y.Map ? (cabecera.get("property_order") as unknown) : undefined;
  return orden instanceof Y.Array ? (orden as Y.Array<unknown>) : undefined;
}

/**
 * Las propiedades: en una KB org-literal-v1, primero las de =property_order= en su orden y luego las
 * demás (como las escribe la exportación); en una nativa, por orden alfabético. Lo que no es texto no
 * cuenta (el demonio no lo deja escribir).
 */
function leerPropiedades(doc: Y.Doc): Propiedad[] {
  const props = doc.getMap("node").get("props");
  if (!(props instanceof Y.Map)) return [];
  const org = esOrgLiteral(doc);
  const valores = new Map<string, string>();
  for (const [k, v] of (props as Y.Map<unknown>).entries()) {
    if (typeof v === "string") valores.set(k, v);
  }
  const claves: string[] = [];
  if (org) {
    for (const k of ordenDe(doc)?.toArray() ?? []) {
      if (typeof k === "string" && valores.has(k) && !claves.includes(k)) claves.push(k);
    }
  }
  for (const k of [...valores.keys()].sort()) if (!claves.includes(k)) claves.push(k);
  return claves.map((clave) => ({
    clave,
    valor: valores.get(clave) ?? "",
    deMae: org && DE_MAE_ORG.includes(clave.toLowerCase()),
  }));
}

/**
 * La clave como se guarda: una que ya está en `claves`, tal cual; si no, tal cual en una KB
 * org-literal-v1 y en minúsculas en una nativa.
 */
export function claveGuardada(
  clave: string,
  orgLiteral: boolean,
  claves: readonly string[],
): string {
  // Una que ya está se usa tal cual (aunque MAE la tuviera con mayúsculas en una nativa).
  if (claves.includes(clave)) return clave;
  return orgLiteral ? clave : clave.toLowerCase();
}

/** El valor como se guarda: sin los espacios ni los tabuladores de los lados (org los quita al leer). */
export function valorGuardado(valor: string): string {
  return valor.replace(/^[ \t]+|[ \t]+$/gu, "");
}

/**
 * Lo que se puede escribir en una propiedad (null: quitarla), sabiendo si la KB es org-literal-v1 y
 * qué claves tiene ya el nodo (las guardadas). Sin el Y.Doc: también lo comprueba la pestaña.
 */
export function comprobarPropiedad(
  orgLiteral: boolean,
  claves: readonly string[],
  clave: string,
  valor: string | null,
): void {
  const k = clave.toLowerCase();
  if (!CLAVE.test(clave)) {
    throw new CampoInvalido(
      "una clave no puede estar vacía ni llevar espacios, «:» ni caracteres de control",
    );
  }
  if (clave.endsWith("+")) {
    throw new CampoInvalido("una clave no puede acabar en «+» (en org, añade a otra propiedad)");
  }
  if (k === "end" || k === "properties") {
    throw new CampoInvalido(`${clave.toUpperCase()} no puede ser una propiedad: cierra el cajón`);
  }
  if (orgLiteral && DE_MAE_ORG.includes(k)) {
    throw new CampoInvalido(
      k === "roam_aliases"
        ? `${clave} se cambia con los alias`
        : `${clave} la pone MAE: no se cambia desde el editor`,
    );
  }
  if (!orgLiteral && RESERVADAS_NATIVA.includes(k)) {
    throw new CampoInvalido(
      `${clave.toUpperCase()} no puede ser una propiedad: es un campo del nodo`,
    );
  }
  const guardada = claveGuardada(clave, orgLiteral, claves);
  const otra = claves.find((c) => c !== guardada && c.toLowerCase() === k);
  if (otra !== undefined) {
    throw new CampoInvalido(`ya hay una propiedad ${otra}: las claves no distinguen mayúsculas`);
  }
  if (valor === null) return;
  if (SALTO.test(valor)) throw new CampoInvalido("un valor es de una sola línea");
  // La siembra de org-literal-v1 rechaza un nulo en cualquier sitio del fichero.
  if (valor.includes("\0")) throw new CampoInvalido("un valor no puede llevar el carácter nulo");
  const v = valorGuardado(valor);
  // U+0085 no es \s en JS, y MAE lo quita en los bordes al volver a leer (una nativa).
  if (/^[\s\u0085]|[\s\u0085]$/u.test(v)) {
    throw new CampoInvalido("un valor no puede empezar ni acabar con un espacio de otro tipo");
  }
  if (v === "" && !orgLiteral) {
    throw new CampoInvalido("un valor vacío no se guarda en esta KB: para quitarla, quítala");
  }
}

/** Como comprobarPropiedad, con lo que tiene el Y.Doc. */
export function validarPropiedad(doc: Y.Doc, clave: string, valor: string | null): void {
  comprobarPropiedad(esOrgLiteral(doc), clavesDe(doc), clave, valor);
}

/** Las claves que tiene =props= (todas, sea lo que sea su valor). */
export function clavesDe(doc: Y.Doc): string[] {
  const props = doc.getMap("node").get("props");
  return props instanceof Y.Map ? [...(props as Y.Map<unknown>).keys()] : [];
}

/**
 * Escribe una propiedad tal cual (la clave guardada y el valor ya comprobados; null: la quita). En una
 * KB org-literal-v1, una clave nueva va al final de =property_order=, y quitarla la quita de ahí
 * (todas las veces); cambiar el valor no lo toca. Si cambió algo. En la transacción de quien llama.
 */
export function ponerPropiedad(doc: Y.Doc, clave: string, valor: string | null): boolean {
  const props = propsDe(doc);
  const orden = esOrgLiteral(doc) ? ordenDe(doc) : undefined;
  let cambio = false;
  if (valor === null) {
    if (props.has(clave)) {
      props.delete(clave);
      cambio = true;
    }
    const a = orden?.toArray() ?? [];
    for (let i = a.length - 1; i >= 0; i--) {
      if (a[i] === clave) {
        orden?.delete(i, 1);
        cambio = true;
      }
    }
    return cambio;
  }
  const nueva = !props.has(clave);
  if (props.get(clave) !== valor) {
    props.set(clave, valor);
    cambio = true;
  }
  if (orden && nueva && !orden.toArray().includes(clave)) {
    orden.push([clave]);
    cambio = true;
  }
  return cambio;
}

// Una etiqueta de org: sin espacios ni «:» (=:a:b:=); vacía, tampoco.
const ETIQUETA = /^[^\s:]+$/;

// Un alias: lo que org-roam separa (tabuladores, saltos) no puede ir dentro; el espacio, sí (entre
// comillas).
const ALIAS = /^[^\t\n\r\f\v]+$/u;

/**
 * Un valor que un fichero org no puede llevar: una etiqueta con espacios o «:», o vacía; un alias
 * vacío o con un tabulador o un salto de línea.
 */
export function validarConjunto(c: Conjunto, valor: string): void {
  if (c === "etiquetas" && !ETIQUETA.test(valor)) {
    throw new CampoInvalido("una etiqueta no puede estar vacía ni llevar espacios o «:»");
  }
  if (c === "alias" && !ALIAS.test(valor)) {
    throw new CampoInvalido(
      "un alias no puede estar vacío ni llevar un tabulador o un salto de línea",
    );
  }
}

/**
 * Los alias de una KB org-literal-v1, en =ROAM_ALIASES=: poner añade al final, sin tocar lo que ya
 * hay; quitar corta ese alias (con el espacio de delante) y deja lo demás como estaba. Una clave
 * nueva va también al final de =property_order= (ADR-093, enmienda 1). Quitar el último deja la
 * propiedad vacía, como la línea de las etiquetas: el cambio más pequeño en el fichero.
 */
function cambiarAliasOrg(
  doc: Y.Doc,
  op: "poner" | "quitar",
  valor: string,
  { tope, estricto }: OpcionesConjunto,
): boolean {
  const nodo = doc.getMap("node");
  const props = nodo.get("props");
  if (!(props instanceof Y.Map)) throw new TypeError("el nodo no tiene props como Y.Map");
  const antes = props.get(PROPIEDAD_ALIAS) as unknown;
  const texto = typeof antes === "string" ? antes : "";
  // Antes de cambiar nada: lo que no se puede escribir sale como CampoInvalido, sin tocar el Y.Doc.
  if (estricto && !aliasLegibles(texto)) {
    throw new CampoInvalido(
      `${PROPIEDAD_ALIAS} no se lee igual en org-roam (una comilla sin cerrar o un escape que no es \\" ni \\\\): hay que arreglarla en el fichero`,
    );
  }
  const alias = leerAlias(texto);
  let nuevo = texto;
  if (op === "poner") {
    if (alias.some((a) => a.valor === valor)) return false;
    const base = texto.trimEnd();
    nuevo = base === "" ? escribirAlias(valor) : `${base} ${escribirAlias(valor)}`;
  } else {
    for (const a of [...alias].reverse()) {
      if (a.valor !== valor) continue;
      // Con el espacio de delante; si es el primero, con el de detrás.
      let desde = a.desde;
      let hasta = a.hasta;
      while (desde > 0 && SEPARADOR.test(nuevo.charAt(desde - 1))) desde--;
      if (desde === 0) while (hasta < nuevo.length && SEPARADOR.test(nuevo.charAt(hasta))) hasta++;
      // Si los de los lados quedarían pegados (=x "a b"c=), uno con otro serían otro alias.
      const pegados =
        desde > 0 &&
        hasta < nuevo.length &&
        !SEPARADOR.test(nuevo.charAt(desde - 1)) &&
        !SEPARADOR.test(nuevo.charAt(hasta));
      nuevo = nuevo.slice(0, desde) + (pegados ? " " : "") + nuevo.slice(hasta);
    }
    if (nuevo === texto) return false;
  }
  if (tope > 0 && new TextEncoder().encode(nuevo).length > tope) {
    throw new CampoInvalido(`${PROPIEDAD_ALIAS} pasaría del tope del nodo (${String(tope)} bytes)`);
  }
  props.set(PROPIEDAD_ALIAS, nuevo);
  const cabecera = nodo.get("org_header");
  const orden = cabecera instanceof Y.Map ? (cabecera.get("property_order") as unknown) : undefined;
  if (orden instanceof Y.Array && !orden.toArray().includes(PROPIEDAD_ALIAS)) {
    orden.push([PROPIEDAD_ALIAS]);
  }
  return true;
}

/** Un valor de más de `topeBytes` de UTF-8 (0, sin tope) pararía el nodo, como un título así. */
export function validarTope(valor: string, topeBytes: number): void {
  if (topeBytes > 0 && new TextEncoder().encode(valor).length > topeBytes) {
    throw new CampoInvalido(`el valor pasa del tope del nodo (${String(topeBytes)} bytes)`);
  }
}

/**
 * Pone `valor` en el conjunto si no está, o lo quita en todas sus apariciones. Si cambió algo. Dentro
 * de la transacción de quien llama.
 */
/**
 * Para escribir los alias de una KB org-literal-v1: `tope`, el de la propiedad entera (0, sin tope);
 * `estricto`, no cambiar una propiedad que org-roam no lee igual (al reautorizar no: ya se aceptó).
 */
export interface OpcionesConjunto {
  tope: number;
  estricto: boolean;
}

export function cambiarConjunto(
  doc: Y.Doc,
  c: Conjunto,
  op: "poner" | "quitar",
  valor: string,
  opciones: OpcionesConjunto = { tope: 0, estricto: false },
): boolean {
  if (c === "alias" && esOrgLiteral(doc)) return cambiarAliasOrg(doc, op, valor, opciones);
  const a = conjuntoDe(doc, c);
  const valores = a.toArray();
  if (op === "poner") {
    if (valores.includes(valor)) return false;
    a.push([valor]);
    return true;
  }
  let cambio = false;
  for (let i = valores.length - 1; i >= 0; i--) {
    if (valores[i] === valor) {
      a.delete(i, 1);
      cambio = true;
    }
  }
  return cambio;
}

/**
 * Lo que pide MAE en una KB org-literal-v1 al poner un valor (ADR-093, enmienda 1): unas etiquetas en
 * un nodo sin línea =#+filetags:= la ponen. Sin =org_header=, nada. Dentro de la transacción de quien
 * llama.
 */
export function marcarLineaDeConjunto(doc: Y.Doc, c: Conjunto): void {
  if (c !== "etiquetas") return;
  const cabecera = doc.getMap("node").get("org_header");
  if (cabecera instanceof Y.Map && cabecera.get("has_filetags_line") === false) {
    cabecera.set("has_filetags_line", true);
  }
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
  // Los conjuntos, por valor: se pone lo que falta y se quita lo que sobra (un repetido no cuenta).
  for (const c of Object.keys(CONJUNTOS) as Conjunto[]) {
    const quiere = new Set(leerConjunto(desde, c));
    const tiene = new Set(leerConjunto(hacia, c));
    for (const v of tiene) if (!quiere.has(v)) cambiarConjunto(hacia, c, "quitar", v);
    for (const v of quiere) if (!tiene.has(v)) cambiarConjunto(hacia, c, "poner", v);
  }
  for (const m of Object.keys(MARCAS) as Marca[]) {
    const quiere = leerMarca(desde, m);
    if (leerMarca(hacia, m) !== quiere) ponerMarca(hacia, m, quiere);
  }
  // Las propiedades, tal cual (ya se aceptaron): se quita lo que sobra y se pone lo que cambia.
  const valores = (d: Y.Doc) => new Map(leerPropiedades(d).map((p) => [p.clave, p.valor]));
  const quiere = valores(desde);
  const tiene = valores(hacia);
  for (const k of tiene.keys()) if (!quiere.has(k)) ponerPropiedad(hacia, k, null);
  for (const [k, v] of quiere) if (tiene.get(k) !== v) ponerPropiedad(hacia, k, v);
  const cabecera = hacia.getMap("node").get("org_header");
  for (const marca of ["has_title_line", "has_filetags_line"]) {
    const linea = (d: Y.Doc) => {
      const c = d.getMap("node").get("org_header");
      return c instanceof Y.Map ? (c.get(marca) as unknown) : undefined;
    };
    const quiere = linea(desde);
    if (typeof quiere === "boolean" && cabecera instanceof Y.Map && linea(hacia) !== quiere) {
      cabecera.set(marca, quiere);
    }
  }
}
