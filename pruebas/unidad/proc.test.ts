// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que desarrollo/medir-lector.ts lee de /proc (desarrollo/proc.ts) de un proceso que puede salir a
// media medida: ENOENT y ESRCH son «salió» (undefined), no un error que tumba la medida; cualquier
// otro error sigue siendo un error.
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { cpuProceso, type LeerProc, nombreProceso, salio } from "../../desarrollo/proc.ts";

/** Un proceso que ya salió (y se recogió): su /proc/<pid> ya no está. */
function pidQueSalio(): number {
  const r = spawnSync(process.execPath, ["-e", ""]);
  expect(r.status).toBe(0);
  expect(r.pid).toBeGreaterThan(0);
  return r.pid;
}

/** Un /proc de mentira cuya lectura falla con `codigo`. */
const fallaCon =
  (codigo: string): LeerProc =>
  () => {
    throw Object.assign(new Error(codigo), { code: codigo });
  };

// Una línea de /proc/<pid>/stat con un nombre que lleva «)» y espacios: utime 250 y stime 50.
const STAT = "4242 (a) b (c) S 1 4242 4242 0 -1 4194560 100 0 0 0 250 50 0 0 20 0 1 0 99 0 0\n";

describe("/proc de un proceso que puede salir a media medida", () => {
  it("de un proceso que ya salió: nombre y CPU, undefined (ENOENT), no una excepción", () => {
    const pid = pidQueSalio();
    expect(nombreProceso(pid)).toBeUndefined();
    expect(cpuProceso(pid, 100)).toBeUndefined();
  });

  it("si sale mientras se lee (ESRCH): undefined", () => {
    expect(nombreProceso(1, fallaCon("ESRCH"))).toBeUndefined();
    expect(cpuProceso(1, 100, fallaCon("ESRCH"))).toBeUndefined();
    expect(cpuProceso(1, 100, fallaCon("ENOENT"))).toBeUndefined();
  });

  it("cualquier otro error sigue siendo un error (EACCES, EIO)", () => {
    for (const codigo of ["EACCES", "EIO"]) {
      expect(salio(Object.assign(new Error(), { code: codigo }))).toBe(false);
      expect(() => nombreProceso(1, fallaCon(codigo))).toThrow(codigo);
      expect(() => cpuProceso(1, 100, fallaCon(codigo))).toThrow(codigo);
    }
    expect(salio(undefined)).toBe(false);
  });

  it("de uno vivo (este proceso): su nombre y su CPU", () => {
    expect(nombreProceso(process.pid)).toMatch(/\S/);
    expect(cpuProceso(process.pid, 100)).toBeGreaterThan(0);
  });

  it("el stat se lee tras el ÚLTIMO «)» (el nombre puede llevar «)» y espacios), y lee el fichero del pid", () => {
    const rutas: string[] = [];
    const leer: LeerProc = (ruta) => {
      rutas.push(ruta);
      return ruta.endsWith("/stat") ? STAT : "mae-daemon\n";
    };
    expect(cpuProceso(4242, 100, leer)).toBe(3);
    expect(nombreProceso(4242, leer)).toBe("mae-daemon");
    expect(rutas).toEqual(["/proc/4242/stat", "/proc/4242/comm"]);
  });
});
