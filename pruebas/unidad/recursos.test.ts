// SPDX-License-Identifier: GPL-3.0-or-later
// Cuántos procesos de prueba caben en el trabajo (desarrollo/recursos.ts): de Slurm si está, si no
// de la afinidad y el cgroup del proceso, nunca de los núcleos y la memoria de la máquina.
import { describe, expect, it } from "vitest";
import {
  CHROMIUM_MIB,
  FIJO_MIB,
  FIREFOX_MIB,
  MARGEN,
  memoria,
  nucleos,
  type Sistema,
  topeCgroup,
  trabajadoresPlaywright,
  trabajadoresVitest,
} from "../../desarrollo/recursos.ts";

const MIB = 2 ** 20;
const GIB = 2 ** 30;
// Una máquina de ejemplo: 16 núcleos y 32 GB.
const MAQUINA = { cpus: 16, memoria: 32 * GIB };
const JOB = "/sys/fs/cgroup/system.slice/slurmstepd.scope/job_7/step_0/user/task_0";

/** Un sistema de mentira: `ficheros`, lo que se lee (lo demás no se puede leer). */
function sistema(
  entorno: Record<string, string> = {},
  {
    paralelismo,
    ficheros = {},
  }: { paralelismo?: number | null; ficheros?: Record<string, string> } = {},
): Sistema {
  const p = paralelismo === undefined ? MAQUINA.cpus : paralelismo;
  return {
    entorno,
    paralelismo: p === null ? undefined : () => p,
    cpus: () => MAQUINA.cpus,
    totalmem: () => MAQUINA.memoria,
    leer: (ruta) => ficheros[ruta],
  };
}

/** Los ficheros de un trabajo de Slurm con `mem` bytes: el tope en job_N y en user, como lo pone
 * Slurm; el paso y la tarea, sin tope. */
function cgroupSlurm(mem: number): Record<string, string> {
  return {
    "/proc/self/cgroup": `0::${JOB.slice("/sys/fs/cgroup".length)}\n`,
    [`${JOB}/memory.max`]: "max\n",
    [`${JOB.replace(/\/task_0$/, "")}/memory.max`]: `${String(mem)}\n`,
    [`${JOB.replace(/\/user\/task_0$/, "")}/memory.max`]: "max\n",
    [`${JOB.replace(/\/step_0\/user\/task_0$/, "")}/memory.max`]: `${String(mem)}\n`,
    "/sys/fs/cgroup/system.slice/memory.max": "max\n",
  };
}

describe("los núcleos del trabajo", () => {
  it("SLURM_CPUS_PER_TASK, si está, aunque la afinidad diga más", () => {
    expect(nucleos(sistema({ SLURM_CPUS_PER_TASK: "2" }))).toBe(2);
  });
  it("y la afinidad, si dice menos que SLURM_CPUS_PER_TASK (un trabajo de 4 núcleos puede tener 3)", () => {
    expect(nucleos(sistema({ SLURM_CPUS_PER_TASK: "4" }, { paralelismo: 3 }))).toBe(3);
  });
  it("sin Slurm, la afinidad del proceso (availableParallelism), no los de la máquina", () => {
    expect(nucleos(sistema({}, { paralelismo: 3 }))).toBe(3);
  });
  it("sin availableParallelism, los de la máquina", () => {
    expect(nucleos(sistema({}, { paralelismo: null }))).toBe(MAQUINA.cpus);
  });
  it("un SLURM_CPUS_PER_TASK que no es un número positivo no cuenta", () => {
    for (const v of ["", "0", "-2", "dos", "2x"]) {
      expect(nucleos(sistema({ SLURM_CPUS_PER_TASK: v }, { paralelismo: 3 })), v).toBe(3);
    }
  });
});

describe("la memoria del trabajo", () => {
  it("SLURM_MEM_PER_NODE, en MiB", () => {
    expect(memoria(sistema({ SLURM_MEM_PER_NODE: "3072" }))).toBe(3 * GIB);
  });
  it("sin Slurm, el menor memory.max del cgroup del proceso y de los de encima", () => {
    const f = cgroupSlurm(4 * GIB);
    expect(topeCgroup(sistema({}, { ficheros: f }))).toBe(4 * GIB);
    expect(memoria(sistema({}, { ficheros: f }))).toBe(4 * GIB);
    // Uno más estrecho más abajo manda.
    f[`${JOB}/memory.max`] = `${String(GIB)}\n`;
    expect(memoria(sistema({}, { ficheros: f }))).toBe(GIB);
  });
  it("un contenedor: el cgroup es la raíz, y su memory.max es el tope", () => {
    const f = {
      "/proc/self/cgroup": "0::/\n",
      "/sys/fs/cgroup/memory.max": `${String(2 * GIB)}\n`,
    };
    expect(memoria(sistema({}, { ficheros: f }))).toBe(2 * GIB);
  });
  it("con Slurm y el cgroup, lo menor de los dos", () => {
    const f = cgroupSlurm(2 * GIB);
    expect(memoria(sistema({ SLURM_MEM_PER_NODE: "4096" }, { ficheros: f }))).toBe(2 * GIB);
    expect(
      memoria(sistema({ SLURM_MEM_PER_NODE: "1024" }, { ficheros: cgroupSlurm(4 * GIB) })),
    ).toBe(GIB);
  });
  it("sin tope («max» en todos), sin cgroup v2 o sin poder leerlo: la de la máquina", () => {
    const sinTope = Object.fromEntries(
      Object.entries(cgroupSlurm(GIB)).map(([k, v]) => [k, k.endsWith("memory.max") ? "max\n" : v]),
    );
    expect(memoria(sistema({}, { ficheros: sinTope }))).toBe(MAQUINA.memoria);
    expect(memoria(sistema({}, { ficheros: { "/proc/self/cgroup": "1:memory:/a\n" } }))).toBe(
      MAQUINA.memoria,
    );
    expect(memoria(sistema())).toBe(MAQUINA.memoria);
  });
});

