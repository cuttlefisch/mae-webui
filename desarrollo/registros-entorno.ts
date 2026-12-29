// SPDX-License-Identifier: GPL-3.0-or-later
// Dónde dejan su salida el demonio y el servidor de un entorno de pruebas (entorno-servidor.ts, los
// flujos y OIDC): una carpeta por entorno, solo de quien corre las pruebas (0700), en .cache (fuera de
// git), o en MAE_WEB_REGISTROS si se da. Antes se tiraba (el demonio, a /dev/null; del servidor, todo
// tras su línea de listo), y un fallo que no se repite (el editor en «Sin conexión: 1006» durante
// minutos, 8/12) no dejaba con qué saber si los reintentos llegaban al servidor ni por qué se cerraban.
// Es de pruebas: credenciales de usar y tirar; aun así, nada de aquí se imprime ni se sube.
import { mkdirSync, openSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { RAIZ } from "./entorno.ts";

let n = 0;

/**
 * Cuántas carpetas se guardan (las más nuevas): cada fichero de pruebas que monta un entorno hace una
 * por vuelta, y las de una vuelta entera fallida tienen que seguir ahí al mirarlas. Una prueba exige
 * que quepan al menos dos vueltas enteras (registros-entorno.test.ts). 64: dos vueltas de 32 ficheros.
 * Con el número a la medida de las de una sola rama, cada una pasaba sola y todas juntas no. Cada
 * carpeta ocupa unos 35 KB (medido): 64 son unos 2 MB.
 */
export const REGISTROS_GUARDADOS = 64;

/** El nombre de una carpeta de aquí: su sello (ISO, sin «:» ni «.»), el proceso y el número. */
const NOMBRE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-\d+-\d+$/;

/**
 * Borra las carpetas de `base` que pasan de las `guardar` más nuevas. Solo las que tienen el nombre de
 * las de aquí (MAE_WEB_REGISTROS puede ser una carpeta con más cosas); el sello ISO ordena por fecha.
 * Si no se puede leer `base`, nada.
 */
export function podarRegistros(base: string, guardar: number = REGISTROS_GUARDADOS): void {
  let nombres: string[];
  try {
    nombres = readdirSync(base).filter((x) => NOMBRE.test(x));
  } catch {
    return;
  }
  nombres.sort();
  for (const x of nombres.slice(0, Math.max(0, nombres.length - guardar)))
    rmSync(join(base, x), { recursive: true, force: true });
}

/** Una carpeta nueva para los registros de un entorno; la crea (0700) y poda las viejas. */
export function carpetaDeRegistros(
  ahora: Date = new Date(),
  base: string = process.env["MAE_WEB_REGISTROS"] ?? join(RAIZ, ".cache", "registros-entorno"),
): string {
  n += 1;
  const sello = ahora.toISOString().replace(/[:.]/g, "-");
  const dir = join(base, `${sello}-${String(process.pid)}-${String(n)}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  podarRegistros(base);
  return dir;
}

/** Un fichero de registro en `dir`, abierto para añadir (0600): su descriptor, para stdio. */
export function ficheroDeRegistro(dir: string, nombre: string): number {
  return openSync(join(dir, nombre), "a", 0o600);
}
