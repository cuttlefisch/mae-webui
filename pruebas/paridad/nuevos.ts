// SPDX-License-Identifier: GPL-3.0-or-later
// Las filas de la lista de paridad que la referencia no cumple y que no se le exigen: las que la lista
// marca «new: not guaranteed by today's site», y las que se han preguntado a MAE (con el porqué). Se
// exigen solo al candidato (PARIDAD_CANDIDATO=1); contra la referencia, un fallo queda anotado
// («nuevo») en vez de romper la batería. Una fila sale de aquí cuando la lista se aclara.
// Y lo que dicen las direcciones de cada motor (direcciones.ts): las filas que son solo de la
// exportación se saltan (soloExportacion), y las pendientes se esperan fallidas (pendiente).
import { expect, test } from "@playwright/test";
import { direcciones } from "./direcciones.ts";

export const CANDIDATO = process.env["PARIDAD_CANDIDATO"] === "1";

export const NUEVOS: Record<string, string> = {
  "P-109": "new en la lista",
  "P-110": "new en la lista",
  "P-112": "new en la lista para los diagramas enlazados: la referencia quita sus enlaces",
  "P-126": "new en la lista para los diagramas enlazados: la referencia quita sus enlaces",
  "P-128":
    "new en la lista para el esquema primero: la referencia solo pliega lo que marca el autor",
  "P-16": "new en la lista para la etiqueta entera: la referencia pone solo la lengua (en)",
  "P-20": "new en la lista",
  "P-22a": "new en la lista: la referencia deja el foco en <body>",
  "P-27": "new en la lista al cargar con el ancla: Chromium deja el encabezado 12 px por encima",
  "P-32": "new en la lista: Enter en un resultado recarga la página",
  "P-36": "new en la lista, para el contenido",
  "P-60": "new en la lista para los controles: la referencia les pone title",
  "P-70": "new en la lista, para las páginas de org",
  "P-72": "new en la lista, para las páginas de org",
  "P-75": "new en la lista, para las páginas de org",
  "P-86":
    "new en la lista para las asas ocultas: la referencia, a 390 px, da aria-valuemin por encima de aria-valuemax",
  "P-97":
    "new en la lista: con el almacenamiento que lanza, el explorador falla y el modo no cambia",
  "P-154":
    "new en la lista para las fechas y las propiedades de fichero: la referencia no da ninguna de las dos",
  "P-155": "new en la lista: la referencia corre el guion de un componente",
  "P-158": "new en la lista: en la referencia, una cabecera ocupada gana un hueco",
  "P-159": "new en la lista a 390 px: la referencia no los pasa a su propia línea",
  "P-164": "new en la lista: la referencia escribe algunas de sus cadenas en otra lengua",
  "P-165": "new en la lista: la referencia no tiene <main>",
};

/** Exige `ok`; si la fila es nueva y no se juzga al candidato, lo anota en vez de fallar. */
export function exigir(pid: string, ok: boolean, mensaje: string): void {
  const nuevo = NUEVOS[pid];
  if (nuevo === undefined || CANDIDATO) {
    expect(ok, `${pid}: ${mensaje}`).toBe(true);
  } else if (!ok) {
    test.info().annotations.push({ type: "nuevo", description: `${pid} (${nuevo}): ${mensaje}` });
  }
}

const DIRECCIONES = direcciones();

/**
 * Salta la prueba si sus filas son solo de la exportación en este motor (PARIDAD_DIRECCIONES). Una
 * prueba que junta filas de las dos clases no se salta a medias: es un error, hay que partirla.
 */
export function soloExportacion(...filas: string[]): void {
  const por = filas.map((f) => DIRECCIONES.soloExportacion[f]);
  const fuera = por.filter((p) => p !== undefined);
  if (fuera.length === 0) return;
  if (fuera.length !== filas.length)
    throw new Error(`${filas.join(", ")}: unas solo de la exportación y otras no; pártela`);
  test.skip(
    true,
    `${filas.join(", ")}: solo de la exportación (${[...new Set(fuera)].join("; ")})`,
  );
}

/**
 * Exige `ok`, salvo que `clave` esté pendiente en este motor: entonces se espera que falle, y se anota;
 * si pasa, es un fallo, para quitarla de los pendientes y exigirla desde entonces.
 */
export function pendiente(clave: string, ok: boolean, mensaje: string): void {
  const por = DIRECCIONES.pendientes[clave];
  if (por === undefined) {
    expect(ok, `${clave}: ${mensaje}`).toBe(true);
    return;
  }
  expect(ok, `${clave}: ya se cumple (${mensaje}); quítala de los pendientes`).toBe(false);
  test.info().annotations.push({ type: "pendiente", description: `${clave} (${por}): ${mensaje}` });
}
