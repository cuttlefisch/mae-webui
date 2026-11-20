// SPDX-License-Identifier: GPL-3.0-or-later
// pruebas/comun/sonda-en-claro.ts, contra servidores falsos en el bucle local: que distingue una
// conexión rechazada o cortada sin un byte (nadie contesta) de una que contesta, y que «pendiente» no
// pasa callando. El caso que la hizo falta: Docker sin privilegios acepta por una dirección externa y
// corta, y con carga el corte llegó después de los 1,5 s de la sonda de antes, que lo tomó por un
// escucha (dos veces).
import { spawnSync } from "node:child_process";
import { createServer, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { explicar, PLAZOS_MS, sondearEnClaro, tiempoMaximo } from "../comun/sonda-en-claro.ts";

/** Lo que mandó el demonio a un `$/ping` en claro (medido): una alerta TLS. */
const ALERTA = Buffer.from("15030300020232", "hex");

const cerrar: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cerrar.splice(0)) await c();
});

/** Un servidor en 127.0.0.1 (un puerto libre) que hace `alConectar` con cada conexión. */
async function servidor(alConectar: (s: Socket) => void): Promise<number> {
  const conexiones = new Set<Socket>();
  const srv = createServer((s) => {
    conexiones.add(s);
    s.on("error", () => undefined);
    s.on("close", () => conexiones.delete(s));
    alConectar(s);
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  cerrar.push(
    () =>
      new Promise<void>((r) => {
        for (const s of conexiones) s.destroy();
        srv.close(() => {
          r();
        });
      }),
  );
  const dir = srv.address();
  if (dir === null || typeof dir === "string") throw new Error("sin puerto");
  return dir.port;
}

/** Un puerto en el que nadie escucha (lo abre y lo cierra). */
async function puertoCerrado(): Promise<number> {
  const srv = createServer();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const dir = srv.address();
  if (dir === null || typeof dir === "string") throw new Error("sin puerto");
  await new Promise<void>((r) => {
    srv.close(() => {
      r();
    });
  });
  return dir.port;
}

describe("la sonda en claro", () => {
  it("donde no escucha nadie: rechazada, y nadie contesta", async () => {
    const r = await sondearEnClaro("127.0.0.1", await puertoCerrado());
    expect(r.alcance).toBe("no");
    expect(r.intentos).toEqual([{ tipo: "rechazada", conecto: false, codigo: "ECONNREFUSED" }]);
  });

  it("acepta y corta (RST) sin un byte, después de los 1,5 s de antes: nadie contesta", async () => {
    // Como rootlessport por una dirección externa, con la carga que hizo fallar a la sonda de antes.
    const puerto = await servidor((s) => setTimeout(() => s.resetAndDestroy(), 1_700));
    const r = await sondearEnClaro("127.0.0.1", puerto);
    expect(r.alcance, explicar("127.0.0.1", puerto, r)).toBe("no");
    expect(r.intentos).toEqual([{ tipo: "cortada", conecto: true, codigo: "ECONNRESET" }]);
  });

  it("acepta y cierra (fin de flujo) sin un byte: nadie contesta", async () => {
    const puerto = await servidor((s) => setTimeout(() => s.end(), 20));
    const r = await sondearEnClaro("127.0.0.1", puerto);
    expect(r.alcance).toBe("no");
    expect(r.intentos).toEqual([{ tipo: "cortada", conecto: true, codigo: "EOF" }]);
  });

  it("si el corte llega después del plazo, lo repite con uno más largo, y lo ve", async () => {
    const puerto = await servidor((s) => setTimeout(() => s.resetAndDestroy(), 300));
    const r = await sondearEnClaro("127.0.0.1", puerto, [100, 3_000]);
    expect(r.alcance, explicar("127.0.0.1", puerto, r)).toBe("no");
    expect(r.intentos.map((s) => s.tipo)).toEqual(["pendiente", "cortada"]);
  });

  it("alguien que contesta: sí, con lo que mandó", async () => {
    const puerto = await servidor((s) => s.once("data", () => s.end(ALERTA)));
    const r = await sondearEnClaro("127.0.0.1", puerto);
    expect(r.alcance).toBe("sí");
    expect(r.recibido).toEqual(ALERTA);
    expect(r.intentos).toHaveLength(1);
  });

  it("contesta y después corta (RST): cuenta lo que llegó", async () => {
    const puerto = await servidor((s) =>
      s.once("data", () => {
        s.write(ALERTA);
        setTimeout(() => s.resetAndDestroy(), 100);
      }),
    );
    const r = await sondearEnClaro("127.0.0.1", puerto);
    expect(r.alcance, explicar("127.0.0.1", puerto, r)).toBe("sí");
    expect(r.recibido).toEqual(ALERTA);
  });

  it("nadie corta ni contesta: «sin saber» tras todos los intentos, y el fallo dice quién escucha", async () => {
    const puerto = await servidor(() => undefined);
    const r = await sondearEnClaro("127.0.0.1", puerto, [50, 100]);
    expect(r.alcance).toBe("sin saber");
    expect(r.intentos).toEqual([
      { tipo: "pendiente", conecto: true },
      { tipo: "pendiente", conecto: true },
    ]);
    const m = explicar("127.0.0.1", puerto, r);
    expect(m).toContain(`127.0.0.1:${String(puerto)}: sin saber tras 2 intentos`);
    expect(m).toContain(`quién escucha en :${String(puerto)} (ss -ltnp):`);
    // Donde está ss (el puesto; la imagen de la canalización no lo lleva), su línea del servidor.
    if (spawnSync("ss", ["-V"]).status === 0) {
      expect(m).toMatch(new RegExp(`LISTEN .*127\\.0\\.0\\.1:${String(puerto)}\\b`));
    }
  });

  it("los plazos: el primero, más que los 1,5 s que se quedaron cortos; cada uno más largo; pocos", () => {
    expect(PLAZOS_MS[0]).toBeGreaterThan(1_500);
    for (let i = 1; i < PLAZOS_MS.length; i++) {
      expect(PLAZOS_MS[i]).toBeGreaterThan(PLAZOS_MS[i - 1] ?? Infinity);
    }
    expect(PLAZOS_MS.length).toBeGreaterThan(1);
    expect(PLAZOS_MS.length).toBeLessThanOrEqual(3);
    // Lo que da a cada prueba de seguridad.test.ts cubre todos los intentos de cada sonda, con
    // las direcciones que tenga el puesto.
    const total = PLAZOS_MS.reduce((a, b) => a + b, 0);
    for (const n of [1, 2, 3, 6]) expect(tiempoMaximo(n), String(n)).toBeGreaterThan(n * total);
  });
});
