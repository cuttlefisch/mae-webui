// SPDX-License-Identifier: GPL-3.0-or-later
// La vista ancha de las plantas con la de MAE en 3D (src/editor/vista-plantas.ts, vendor/mae-floors-v2):
// las disposiciones y su recuerdo en el navegador, de dónde salen las líneas de un documento, los
// colores que se le pasan, lo que marca pasar por una entrada y dónde va «Estás aquí».
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseModel } from "../../vendor/mae-floors/src/index.ts";
import { DEFAULT_LAYOUT, LAYOUTS, THEME_VARS } from "../../vendor/mae-floors-v2/floors.js";
import {
  DEFAULT_FLOORS_LAYOUT,
  FLOORS_LAYOUT_KEY,
  FLOORS_LAYOUTS,
  FLOORS_THEME,
  THEME_ATTRIBUTES,
  hereFor,
  hoverTargets,
  isFloorsLayout,
  parseFloorModel,
  storeLayout,
  storedLayout,
  visibleAnchor,
  webgl2Available,
  type ScreenBox,
} from "../../src/editor/vista-plantas.ts";
import { FLOORS_TEXT } from "../../src/editor/textos-plantas.ts";

const leer = (ruta: string) => readFileSync(new URL(ruta, import.meta.url), "utf8");
const ejemplo = JSON.parse(leer("../datos/plantas/example.json")) as unknown;

/** Un almacén de memoria, como localStorage (getItem da null si no hay). */
function almacen(inicial: Record<string, string> = {}) {
  const datos = new Map(Object.entries(inicial));
  return {
    datos,
    getItem: (k: string) => datos.get(k) ?? null,
    setItem: (k: string, v: string) => {
      datos.set(k, v);
    },
  };
}
const roto = {
  getItem: (): string | null => {
    throw new DOMException("bloqueado", "SecurityError");
  },
  setItem: (): void => {
    throw new DOMException("lleno", "QuotaExceededError");
  },
};

describe("las disposiciones de la vista en 3D", () => {
  it("son las del módulo de MAE, en su orden, y la de omisión es la suya", () => {
    expect(FLOORS_LAYOUTS).toEqual(LAYOUTS);
    expect(DEFAULT_FLOORS_LAYOUT).toBe(DEFAULT_LAYOUT);
  });
  it("cada una tiene su nombre en el catálogo, en los dos idiomas (Cuerdas, Anillos, Globos)", () => {
    for (const t of [FLOORS_TEXT.en, FLOORS_TEXT.es])
      expect(Object.keys(t.layouts).sort()).toEqual([...LAYOUTS].sort());
    expect(FLOORS_LAYOUTS.map((l) => FLOORS_TEXT.es.layouts[l])).toEqual([
      "Cuerdas",
      "Anillos",
      "Globos",
    ]);
    expect(FLOORS_LAYOUTS.map((l) => FLOORS_TEXT.en.layouts[l])).toEqual([
      "Chords",
      "Rings",
      "Bubbles",
    ]);
  });
  it("isFloorsLayout: solo esas tres (no las del grafo de la columna derecha, ni nada más)", () => {
    for (const l of LAYOUTS) expect(isFloorsLayout(l)).toBe(true);
    for (const x of ["chord", "sunburst", "balloon", "", null, undefined, 3, "Chords"])
      expect(isFloorsLayout(x), String(x)).toBe(false);
  });
});

describe("el recuerdo de la disposición en este navegador (localStorage)", () => {
  it("sin nada guardado, la de omisión; con una guardada, esa", () => {
    expect(storedLayout(almacen())).toBe(DEFAULT_FLOORS_LAYOUT);
    expect(storedLayout(almacen({ [FLOORS_LAYOUT_KEY]: "bubbles" }))).toBe("bubbles");
  });
  it("lo que no es una disposición, la de omisión (nunca se pasa al módulo)", () => {
    for (const v of ["balloon", "", "rings ", "{}"])
      expect(storedLayout(almacen({ [FLOORS_LAYOUT_KEY]: v })), v).toBe(DEFAULT_FLOORS_LAYOUT);
  });
  it("sin almacén, o uno que lanza (privado, bloqueado): la de omisión, sin lanzar", () => {
    expect(storedLayout(undefined)).toBe(DEFAULT_FLOORS_LAYOUT);
    expect(storedLayout(roto)).toBe(DEFAULT_FLOORS_LAYOUT);
  });
  it("guardar: en su clave, y se lee igual; dice si se guardó", () => {
    const a = almacen();
    expect(storeLayout(a, "rings")).toBe(true);
    expect(a.datos.get(FLOORS_LAYOUT_KEY)).toBe("rings");
    expect(storedLayout(a)).toBe("rings");
  });
  it("sin almacén, con uno que lanza, o algo que no es una disposición: no se guarda, sin lanzar", () => {
    expect(storeLayout(undefined, "rings")).toBe(false);
    expect(storeLayout(roto, "rings")).toBe(false);
    const a = almacen();
    expect(storeLayout(a, "balloon" as never)).toBe(false);
    expect(a.datos.size).toBe(0);
  });
});

