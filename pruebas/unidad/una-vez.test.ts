// SPDX-License-Identifier: GPL-3.0-or-later
// La carga de una sola vez (src/comun/una-vez.ts): un fallo pasajero no se queda guardado.
import { describe, expect, it } from "vitest";
import { unaVez } from "../../src/comun/una-vez.ts";

describe("unaVez", () => {
  it("tras un fallo vuelve a traerlo, y lo traído ya no se pide más", async () => {
    let veces = 0;
    const traer = unaVez(() =>
      ++veces === 1 ? Promise.reject(new Error("sin red")) : Promise.resolve("bytes"),
    );
    await expect(traer()).rejects.toThrow("sin red");
    await expect(traer()).resolves.toBe("bytes");
    await expect(traer()).resolves.toBe("bytes");
    expect(veces).toBe(2);
  });

  it("dos a la vez comparten la petición; un fallo definitivo no se reintenta", async () => {
    let veces = 0;
    const traer = unaVez(
      () => {
        veces++;
        return Promise.reject(new Error("huella"));
      },
      () => true,
    );
    const [a, b] = [traer(), traer()];
    await expect(a).rejects.toThrow("huella");
    await expect(b).rejects.toThrow("huella");
    await expect(traer()).rejects.toThrow("huella");
    expect(veces).toBe(1);
  });
});
