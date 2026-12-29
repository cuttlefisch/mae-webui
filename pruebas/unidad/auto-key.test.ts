// SPDX-License-Identifier: GPL-3.0-or-later
// La clave sola (src/editor/auto-key.ts): cuándo se crea sin el botón, y que nunca hace bucle.
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import {
  accountNoticeAction,
  attemptKey,
  autoKeyAllowed,
  autoKeyReady,
  firstValue,
  gatherAutoKeyFacts,
  withinMs,
  claimAutoAttempt,
  shouldAutoCreate,
  takeAuto,
  withAuto,
  type AutoKeyState,
  type CapsAnswer,
  type TabStore,
} from "../../src/editor/auto-key";

const ok: AutoKeyState = {
  requested: true,
  started: false,
  phase: "sin-clave",
  access: "sin-vincular",
  canCreate: true,
  deviceKeys: 0,
};

describe("shouldAutoCreate", () => {
  it("la crea sola solo con todo: pedida, sin empezar, sin clave, el demonio dijo sin vincular", () => {
    expect(shouldAutoCreate(ok)).toBe(true);
  });

  it("cualquier condición que falte la frena", () => {
    const state = fc.record({
      requested: fc.boolean(),
      started: fc.boolean(),
      phase: fc.constantFrom("sin-clave", "cargando", "lista", "en-otro", "esperando"),
      access: fc.constantFrom("sin-vincular" as const, "dentro" as const, undefined),
      canCreate: fc.boolean(),
      deviceKeys: fc.constantFrom(0, 1, 2, undefined),
    });
    fc.assert(
      fc.property(state, (s) => {
        const all =
          s.requested &&
          !s.started &&
          s.phase === "sin-clave" &&
          s.access === "sin-vincular" &&
          s.deviceKeys === 0 &&
          s.canCreate;
        expect(shouldAutoCreate(s)).toBe(all);
      }),
    );
  });

  it("no la crea mientras no se sabe si la cuenta tiene clave (acceso aún sin saber)", () => {
    expect(shouldAutoCreate({ ...ok, access: undefined })).toBe(false);
  });

  it("no la crea con una clave de la cuenta ya en el dispositivo, ni sin saber cuántas hay", () => {
    // Otra pestaña la acaba de crear y vincular (el demonio aún no lo dice), o quedó de una
    // vinculación sin respuesta: una segunda la negaría el demonio, o sería otra.
    expect(shouldAutoCreate({ ...ok, deviceKeys: 1 })).toBe(false);
    expect(shouldAutoCreate({ ...ok, deviceKeys: undefined })).toBe(false);
  });
});

