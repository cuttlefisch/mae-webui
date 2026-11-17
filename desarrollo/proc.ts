// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que desarrollo/medir-lector.ts lee de /proc de un proceso (el demonio, el almacén) que puede
// salir a media medida. Entonces la lectura falla con ENOENT (el directorio /proc/<pid> ya no está)
// o ESRCH (el proceso salió mientras se leía): eso es «salió», y se devuelve undefined para que
// quien llama decida qué hacer; cualquier otro error sigue siendo un error.
import { readFileSync } from "node:fs";

/** Lee un fichero de /proc; aparte para poder probarlo. */
export type LeerProc = (ruta: string) => string;

const leerFs: LeerProc = (ruta) => readFileSync(ruta, "utf8");

/** Si un error de leer /proc/<pid>/… quiere decir que el proceso ya no está. */
export function salio(e: unknown): boolean {
  const codigo = (e as NodeJS.ErrnoException | null | undefined)?.code;
  return codigo === "ENOENT" || codigo === "ESRCH";
}

function leerDe(pid: number, fichero: string, leer: LeerProc): string | undefined {
  try {
    return leer(`/proc/${String(pid)}/${fichero}`);
  } catch (e) {
    if (salio(e)) return undefined;
    throw e;
  }
}

/** El nombre del proceso (/proc/<pid>/comm), o undefined si ya salió. */
export function nombreProceso(pid: number, leer: LeerProc = leerFs): string | undefined {
  return leerDe(pid, "comm", leer)?.trim();
}

/** Tiempo de CPU (usuario + sistema) de un proceso, en segundos, o undefined si ya salió. */
export function cpuProceso(pid: number, tic: number, leer: LeerProc = leerFs): number | undefined {
  const stat = leerDe(pid, "stat", leer);
  if (stat === undefined) return undefined;
  // El nombre va entre paréntesis y puede llevar «)» y espacios: se cuenta desde el ÚLTIMO «)».
  // Tras él, los campos 14 y 15 (utime, stime) quedan en 11 y 12.
  const campos = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return (Number(campos[11]) + Number(campos[12])) / tic;
}
