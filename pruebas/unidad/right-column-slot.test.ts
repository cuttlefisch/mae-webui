// SPDX-License-Identifier: GPL-3.0-or-later
// Quitar la columna derecha la suelta (destroy), también con la KB retirada (app.ts).
import { readFileSync } from "node:fs";
import { sinComentarios } from "../comun/sin-comentarios.ts";
import { describe, expect, it, vi } from "vitest";
import { RightColumnSlot } from "../../src/editor/right-column-slot.ts";

describe("la columna derecha de la app", () => {
  it("hide() suelta la columna y vacía su sitio; la siguiente es nueva", () => {
    const made: { destroy: ReturnType<typeof vi.fn> }[] = [];
    const place = {
      column: { replaceChildren: vi.fn() },
      frame: { toggleAttribute: vi.fn(() => true) },
      fold: { hidden: false },
    };
    const slot = new RightColumnSlot(
      () => {
        const c = { destroy: vi.fn<() => void>() };
        made.push(c);
        return c;
      },
      () => place,
    );
    const first = slot.get();
    expect(slot.get()).toBe(first);
    slot.hide();
    expect(made[0]?.destroy).toHaveBeenCalledTimes(1);
    expect(place.column.replaceChildren).toHaveBeenCalledWith();
    expect(place.frame.toggleAttribute).toHaveBeenCalledWith("data-sin-derecha", true);
    expect(place.fold.hidden).toBe(true);
    slot.drop();
    expect(made[0]?.destroy).toHaveBeenCalledTimes(1);
    expect(slot.get()).not.toBe(first);
  });

  // app.ts runs on import and cannot be mounted here: its wiring is read from the source.
  const app = sinComentarios(
    readFileSync(new URL("../../src/editor/app.ts", import.meta.url), "utf8"),
  );

  it("app.ts la suelta cuando la KB se retira", () => {
    const withdrawn = /if \(kbRetirada\) \{([\s\S]*?)\n {2}\}/.exec(app)?.[1];
    expect(withdrawn).toContain("derecha.hide();");
  });

  it("app.ts no tiene otra manera de quitarla", () => {
    expect(app).not.toMatch(/derecha\??\.destroy\(|derecha = undefined/);
  });
});
