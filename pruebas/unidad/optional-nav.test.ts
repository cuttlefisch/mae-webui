// SPDX-License-Identifier: GPL-3.0-or-later
// Optional KB-view nav links (src/editor/optional-nav.ts): shown only once the view is confirmed
// available, so a click never dead-ends on an http_404 (issue #12 Floors, issue #13 Review).
import { describe, expect, it } from "vitest";
import {
  applyOptionalNav,
  kbOffersView,
  optionalNavShown,
  reviewEnabled,
} from "../../src/editor/optional-nav.ts";

describe("optionalNavShown", () => {
  it("shown only when confirmed available; hidden while unknown or absent (never a 404)", () => {
    expect(optionalNavShown(true)).toBe(true);
    expect(optionalNavShown(false)).toBe(false);
    expect(optionalNavShown(undefined)).toBe(false);
  });
});

describe("kbOffersView", () => {
  it("the probe resolving means the KB offers the view", async () => {
    expect(await kbOffersView(() => Promise.resolve({ result: {} }))).toBe(true);
  });
  it("any refusal means it does not (the dev demo and a floorless KB both reject)", async () => {
    expect(await kbOffersView(() => Promise.reject(new Error("http_404")))).toBe(false);
    expect(await kbOffersView(() => Promise.reject(new Error("invalid_params")))).toBe(false);
  });
});

describe("reviewEnabled", () => {
  it("available only when the policy read resolves and review is on", async () => {
    expect(await reviewEnabled(() => Promise.resolve({ policy: { review_enabled: true } }))).toBe(
      true,
    );
  });
  it("review off means not available (nav hidden even though the read resolved)", async () => {
    expect(await reviewEnabled(() => Promise.resolve({ policy: { review_enabled: false } }))).toBe(
      false,
    );
  });
  it("a refusal means not available (the dev demo has no person-session surface to reach)", async () => {
    expect(await reviewEnabled(() => Promise.reject(new Error("http_404")))).toBe(false);
  });
});

describe("applyOptionalNav", () => {
  // A minimal stand-in for the DOM: only the elements named here, each with a `hidden` flag.
  type FakeEl = { hidden: boolean };
  function docOf(els: Record<string, FakeEl>): Pick<Document, "getElementById"> {
    return {
      getElementById(id: string): HTMLElement | null {
        return (els[id] ?? null) as unknown as HTMLElement | null;
      },
    };
  }

  it("reveals the links when available", () => {
    const aPlantas: FakeEl = { hidden: true };
    const menuPlantas: FakeEl = { hidden: true };
    const doc = docOf({ "a-plantas": aPlantas, "menu-plantas": menuPlantas });
    applyOptionalNav(doc, ["a-plantas", "menu-plantas"], true);
    expect(aPlantas.hidden).toBe(false);
    expect(menuPlantas.hidden).toBe(false);
  });

  it("hides the links when unavailable or unknown", () => {
    for (const v of [false, undefined] as const) {
      const aPlantas: FakeEl = { hidden: false };
      applyOptionalNav(docOf({ "a-plantas": aPlantas }), ["a-plantas"], v);
      expect(aPlantas.hidden).toBe(true);
    }
  });

  it("skips an id with no element (e.g. menu-plantas without the server session)", () => {
    const aPlantas: FakeEl = { hidden: true };
    const doc = docOf({ "a-plantas": aPlantas });
    expect(() => {
      applyOptionalNav(doc, ["a-plantas", "menu-plantas"], true);
    }).not.toThrow();
    expect(aPlantas.hidden).toBe(false);
  });
});
