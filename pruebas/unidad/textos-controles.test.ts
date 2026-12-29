// SPDX-License-Identifier: GPL-3.0-or-later
// Los textos de los controles (src/editor/textos-controles.ts) y de la clave (textos-clave.ts), en los
// dos idiomas de la interfaz; y el orden de cerrar un diálogo (dialogos.ts).
import { describe, expect, it } from "vitest";
import { CONTROLS_TEXT } from "../../src/editor/textos-controles.ts";
import {
  ACCOUNT_TEXT,
  KEY_PAGE_TEXT,
  KEY_TEXT,
  TEXTOS_CLAVE,
  TEXTOS_CUENTA,
  TEXTOS_PAGINA_CLAVE,
  useKeyLanguage,
} from "../../src/editor/textos-clave.ts";
import { closeDialog, openDialog } from "../../src/editor/dialogos.ts";

/** Las claves de un catálogo, con las de dentro («a.b»). */
const claves = (o: object): string[] =>
  Object.entries(o).flatMap(([k, v]: [string, unknown]) =>
    typeof v === "object" && v !== null ? claves(v).map((c) => `${k}.${c}`) : [k],
  );

/** Los textos vacíos (también lo que da una función, con argumentos de ejemplo). */
const vacios = (o: object): string[] =>
  Object.entries(o).flatMap(([k, v]: [string, unknown]) => {
    if (typeof v === "string") return v.trim() === "" ? [k] : [];
    if (typeof v === "function") {
      const t: unknown = (v as (...a: unknown[]) => unknown)("x", "y");
      return typeof t === "string" && t.trim() !== "" ? [] : [k];
    }
    return typeof v === "object" && v !== null ? vacios(v).map((c) => `${k}.${c}`) : [];
  });

describe("los catálogos de los controles y de la clave", () => {
  for (const [nombre, cat] of [
    ["controles", CONTROLS_TEXT],
    ["clave", KEY_TEXT],
    ["cuenta", ACCOUNT_TEXT],
    ["página de la clave", KEY_PAGE_TEXT],
  ] as const) {
    it(`${nombre}: los dos idiomas tienen los mismos textos, y ninguno vacío`, () => {
      expect(claves(cat.en).sort()).toEqual(claves(cat.es).sort());
      expect(vacios(cat.en)).toEqual([]);
      expect(vacios(cat.es)).toEqual([]);
    });
  }

  it("la clave, en inglés por omisión; la carcasa pone el elegido, y se lee en cada uso", () => {
    expect(TEXTOS_CLAVE.abrirDeCopia).toBe(KEY_TEXT.en.abrirDeCopia);
    expect(TEXTOS_CUENTA.titulo).toBe(ACCOUNT_TEXT.en.titulo);
    expect(TEXTOS_PAGINA_CLAVE.forgottenHere).toBe(KEY_PAGE_TEXT.en.forgottenHere);
    try {
      useKeyLanguage("es");
      expect(TEXTOS_CLAVE.abrirDeCopia).toBe(KEY_TEXT.es.abrirDeCopia);
      expect(TEXTOS_CUENTA.ir).toBe(ACCOUNT_TEXT.es.ir);
      expect(Object.keys(TEXTOS_CLAVE).sort()).toEqual(Object.keys(KEY_TEXT.es).sort());
    } finally {
      useKeyLanguage("en");
    }
    expect(TEXTOS_CLAVE.abrirDeCopia).toBe(KEY_TEXT.en.abrirDeCopia);
  });
});

/**
 * Un wa-dialog de mentira que cierra como el de Web Awesome 3.15 (requestClose): tras su animación,
 * programa con setTimeout devolver el foco a quien lo tenía al abrir y, después, avisa (wa-after-hide).
 */
function dialogoDeMentira(apuntar: (que: string) => void) {
  const oyentes: (() => void)[] = [];
  const atributos = new Set<string>();
  let abierto = false;
  const foco = { setAttribute: (a: string) => atributos.add(a), removeAttribute: () => undefined };
  const d = {
    localName: "wa-dialog",
    get open() {
      return abierto;
    },
    set open(v: boolean) {
      if (v === abierto) return;
      abierto = v;
      if (v) return;
      void Promise.resolve().then(() => {
        setTimeout(() => {
          apuntar("foco devuelto");
        });
        for (const f of oyentes.splice(0)) f();
      });
    },
    addEventListener: (tipo: string, f: () => void) => {
      if (tipo === "wa-after-hide") oyentes.push(f);
    },
    querySelectorAll: () => [],
  };
  return { d: d as unknown as HTMLElement, foco: foco as unknown as HTMLElement, atributos };
}

describe("abrir y cerrar un wa-dialog (dialogos.ts)", () => {
  it("abrir: el foco, por autofocus (wa-dialog lo da al abrirse)", () => {
    const { d, foco, atributos } = dialogoDeMentira(() => undefined);
    openDialog(d, foco);
    expect((d as unknown as { open: boolean }).open).toBe(true);
    expect(atributos.has("autofocus")).toBe(true);
  });

  it("cerrar se cumple después de que wa-dialog devuelva el foco: lo de después (ir a otra página) no lo pierde", async () => {
    const orden: string[] = [];
    const { d, foco } = dialogoDeMentira((q) => orden.push(q));
    openDialog(d, foco);
    await closeDialog(d).then(() => orden.push("cerrado"));
    expect(orden).toEqual(["foco devuelto", "cerrado"]);
    // Cerrado ya, se cumple en seguida.
    await closeDialog(d);
  });
});
