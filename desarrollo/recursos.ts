// SPDX-License-Identifier: GPL-3.0-or-later
// Cuántos procesos de prueba caben en lo que tiene ESTE trabajo, no en lo que tiene la máquina: lo
// usan playwright.config.ts (los navegadores a la vez) y vite.config.ts (los procesos de Vitest).
//
// Con un gestor de trabajos basado en cgroup (p. ej. Slurm), un trabajo de 2 núcleos y 3 GB ve la
// máquina entera en os.cpus() y os.totalmem(), no lo que le tocó. Playwright toma por omisión la
// mitad de os.cpus(): en una máquina grande, más navegadores de los que caben en el trabajo, que el
// núcleo mata por memoria. Sin gestor de trabajos (la integración continua, una máquina de
// desarrollo) no hay sus variables y cuentan la afinidad y el cgroup del proceso.
import { readFileSync } from "node:fs";
import { availableParallelism, cpus, totalmem } from "node:os";
import { dirname, join } from "node:path";

/** Lo que se lee del sistema, aparte para poder probarlo. */
export interface Sistema {
  entorno: Record<string, string | undefined>;
  /** os.availableParallelism(): respeta la afinidad (el cpuset que pone el gestor de trabajos). */
  paralelismo: (() => number) | undefined;
  /** os.cpus().length: los de la máquina. */
  cpus: () => number;
  totalmem: () => number;
  /** El contenido de un fichero, o undefined si no se puede leer. */
  leer: (ruta: string) => string | undefined;
}

export const SISTEMA: Sistema = {
  entorno: process.env,
  paralelismo: typeof availableParallelism === "function" ? availableParallelism : undefined,
  cpus: () => cpus().length,
  totalmem,
  leer: (ruta) => {
    try {
      return readFileSync(ruta, "utf-8");
    } catch {
      return undefined;
    }
  },
};

const MIB = 2 ** 20;

function entero(texto: string | undefined): number | undefined {
  if (texto === undefined || !/^\s*\d+\s*$/.test(texto)) return undefined;
  const n = Number(texto);
  return n > 0 ? n : undefined;
}

/** Los núcleos del trabajo: los de la afinidad del proceso (os.availableParallelism; si no, los de
 * la máquina), y no más de SLURM_CPUS_PER_TASK si está. Lo menor de los dos: un trabajo
 * de 4 núcleos puede tener 3 en su afinidad, y fuera de un cpuset la afinidad es la máquina
 * entera. Al menos 1. */
export function nucleos(s: Sistema = SISTEMA): number {
  const afinidad = s.paralelismo?.() ?? s.cpus();
  const slurm = entero(s.entorno["SLURM_CPUS_PER_TASK"]);
  return Math.max(1, slurm === undefined ? afinidad : Math.min(slurm, afinidad));
}

/** El tope de memoria del cgroup v2 del proceso: el menor memory.max de su cgroup y de los de
 * encima (Slurm lo pone en job_N, no en el paso; un contenedor lo tiene en su raíz), o undefined
 * si ninguno lo tiene («max») o no hay cgroup v2. */
export function topeCgroup(s: Sistema = SISTEMA): number | undefined {
  const linea = s
    .leer("/proc/self/cgroup")
    ?.split("\n")
    .find((l) => l.startsWith("0::"));
  if (linea === undefined) return undefined;
  const raiz = "/sys/fs/cgroup";
  let tope: number | undefined;
  for (let dir = join(raiz, linea.slice(3)); ; dir = dirname(dir)) {
    const n = entero(s.leer(join(dir, "memory.max")));
    if (n !== undefined) tope = Math.min(tope ?? n, n);
    if (dir === raiz || !dir.startsWith(raiz)) break;
  }
  return tope;
}

/** La memoria del trabajo, en bytes: lo menor de SLURM_MEM_PER_NODE (MiB), el tope del cgroup y la
 * memoria de la máquina. */
export function memoria(s: Sistema = SISTEMA): number {
  const slurm = entero(s.entorno["SLURM_MEM_PER_NODE"]);
  return Math.min(
    s.totalmem(),
    slurm === undefined ? Infinity : slurm * MIB,
    topeCgroup(s) ?? Infinity,
  );
}

// Medido: el pico de la memoria que no se puede recuperar (anon + shmem de
// memory.stat del trabajo, muestreado cada 0,1 s), en MiB, con cada suite en un solo navegador y 1,
// 2 y 4 trabajadores (--workers):
//
//   suite                         1      2      4    por trabajador más (de 1 a 4)
//   pruebas/navegador, Chromium   662    913   1314   217
//   pruebas/navegador, Firefox   1021   1483   2771   583
//   entorno, Chromium             782   1108   1604   274
//   entorno, Firefox             1216   2081   2993   592
//
// Lo fijo (el corredor de Playwright, el servidor de Vite y lo que lanza entorno.sh; el demonio va
// en Docker, fuera del trabajo) sale de 440 a 620. Con fullyParallel, cualquier trabajador puede
// llevar cualquiera de los dos navegadores: se cuenta Firefox, el mayor, con un margen para lo que
// el muestreo no ve (de 1 a 2 trabajadores, el entorno con Firefox subió 865). Con esto, 2 núcleos y
// 3 GB da 2 trabajadores y 4 núcleos y 4 GB da 4; con 1 GB, 1.
export const FIJO_MIB = 650;
export const CHROMIUM_MIB = 300;
export const FIREFOX_MIB = 600;
export const MARGEN = 1.25;

/** Los navegadores a la vez de Playwright: uno por núcleo, y no más de los que caben en la memoria
 * del trabajo (al menos 1). */
export function trabajadoresPlaywright(s: Sistema = SISTEMA): number {
  const porNavegador = Math.max(CHROMIUM_MIB, FIREFOX_MIB) * MIB * MARGEN;
  const caben = Math.floor((memoria(s) - FIJO_MIB * MIB) / porNavegador);
  return Math.max(1, Math.min(nucleos(s), caben));
}

/** Los procesos de Vitest: uno por núcleo del trabajo. */
export function trabajadoresVitest(s: Sistema = SISTEMA): number {
  return nucleos(s);
}
