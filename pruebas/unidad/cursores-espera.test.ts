// SPDX-License-Identifier: GPL-3.0-or-later
// El cursor de MAE es opaco también en la lista publicada, y la reconexión del proveedor lleva azar.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProveedorMae } from "../../src/editor/proveedor.ts";
import { llamarListaPublicada } from "../../src/editor/publicada.ts";
import type { Pedir } from "../../src/editor/revisiones.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("la lista publicada sigue un cursor que en el orden de JavaScript va antes que el anterior", async () => {
  // En bytes (MAE), U+FFFD va antes que U+10000; en unidades UTF-16 (JavaScript), después.
  const cursors = [String.fromCodePoint(0xfffd), String.fromCodePoint(0x10000), null];
  const asked: unknown[] = [];
  const pedir: Pedir = (_u, i) => {
    const body = JSON.parse(i.body as string) as { params: { after?: string } };
    asked.push(body.params.after);
    const result = { view: "published", nodes: [], next_after: cursors[asked.length - 1] };
    return Promise.resolve(
      new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
  };
  await expect(
    llamarListaPublicada("0b8c5d0e-3f4a-4c61-9d2e-5a7b8c9d0e1f", pedir),
  ).resolves.toEqual({ nodes: [], entera: true });
  expect(asked).toEqual([undefined, cursors[0], cursors[1]]);
});

describe("la reconexión, sin `espera` propia", () => {
  it("espera al azar entre 0 y el tope de cada intento", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    let attempts = 0;
    const p = new ProveedorMae({
      kb: "kb1",
      conectar: () => {
        attempts++;
        return Promise.reject(new Error("demonio caído"));
      },
    });
    // La mitad de 500, 1000 y 2000 ms.
    for (const [ms, expected] of [
      [249, 1],
      [1, 2],
      [499, 2],
      [1, 3],
      [999, 3],
      [1, 4],
    ] as const) {
      await vi.advanceTimersByTimeAsync(ms);
      expect(attempts).toBe(expected);
    }
    p.cerrar();
  });
});
