// SPDX-License-Identifier: GPL-3.0-or-later
// Los cubos por persona (src/servicio/bff/guardas.ts): no se guardan para siempre, y quitar uno no
// cambia lo que le cabe a nadie.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Cubos } from "../../src/servicio/bff/guardas.ts";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(1_000_000);
});
afterEach(() => {
  vi.useRealTimers();
});
const pasan = (ms: number) => vi.setSystemTime(Date.now() + ms);

describe("Cubos", () => {
  it("un cubo sin uso, ya lleno, se quita; el de quien sigue gastando, no", () => {
    // 1 por segundo, 10 de golpe: vacío, se llena en 10 s.
    const c = new Cubos(1, 10);
    for (let i = 0; i < 50; i++) c.de(`s${String(i)}`).tomar();
    pasan(9_000);
    expect(c.de("activa").tomar(10)).toBe(true);
    expect(c.cuantos).toBe(51);
    pasan(1_000);
    const activa = c.de("activa");
    expect(c.cuantos).toBe(1);
    // Lo suyo, igual que antes: solo lo repuesto en 1 s.
    expect(activa.tomar()).toBe(true);
    expect(activa.tomar()).toBe(false);
  });
});
