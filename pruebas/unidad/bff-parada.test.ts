// SPDX-License-Identifier: GPL-3.0-or-later
// Cómo para el servidor (src/servicio/bff/parada.ts): una señal cierra, las demás no; la gracia corta lo
// que queda; si el servidor no acaba en el plazo, se sale con 1. Con un servidor de mentira y relojes
// de mentira: el plazo de verdad son 15 s. Que principal.ts lo use con señales de verdad lo prueba
// bff-principal.test.ts.
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLAZO_DEMONIO_MS } from "../../src/servicio/bff/lector.ts";
import { crearParada, GRACIA_MS, PLAZO_PARADA_MS } from "../../src/servicio/bff/parada.ts";
import { PLAZO_CIERRE_MS } from "../../src/servicio/bff/ws.ts";

class ServidorFalso extends EventEmitter {
  cortadas = 0;
  closeAllConnections(): void {
    this.cortadas++;
  }
}

let servidor: ServidorFalso;
let cerrar: ReturnType<typeof vi.fn>;
let salidas: number[];
let lineas: string[];
let parar: (senal: string) => void;

beforeEach(() => {
  vi.useFakeTimers();
  servidor = new ServidorFalso();
  cerrar = vi.fn();
  salidas = [];
  lineas = [];
  parar = crearParada(servidor, cerrar as () => void, {
    salir: (c) => salidas.push(c),
    registro: (l) => lineas.push(l),
  });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("parar", () => {
  it("la señal cierra; cuando el servidor acaba, sale con 0", () => {
    parar("SIGTERM");
    expect(cerrar).toHaveBeenCalledTimes(1);
    expect(salidas).toEqual([]);
    servidor.emit("close");
    expect(salidas).toEqual([0]);
    expect(lineas).toEqual([
      "servidor: SIGTERM: se deja de aceptar y se cierra",
      "servidor: cerrado",
    ]);
  });

  it("una segunda señal no hace nada: ni otro cierre, ni otra línea, ni otra salida", () => {
    parar("SIGTERM");
    parar("SIGTERM");
    parar("SIGINT");
    expect(cerrar).toHaveBeenCalledTimes(1);
    expect(lineas).toHaveLength(1);
    servidor.emit("close");
    expect(salidas).toEqual([0]);
  });

  it("a los GRACIA_MS se cortan las conexiones que quedan, y no antes", () => {
    parar("SIGTERM");
    vi.advanceTimersByTime(GRACIA_MS - 1);
    expect(servidor.cortadas).toBe(0);
    vi.advanceTimersByTime(1);
    expect(servidor.cortadas).toBe(1);
    expect(salidas).toEqual([]);
  });

  it("si el servidor no acaba en PLAZO_PARADA_MS: sale con 1, y no antes", () => {
    parar("SIGTERM");
    vi.advanceTimersByTime(PLAZO_PARADA_MS - 1);
    expect(salidas).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(salidas).toEqual([1]);
    expect(lineas.at(-1)).toMatch(/plazo/);
  });

  it("sin señal, nada", () => {
    vi.advanceTimersByTime(PLAZO_PARADA_MS * 2);
    expect(cerrar).not.toHaveBeenCalled();
    expect(salidas).toEqual([]);
  });
});

describe("los plazos", () => {
  it("la gracia deja acabar una petición al demonio con el plazo de omisión del lector", () => {
    expect(GRACIA_MS).toBeGreaterThanOrEqual(PLAZO_DEMONIO_MS);
  });
  it("el plazo, después de la gracia y del cierre de un WebSocket, y antes de los 20 s del orquestador (docs/despliegue.org)", () => {
    expect(PLAZO_PARADA_MS).toBeGreaterThan(GRACIA_MS + PLAZO_CIERRE_MS);
    expect(PLAZO_PARADA_MS).toBeLessThan(20_000);
  });
});
