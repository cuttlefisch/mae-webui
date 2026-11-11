// SPDX-License-Identifier: GPL-3.0-or-later
// La cabecera de un nodo sembrado con body_format org-literal-v1. El =body= de
// =kb/query.get= no la lleva: el cajón del fichero, =#+title:= y =#+filetags:= viven en los campos,
// una sola fuente para cada cosa. Aquí se rehace igual que el regen() de MAE, y lo que se compone es
// la cabecera más el cuerpo. Para un fichero F de cabecera canónica, el texto rehecho es F byte a
// byte; si no, es N(F): solo cambia la cabecera.
//
// Los nombres =property_order=, =has_title_line= y =has_filetags_line=, propuestos por nosotros,
// los usa MAE tal cual (2026-11-11). MAE pasó los vectores (pruebas/datos/org-literal-v1.json) por
// su planificador de verdad; los copia como prueba de su lado.
//
// Los campos vienen del demonio: lo que no podría salir de un fichero sembrado (un salto de línea en
// un valor, una clave que no está en el orden) es un error, nunca un texto que se compone distinto.

export interface CamposOrgLiteral {
  /** Todas las claves del cajón del fichero, ID y KIND incluidas, con su valor tal cual. */
  readonly properties: Readonly<Record<string, string>>;
  /** Las claves del cajón en el orden del fichero. */
  readonly property_order: readonly string[];
  readonly title: string;
  /** Si el fichero tenía línea =#+title:= (vacía o no). */
  readonly has_title_line: boolean;
  /** Las etiquetas de =#+filetags:=, en el orden del fichero. */
  readonly tags: readonly string[];
  /** Si el fichero tenía línea =#+filetags:= (vacía o no). */
  readonly has_filetags_line: boolean;
}

const SALTO = /[\r\n]/;
// Una clave del cajón: sin espacios ni dos puntos (=:CLAVE: valor=).
const CLAVE = /^[^\s:]+$/;
// Una etiqueta de org: sin espacios ni dos puntos (=:a:b:=).
const ETIQUETA = /^[^\s:]+$/;

function linea(prefijo: string, valor: string): string {
  return valor === "" ? prefijo : `${prefijo} ${valor}`;
}

/** La cabecera tal como la escribe MAE: el cajón, el título y las etiquetas, cada línea con su salto. */
export function cabeceraOrgLiteral(c: CamposOrgLiteral): string {
  const lineas = [":PROPERTIES:"];
  const vistas = new Set<string>();
  for (const clave of c.property_order) {
    if (!CLAVE.test(clave)) throw new Error(`org-literal-v1: clave del cajón no válida: ${clave}`);
    if (vistas.has(clave)) throw new Error(`org-literal-v1: la clave ${clave} sale dos veces`);
    vistas.add(clave);
    // Una clave que falta da undefined (o, como "constructor", algo del prototipo): no es una cadena.
    const valor = c.properties[clave] as unknown;
    if (typeof valor !== "string" || SALTO.test(valor))
      throw new Error(`org-literal-v1: el valor de ${clave} falta o no es una línea de texto`);
    lineas.push(linea(`:${clave}:`, valor));
  }
  for (const clave of Object.keys(c.properties))
    if (!vistas.has(clave))
      throw new Error(`org-literal-v1: la clave ${clave} no está en property_order`);
  lineas.push(":END:");
  if (c.has_title_line) {
    if (SALTO.test(c.title)) throw new Error("org-literal-v1: el título lleva un salto de línea");
    lineas.push(linea("#+title:", c.title));
  }
  // Sin línea, el título y las etiquetas no se escriben: MAE puede dar un título que no sale de
  // =#+title:=, y la cabecera no lo inventa.
  if (c.has_filetags_line) {
    for (const t of c.tags)
      if (!ETIQUETA.test(t)) throw new Error(`org-literal-v1: etiqueta no válida: ${t}`);
    lineas.push(linea("#+filetags:", c.tags.length === 0 ? "" : `:${c.tags.join(":")}:`));
  }
  return lineas.map((l) => `${l}\n`).join("");
}

/** El texto que se compone: la cabecera rehecha y el cuerpo tal cual. */
export function textoOrgLiteral(c: CamposOrgLiteral, body: string): string {
  return cabeceraOrgLiteral(c) + body;
}