describe("autoKeyAllowed (LA regla, la misma en la KB y en la página)", () => {
  const kbs = [{ kb_id: "kb-grupo", via: "directory" }, { kb_id: "kb-propia" }];
  const si = { kbs, caps: "refused" as const, signs: true };

  it("quien aún no tiene clave: capabilities negada (como a quien no es miembro) y una KB que firma: sí", () => {
    // MAE no contesta capabilities a quien no tiene clave vinculada; la página pedía una
    // respuesta cierta y la clave nunca se creaba sola. Esto es lo que ve quien llega sin clave.
    expect(autoKeyAllowed(si, "otra-kb")).toBe(true);
    expect(autoKeyAllowed({ ...si, kbs: [] }, "otra-kb")).toBe(true);
    expect(autoKeyAllowed({ ...si, caps: { readOnly: false } }, "kb-propia")).toBe(true);
  });

  it("nunca a quien lee esta KB por un grupo del directorio, ni en una KB de solo lectura", () => {
    expect(autoKeyAllowed(si, "kb-grupo")).toBe(false);
    expect(autoKeyAllowed({ ...si, caps: { readOnly: true } }, "kb-propia")).toBe(false);
  });

  it("solo en una KB en la que el editor firma; sin saberlo, no", () => {
    expect(autoKeyAllowed({ ...si, signs: false }, "otra-kb")).toBe(false);
    expect(autoKeyAllowed({ ...si, signs: null }, "otra-kb")).toBe(false);
  });

  it("sin la lista de KB o sin respuesta de capabilities (falló, a destiempo), no", () => {
    expect(autoKeyAllowed({ ...si, kbs: undefined }, "otra-kb")).toBe(false);
    expect(autoKeyAllowed({ ...si, kbs: null }, "otra-kb")).toBe(false);
    expect(autoKeyAllowed({ ...si, caps: null }, "otra-kb")).toBe(false);
  });

  it("en todas las combinaciones: sí exactamente cuando se cumple cada condición", () => {
    const capsArb = fc.constantFrom<CapsAnswer>(
      null,
      "refused",
      { readOnly: true },
      { readOnly: false },
    );
    const kbsArb = fc.constantFrom(undefined, null, [], kbs);
    const kbArb = fc.constantFrom("kb-grupo", "kb-propia", "otra-kb");
    fc.assert(
      fc.property(
        kbsArb,
        capsArb,
        fc.constantFrom(true, false, null),
        kbArb,
        (k, caps, signs, kb) => {
          const esperado =
            Array.isArray(k) &&
            k.find((x) => x.kb_id === kb)?.via !== "directory" &&
            caps !== null &&
            (caps === "refused" || !caps.readOnly) &&
            signs === true;
          expect(autoKeyAllowed({ kbs: k, caps, signs }, kb)).toBe(esperado);
        },
      ),
    );
  });

  it("gatherAutoKeyFacts: cada respuesta a tiempo o null, y nunca lanza", async () => {
    vi.useFakeTimers();
    try {
      const f = gatherAutoKeyFacts(
        "kb",
        {
          kbs: () => Promise.resolve([]),
          caps: () => new Promise<CapsAnswer>(() => undefined),
          signs: () => Promise.reject(new Error("x")),
        },
        100,
      );
      await vi.advanceTimersByTimeAsync(100);
      expect(await f).toEqual({ kbs: [], caps: null, signs: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it("withinMs: lo que llega a tiempo; lo que falla o no llega, null", async () => {
    vi.useFakeTimers();
    try {
      const nunca = withinMs(new Promise<number>(() => undefined), 100);
      await vi.advanceTimersByTimeAsync(100);
      expect(await nunca).toBeNull();
      expect(await withinMs(Promise.reject(new Error("x")), 100)).toBeNull();
      expect(await withinMs(Promise.resolve(7), 100)).toBe(7);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("autoKeyReady (la KB)", () => {
  it("solo con el aviso y la regla, ya decidida, a favor", () => {
    fc.assert(
      fc.property(fc.boolean(), fc.constantFrom(true, false, undefined), (notice, allowed) => {
        expect(autoKeyReady({ notice, allowed })).toBe(notice && allowed === true);
      }),
    );
  });
});

describe("accountNoticeAction (la KB)", () => {
  const ready = { notice: true, allowed: true };

  it("sin aviso, nada, y no gasta la vez", () => {
    let claimed = 0;
    expect(
      accountNoticeAction({ ...ready, notice: false }, () => {
        claimed++;
        return true;
      }),
    ).toBe("none");
    expect(claimed).toBe(0);
  });

  it("sin la regla decidida, o en contra, el aviso, y no gasta la vez", () => {
    let claimed = 0;
    const claim = () => {
      claimed++;
      return true;
    };
    expect(accountNoticeAction({ ...ready, allowed: undefined }, claim)).toBe("notice");
    expect(accountNoticeAction({ ...ready, allowed: false }, claim)).toBe("notice");
    expect(claimed).toBe(0);
  });

  it("lista: va la primera vez; después, el aviso (nunca un bucle)", () => {
    const m = new Map<string, string>();
    const store = {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
    };
    const claim = () => claimAutoAttempt(() => store, "kb");
    expect(accountNoticeAction(ready, claim)).toBe("redirect");
    expect(accountNoticeAction(ready, claim)).toBe("notice");
  });
});

describe("la dirección", () => {
  it("withAuto añade auto=1, con o sin consulta", () => {
    expect(withAuto("/_/editor/kb/clave")).toBe("/_/editor/kb/clave?auto=1");
    expect(withAuto("/_/editor/kb/clave?volver=%2F_%2Feditor%2Fkb%2F")).toBe(
      "/_/editor/kb/clave?volver=%2F_%2Feditor%2Fkb%2F&auto=1",
    );
  });

  it("takeAuto lo lee y lo quita, y deja lo demás", () => {
    expect(takeAuto("?volver=%2Fx&auto=1")).toEqual({ requested: true, search: "?volver=%2Fx" });
    expect(takeAuto("?auto=1")).toEqual({ requested: true, search: "" });
    expect(takeAuto("?volver=%2Fx")).toEqual({ requested: false, search: "?volver=%2Fx" });
    expect(takeAuto("?auto=0").requested).toBe(false);
    expect(takeAuto("?auto=true").requested).toBe(false);
  });
});

describe("claimAutoAttempt", () => {
  const memory = (): TabStore & { m: Map<string, string> } => {
    const m = new Map<string, string>();
    return {
      m,
      getItem: (k) => m.get(k) ?? null,
      setItem: (k, v) => {
        m.set(k, v);
      },
    };
  };

  it("la primera vez por pestaña y KB va; la segunda, el aviso (nunca un bucle)", () => {
    const s = memory();
    expect(claimAutoAttempt(() => s, "kb-grupo")).toBe(true);
    expect(claimAutoAttempt(() => s, "kb-grupo")).toBe(false);
    expect(s.m.get(attemptKey("kb-grupo"))).toBe("1");
    // Otra KB, su propia vez.
    expect(claimAutoAttempt(() => s, "kb-propia")).toBe(true);
  });

  it("sin almacén, o si no guarda, el aviso", () => {
    expect(
      claimAutoAttempt(() => {
        throw new Error("SecurityError");
      }, "kb"),
    ).toBe(false);
    const throwsOnSet: TabStore = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceeded");
      },
    };
    expect(claimAutoAttempt(() => throwsOnSet, "kb")).toBe(false);
    const forgets: TabStore = { getItem: () => null, setItem: () => undefined };
    expect(claimAutoAttempt(() => forgets, "kb")).toBe(false);
  });
});

describe("firstValue (la lista de KB, en la KB)", () => {
  /** Como conMisKbs: si ya hay valor, llama antes de volver; después, a cada oyente. */
  const fuente = (inicial?: number) => {
    let v = inicial;
    const oyentes = new Set<(x: number) => void>();
    return {
      subscribe: (on: (x: number) => void) => {
        if (v !== undefined) on(v);
        oyentes.add(on);
        return () => oyentes.delete(on);
      },
      poner: (x: number) => {
        v = x;
        for (const on of [...oyentes]) on(x);
      },
      oyentes,
    };
  };
  it("con el valor ya sabido (la llamada antes de volver): ese, y se da de baja", async () => {
    // Antes así lanzaba (la baja aún sin asignar) y la KB nunca creaba la clave sola.
    const f = fuente(3);
    expect(await firstValue(f.subscribe)).toBe(3);
    expect(f.oyentes.size).toBe(0);
  });
  it("sin valor aún: el primero que llega, una vez, y se da de baja", async () => {
    const f = fuente();
    const p = firstValue(f.subscribe);
    expect(f.oyentes.size).toBe(1);
    f.poner(5);
    f.poner(6);
    expect(await p).toBe(5);
    expect(f.oyentes.size).toBe(0);
  });
});