describe("los navegadores a la vez de Playwright", () => {
  const porNavegador = Math.max(CHROMIUM_MIB, FIREFOX_MIB) * MIB * MARGEN;
  const cabenEn = (mem: number) => Math.floor((mem - FIJO_MIB * MIB) / porNavegador);

  it("lo que se cuenta por trabajador cubre cada pico medido (desarrollo/recursos.ts)", () => {
    // Por suite y navegador, el pico en MiB con 1, 2 y 4 trabajadores: anon + shmem del trabajo.
    const medidos: Record<string, [number, number, number]> = {
      "pruebas/navegador, Chromium": [662, 913, 1314],
      "pruebas/navegador, Firefox": [1021, 1483, 2771],
      "entorno, Chromium": [782, 1108, 1604],
      "entorno, Firefox": [1216, 2081, 2993],
    };
    const picos = Object.entries(medidos).flatMap(([suite, p]) =>
      [1, 2, 4].map((n, i) => ({ suite, n, pico: p[i] ?? 0 })),
    );
    for (const { suite, n, pico } of picos) {
      expect(
        FIJO_MIB + n * Math.max(CHROMIUM_MIB, FIREFOX_MIB) * MARGEN,
        `${suite}, ${String(n)}`,
      ).toBeGreaterThanOrEqual(pico);
    }
    // Y sin el margen, alguno no: el margen no sobra.
    expect(picos.some(({ n, pico }) => FIJO_MIB + n * FIREFOX_MIB < pico)).toBe(true);
  });
  it("con lo medido, 4 núcleos y 4 GB da 4 navegadores y 2 núcleos y 3 GB, 2", () => {
    const en = (c: string, mem: string) =>
      trabajadoresPlaywright(sistema({ SLURM_CPUS_PER_TASK: c, SLURM_MEM_PER_NODE: mem }));
    expect(en("4", "4096")).toBe(4);
    expect(en("2", "3072")).toBe(2);
    // Y con 8 núcleos y 4G (lo que mató a Firefox con 8 navegadores), 4.
    expect(en("8", "4096")).toBe(4);
  });
  it("uno por núcleo cuando la memoria sobra", () => {
    expect(
      trabajadoresPlaywright(sistema({ SLURM_CPUS_PER_TASK: "4", SLURM_MEM_PER_NODE: "65536" })),
    ).toBe(4);
  });
  it("la memoria lo limita: los que caben con lo fijo y lo de cada navegador", () => {
    for (const mib of [1024, 1536, 2048, 3072, 4096, 6144]) {
      const s = sistema({ SLURM_CPUS_PER_TASK: "16", SLURM_MEM_PER_NODE: String(mib) });
      const w = trabajadoresPlaywright(s);
      expect(w, `${String(mib)} MiB`).toBe(Math.max(1, Math.min(16, cabenEn(mib * MIB))));
      // Y con esos, lo medido (sin el margen) cabe, salvo cuando ni uno cabe y va uno igual.
      if (w > 1) {
        expect(
          FIJO_MIB + w * Math.max(CHROMIUM_MIB, FIREFOX_MIB),
          `${String(mib)} MiB`,
        ).toBeLessThanOrEqual(mib);
      }
    }
  });
  it("al menos uno, aunque no quepa", () => {
    expect(
      trabajadoresPlaywright(sistema({ SLURM_CPUS_PER_TASK: "4", SLURM_MEM_PER_NODE: "1" })),
    ).toBe(1);
  });
  it("sin Slurm: la afinidad y el tope del cgroup", () => {
    expect(
      trabajadoresPlaywright(sistema({}, { paralelismo: 2, ficheros: cgroupSlurm(64 * GIB) })),
    ).toBe(2);
  });
});

describe("los procesos de Vitest", () => {
  it("uno por núcleo del trabajo", () => {
    expect(trabajadoresVitest(sistema({ SLURM_CPUS_PER_TASK: "2" }))).toBe(2);
    expect(trabajadoresVitest(sistema({}, { paralelismo: 4 }))).toBe(4);
  });
});

describe("las configuraciones lo usan", () => {
  it("playwright.config.ts: los navegadores a la vez, de desarrollo/recursos.ts", async () => {
    const { default: config } = await import("../../playwright.config.ts");
    expect(config.workers).toBe(trabajadoresPlaywright());
  });
  it("vite.config.ts: los procesos de Vitest, de desarrollo/recursos.ts", async () => {
    // La configuración es una función (vite.config.ts: construir sin OIDC no se puede): la de servir.
    const { default: configuracion } = await import("../../vite.config.ts");
    const config = configuracion({ command: "serve", mode: "test" });
    expect(config.test?.maxWorkers).toBe(trabajadoresVitest());
  });
});
