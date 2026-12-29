// SPDX-License-Identifier: GPL-3.0-or-later
// El selector del idioma (src/editor/selector-idioma.ts; ADR-0022, punto 2).
import { describe, expect, it } from "vitest";
import { uiLanguage, type Language } from "../../src/editor/idioma.ts";
import { languageControl, saveLanguage } from "../../src/editor/selector-idioma.ts";
import { CONTROLS_TEXT } from "../../src/editor/textos-controles.ts";

function memory() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
  };
}

const blocked = (): never => {
  throw new DOMException("bloqueado", "SecurityError");
};

/** Lo que el control usa de un elemento (las pruebas no tienen DOM). */
class Fake {
  type = "";
  lang = "";
  className = "";
  textContent = "";
  attributes = new Map<string, string>();
  children: Fake[] = [];
  click: () => void = () => undefined;
  setAttribute(k: string, v: string) {
    this.attributes.set(k, v);
  }
  append(...c: Fake[]) {
    this.children.push(...c);
  }
  addEventListener(_type: string, f: () => void) {
    this.click = f;
  }
}
const doc = { createElement: () => new Fake() } as unknown as Document;

function control(current: Language, storage: () => Pick<Storage, "setItem">) {
  let reloads = 0;
  const group = languageControl(doc, current, () => reloads++, storage) as unknown as Fake;
  return { group, buttons: group.children, reloads: () => reloads };
}

describe("el selector del idioma", () => {
  it("lo que se escribe es lo que se lee", () => {
    const s = memory();
    for (const l of ["es", "en"] as const) {
      expect(saveLanguage(l, () => s)).toBe(true);
      expect(uiLanguage(s)).toBe(l);
    }
  });

  it("cada opción en su idioma, con su lang, y la actual marcada", () => {
    for (const current of ["en", "es"] as const) {
      const { group, buttons } = control(current, memory);
      expect(group.attributes.get("aria-label")).toBe(CONTROLS_TEXT[current].language.label);
      expect(buttons.map((b) => [b.textContent, b.lang, b.attributes.get("aria-pressed")])).toEqual(
        [
          ["English", "en", String(current === "en")],
          ["Español", "es", String(current === "es")],
        ],
      );
    }
  });

  it("elegir la otra la recuerda y vuelve a cargar; la actual no hace nada", () => {
    const s = memory();
    const { buttons, reloads } = control("en", () => s);
    buttons[0]?.click();
    expect(reloads()).toBe(0);
    buttons[1]?.click();
    expect(uiLanguage(s)).toBe("es");
    expect(reloads()).toBe(1);
  });

  it("sin almacenamiento, ni se rompe ni vuelve a cargar", () => {
    const full = () => ({ setItem: blocked });
    for (const storage of [blocked, full]) {
      const { buttons, reloads } = control("en", storage);
      expect(() => buttons[1]?.click()).not.toThrow();
      expect(reloads()).toBe(0);
    }
  });
});
