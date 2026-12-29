// SPDX-License-Identifier: GPL-3.0-or-later
// Una lectura que vuelve sin sesión (401) avisa a la página (no-session.ts), que mira si terminó; las
// demás negativas, no: ninguna de ellas dice que la sesión se acabara.
import { describe, expect, it } from "vitest";
import { onNoSession } from "../../src/editor/no-session.ts";
import { postRpc, subirPdf } from "../../src/editor/revisiones.ts";

describe("una lectura sin sesión", () => {
  it("con un 401 avisa, y falla como siempre; con 200, 403, 404 o 502, no avisa; y deja de avisar a quien ya no oye", async () => {
    let avisos = 0;
    const dejar = onNoSession(() => {
      avisos++;
    });
    const leer = (status: number) =>
      postRpc("/_/kb/query", "kb/query.get", {}, () =>
        Promise.resolve(new Response(status === 200 ? "{}" : "", { status })),
      );
    await expect(leer(200)).resolves.toEqual({});
    for (const status of [403, 404, 502]) await expect(leer(status)).rejects.toThrow();
    expect(avisos).toBe(0);
    await expect(leer(401)).rejects.toThrow();
    expect(avisos).toBe(1);
    dejar();
    await expect(leer(401)).rejects.toThrow();
    expect(avisos).toBe(1);
  });

  it("subir un PDF con la sesión acabada también avisa; con 403, no", async () => {
    let avisos = 0;
    const dejar = onNoSession(() => {
      avisos++;
    });
    const subir = (status: number) =>
      subirPdf("kb", new TextEncoder().encode("%PDF-1.4\n"), () =>
        Promise.resolve(new Response("", { status })),
      );
    await expect(subir(403)).rejects.toThrow();
    expect(avisos).toBe(0);
    await expect(subir(401)).rejects.toThrow();
    expect(avisos).toBe(1);
    dejar();
  });
});
