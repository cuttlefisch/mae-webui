// SPDX-License-Identifier: GPL-3.0-or-later
// La papelera (src/editor/papelera.ts): la lista y el estado de «Deshacer» con su plazo, sin DOM.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  crearDeshacer,
  listaDePapelera,
  PLAZO_DESHACER_MS,
  type EstadoDeshacer,
} from "../../src/editor/papelera.ts";

describe("listaDePapelera", () => {
  it("de id → título, por título y luego por id; sin ninguna, vacía", () => {
    expect(listaDePapelera({})).toEqual([]);
    expect(listaDePapelera({ c: "Beta", b: "Alfa", a: "Beta" }).map((f) => f.id)).toEqual([
      "b",
      "a",
      "c",
    ]);
  });
});

describe("crearDeshacer", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function montar() {
    const vistos: EstadoDeshacer[] = [];
    const pedidas: [string, string][] = [];
    const respuestas: { ok: () => void; mal: (e: unknown) => void }[] = [];
    const d = crearDeshacer({
      restaurar: (id, titulo) => {
        pedidas.push([id, titulo]);
        return new Promise<void>((ok, mal) => respuestas.push({ ok, mal }));
      },
      pintar: (e) => vistos.push(e),
    });
    return { d, pedidas, respuestas, ultimo: () => vistos.at(-1) };
  }

  it("se ofrece durante 10 minutos y luego se va", () => {
    const m = montar();
    m.d.borrada("n1", "uno");
    vi.advanceTimersByTime(PLAZO_DESHACER_MS - 1);
    expect(m.ultimo()).toEqual({ id: "n1", titulo: "uno", fase: "borrada" });
    vi.advanceTimersByTime(1);
    expect(m.ultimo()).toBeNull();
    m.d.deshacer();
    expect(m.pedidas).toEqual([]);
  });

  it("deshacer restaura con el id y el título, una vez, y no vence en vuelo", async () => {
    const m = montar();
    m.d.borrada("n1", "uno");
    m.d.deshacer();
    m.d.deshacer();
    expect(m.pedidas).toEqual([["n1", "uno"]]);
    vi.advanceTimersByTime(PLAZO_DESHACER_MS);
    expect(m.ultimo()?.fase).toBe("restaurando");
    m.respuestas[0]?.ok();
    await vi.advanceTimersByTimeAsync(0);
    expect(m.ultimo()?.fase).toBe("restaurada");
  });

  it("una negativa se queda, con su error, y se puede volver a probar", async () => {
    const m = montar();
    m.d.borrada("n1", "uno");
    m.d.deshacer();
    const error = new Error("in_bin");
    m.respuestas[0]?.mal(error);
    await vi.advanceTimersByTimeAsync(PLAZO_DESHACER_MS * 2);
    expect(m.ultimo()).toEqual({ id: "n1", titulo: "uno", fase: "borrada", error });
    m.d.deshacer();
    expect(m.pedidas.length).toBe(2);
  });

  it("la respuesta de un borrado anterior no toca el aviso del último", async () => {
    const m = montar();
    m.d.borrada("n1", "uno");
    m.d.deshacer();
    m.d.borrada("n2", "dos");
    m.respuestas[0]?.ok();
    await vi.advanceTimersByTimeAsync(0);
    expect(m.ultimo()).toEqual({ id: "n2", titulo: "dos", fase: "borrada" });
  });
});
