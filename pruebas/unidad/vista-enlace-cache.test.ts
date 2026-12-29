// SPDX-License-Identifier: GPL-3.0-or-later
// Lo guardado de la vista previa de un enlace (vista-enlace.ts) caduca y tiene tope.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetPreviews, previewOfPage, setPreviewRead } from "../../src/editor/vista-enlace.ts";

/** Las lecturas pedidas, por página; cada una contesta con un cuerpo nuevo. */
let reads: string[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  reads = [];
  forgetPreviews();
  setPreviewRead((_m, p) => {
    reads.push(String(p["node_id"]));
    return Promise.resolve({ title: "T", body: `v${String(reads.length)}` });
  });
});
afterEach(() => {
  vi.useRealTimers();
});

const readsOf = (id: string): number => reads.filter((r) => r === id).length;

describe("los globos de enlace guardados en la pestaña", () => {
  it("una página editada sale nueva a los cinco minutos, no antes", async () => {
    expect(await previewOfPage("x")).toEqual({ title: "T", text: "v1" });
    vi.advanceTimersByTime(4 * 60_000);
    expect(await previewOfPage("x")).toEqual({ title: "T", text: "v1" });
    // Usarla no la rejuvenece.
    vi.advanceTimersByTime(60_000);
    expect(await previewOfPage("x")).toEqual({ title: "T", text: "v2" });
  });

  it("guarda 200 páginas y quita la usada hace más tiempo", async () => {
    for (let i = 0; i < 200; i++) await previewOfPage(`p${String(i)}`);
    await previewOfPage("p0");
    await previewOfPage("one-more");
    await previewOfPage("p0");
    expect(readsOf("p0")).toBe(1);
    await previewOfPage("p1");
    expect(readsOf("p1")).toBe(2);
  });

  it("una lectura vieja que falla tarde no borra la nueva que la sustituyó", async () => {
    let fallar: (e: Error) => void = () => undefined;
    setPreviewRead((_m, p) => {
      reads.push(String(p["node_id"]));
      return reads.length === 1
        ? new Promise((_bien, mal) => (fallar = mal))
        : Promise.resolve({ title: "T", body: "nueva" });
    });
    const vieja = previewOfPage("x");
    vi.advanceTimersByTime(5 * 60_000);
    expect(await previewOfPage("x")).toEqual({ title: "T", text: "nueva" });
    fallar(new Error("tarde"));
    expect(await vieja).toEqual({ unavailable: true });
    expect(await previewOfPage("x")).toEqual({ title: "T", text: "nueva" });
    expect(readsOf("x")).toBe(2);
  });
});