describe("visibleAnchor: de dónde salen las líneas de un documento elegido", () => {
  const ventana: ScreenBox = {
    left: 0,
    top: 0,
    right: 1366,
    bottom: 768,
    width: 1366,
    height: 768,
  };
  const caja = (left: number, top: number, width: number, height: number): ScreenBox => ({
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
  });
  it("la entrada a la vista: su caja (la misma)", () => {
    const r = caja(1100, 300, 200, 24);
    expect(visibleAnchor(r, ventana)).toBe(r);
  });
  it("en parte a la vista (el borde de abajo): también", () => {
    const r = caja(1100, 760, 200, 24);
    expect(visibleAnchor(r, ventana)).toBe(r);
  });
  it("sin tamaño (en un grupo plegado), fuera de la ventana o sin entrada: null", () => {
    expect(visibleAnchor(caja(1100, 300, 0, 0), ventana)).toBeNull();
    expect(visibleAnchor(caja(1100, 300, 200, 0), ventana)).toBeNull();
    expect(visibleAnchor(caja(1100, 900, 200, 24), ventana)).toBeNull();
    expect(visibleAnchor(caja(1100, -40, 200, 24), ventana)).toBeNull();
    expect(visibleAnchor(caja(1400, 300, 200, 24), ventana)).toBeNull();
    expect(visibleAnchor(null, ventana)).toBeNull();
    expect(visibleAnchor(undefined, ventana)).toBeNull();
  });
  it("tocando el borde, sin entrar: null (nada de ella se ve)", () => {
    expect(visibleAnchor(caja(1100, 768, 200, 24), ventana)).toBeNull();
    expect(visibleAnchor(caja(1100, -24, 200, 24), ventana)).toBeNull();
  });
});

/**
 * Las definiciones de cada variable en una hoja: nombre → sus valores (todas las veces que se define,
 * en cualquier bloque: claro, oscuro, cada paleta y cada acento).
 */
function definiciones(css: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(--[\w-]+)\s*:\s*([^;{}]+);/g)) {
    const [, nombre = "", valor = ""] = m;
    out.set(nombre, [...(out.get(nombre) ?? []), valor.trim()]);
  }
  return out;
}

