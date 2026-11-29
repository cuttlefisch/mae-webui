// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que corre con Node tal cual, sin empaquetador (el almacén de lectura, desarrollo/lector.ts, y el
// servicio de lectura): sus módulos tienen que cargar con la resolución de
// Node, que pide la extensión en cada import relativo. Vite y Vitest resuelven un import sin ella,
// así que el resto de las pruebas no lo ve (2026-11-21: componer.ts importaba "./lista-cerrada" y el
// almacén no arrancaba).
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const MODULOS = [
  "src/mae-org/componer.ts",
  "src/lector/almacen.ts",
  "src/lector/destino-ficheros.ts",
  "src/lector/compositor.ts",
  "src/lector/fuente-mae.ts",
  "src/lector/mae-org-node.ts",
  "src/servicio/servidor.ts",
  "src/servicio/acceso.ts",
];

describe("lo que corre con Node tal cual", () => {
  it(
    "cada módulo carga con la resolución de Node (sin empaquetador)",
    () => {
      for (const m of MODULOS) {
        const r = spawnSync(
          process.execPath,
          ["--input-type=module", "-e", `await import("./${m}");`],
          {
            encoding: "utf8",
            timeout: 30_000,
          },
        );
        expect(
          r.status,
          `${m}: ${r.stderr.split("\n").find((l) => l.includes("Error")) ?? r.stderr}`,
        ).toBe(0);
      }
      // Ocho procesos de Node, uno tras otro (~4,4 s solos): con el tope de Vitest (5 s), con la suite
      // entera en paralelo pasaba de él (29/11). El tope es el de cada proceso (30 s), por los ocho: un
      // seguro contra un proceso colgado, no una medida de tiempo.
    },
    8 * 30_000,
  );
});