describe("FLOORS_THEME: los colores de la vista en 3D, de nuestra paleta", () => {
  const nuestras = definiciones(leer("../../src/editor/estilos.css"));
  const paleta = definiciones(leer("../../vendor/mae-sitio/palette.css"));
  /** Todos los valores finales de una variable, siguiendo var() por estilos.css y la paleta. */
  const finales = (nombre: string, vistos: string[] = []): string[] => {
    if (vistos.includes(nombre)) throw new Error(`ciclo: ${[...vistos, nombre].join(" → ")}`);
    const valores = [...(nuestras.get(nombre) ?? []), ...(paleta.get(nombre) ?? [])];
    if (valores.length === 0) throw new Error(`${nombre}: no se define`);
    return valores.flatMap((v) => {
      const ref = /^var\((--[\w-]+)\)$/.exec(v);
      return ref ? finales(ref[1] ?? "", [...vistos, nombre]) : [v];
    });
  };

  it("da cada color que el módulo lee (THEME_VARS) y los dos de su hoja (texto y panel)", () => {
    const delModulo = Object.values(THEME_VARS).map(([v]) => v);
    const deSuHoja = [
      ...(
        /\.mae-floors3d\s*\{([^}]*)\}/.exec(leer("../../vendor/mae-floors-v2/floors.css"))?.[1] ??
        ""
      ).matchAll(/(--floors-[\w-]+)\s*:/g),
    ].map((m) => m[1] ?? "");
    expect(deSuHoja.length).toBeGreaterThan(0);
    expect(Object.keys(FLOORS_THEME).sort()).toEqual(
      [...new Set([...delModulo, ...deSuHoja])].sort(),
    );
  });
  it("cada uno, un var() de una variable nuestra", () => {
    for (const [k, v] of Object.entries(FLOORS_THEME)) expect(v, k).toMatch(/^var\(--[\w-]+\)$/);
  });
  it("y esa variable es un #rrggbb en cada paleta, modo y acento (three.js no lee color-mix() ni el alfa)", () => {
    for (const [k, v] of Object.entries(FLOORS_THEME)) {
      const token = /^var\((--[\w-]+)\)$/.exec(v)?.[1] ?? "";
      const valores = finales(token);
      expect(valores.length, k).toBeGreaterThan(1);
      for (const x of valores) expect(x, `${k} (${token})`).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
  it("la comprobación ve un color que three.js no lee (color-mix, un hex con alfa)", () => {
    // --borde y --linea son color-mix(); --ui-mark (de --textHighlight), un hex de 8 cifras.
    expect(finales("--borde").some((x) => !/^#[0-9a-f]{6}$/i.test(x))).toBe(true);
    expect(finales("--textHighlight").some((x) => !/^#[0-9a-f]{6}$/i.test(x))).toBe(true);
  });
  it("THEME_ATTRIBUTES: los atributos de <html> con los que la paleta cambia", () => {
    const css = leer("../../vendor/mae-sitio/palette.css");
    for (const a of THEME_ATTRIBUTES) expect(css, a).toContain(`[${a}=`);
    const usados = new Set([...css.matchAll(/\[(data-[\w-]+)=/g)].map((m) => m[1]));
    expect([...usados].sort()).toEqual([...THEME_ATTRIBUTES].sort());
  });
});

describe("hoverTargets: lo que marca pasar por una entrada (con el ejemplo de MAE)", () => {
  const m = parseModel(ejemplo);
  it("un documento: los elementos que cubre o a los que enlaza, y nada que no sea un elemento", () => {
    expect(hoverTargets(m, "p:restore-db")).toEqual(["m:svc-db", "m:vm-db"]);
    expect(hoverTargets(m, "d:web-design")).toEqual(["m:svc-web"]);
  });
  it("un aspecto: aquello de lo que trata; sin nada, nada", () => {
    expect(hoverTargets(m, "a:backups")).toEqual(["m:svc-db", "m:vm-db"]);
    expect(hoverTargets(m, "a:break-glass")).toEqual([]);
  });
  it("un elemento: él y lo ligado (en su planta, el DNS; no el directorio), sin sus documentos", () => {
    const t = hoverTargets(m, "m:svc-web");
    expect(t).toContain("m:svc-web");
    expect(t).toContain("m:svc-dns");
    expect(t).not.toContain("m:svc-dir");
    expect(t).not.toContain("d:web-design");
    expect(t).toEqual([...t].sort());
  });
});

describe("hereFor: dónde va «Estás aquí»", () => {
  const m = parseFloorModel(ejemplo);
  it("en lo elegido, si es un elemento del mapa", () => {
    expect(hereFor(m, "m:svc-web")).toEqual(["m:svc-web"]);
  });
  it("un documento, un aspecto, nada o algo que el mapa no tiene: en ninguno", () => {
    for (const id of ["p:restore-db", "a:backups", null, "m:nope"])
      expect(hereFor(m, id), String(id)).toBeNull();
  });
});

describe("webgl2Available: la sonda antes de cargar la vista en 3D", () => {
  it("sin contexto WebGL2 (Firefox sin GPU), o si pedirlo lanza: no", () => {
    expect(webgl2Available(() => ({ getContext: () => null }))).toBe(false);
    expect(
      webgl2Available(() => ({
        getContext: () => {
          throw new Error("bloqueado");
        },
      })),
    ).toBe(false);
  });
  it("con contexto: sí, y lo suelta en el acto (no se queda con uno de los pocos que hay)", () => {
    let soltado = 0;
    const lose = {
      loseContext: () => {
        soltado++;
      },
    };
    expect(webgl2Available(() => ({ getContext: () => ({ getExtension: () => lose }) }))).toBe(
      true,
    );
    expect(soltado).toBe(1);
    // Sin la extensión para soltarlo, también sí.
    expect(webgl2Available(() => ({ getContext: () => ({ getExtension: () => null }) }))).toBe(
      true,
    );
  });
});
