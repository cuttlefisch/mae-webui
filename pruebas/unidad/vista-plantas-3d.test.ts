// SPDX-License-Identifier: GPL-3.0-or-later
// La vista de las plantas con la de MAE en 3D (src/editor/vista-plantas.ts, vendor/mae-floors-v2): la
// cámara de cada KB en el navegador, de dónde salen las líneas de un documento, los colores que se le
// pasan (y el contraste de un enlace elegido), lo que marca pasar por una entrada, dónde va «Estás aquí»
// y cuándo se ve su botón, la lista anidada del teléfono (los grupos de la escena) y los puertos de un
// equipo en el panel. Con el inventario ficticio (pruebas/datos/plantas/inventario.json).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  THEME_VARS,
  TILT_MAX,
  TILT_MIN,
  ZOOM_MAX,
  ZOOM_MIN,
  clampCamera,
  faceplate,
  faceplateStrings,
  DEFAULT_MERGE,
  ModelError,
  groupTree,
  inspectPorts,
  mergeLayers,
  portPath,
  parseModel,
  restOpacity,
  stringsFor,
  ties,
} from "../../vendor/mae-floors-v2/floors.js";
import {
  FLOORS_CAMERA_KEY,
  FLOORS_THEME,
  FROM_MAE_SHEET,
  InvalidFloorModel,
  foldedModel,
  selectionSummary,
  THEME_ATTRIBUTES,
  cameraKey,
  floorOutline,
  floorsStrings,
  hereFor,
  hereToggleHidden,
  hoverTargets,
  hasFaceplate,
  parseFloorModel,
  pathNodes,
  portTable,
  storeCamera,
  storedCamera,
  tiedEntries,
  visibleAnchor,
  webgl2Available,
  type OutlineEntry,
  type ScreenBox,
} from "../../src/editor/vista-plantas.ts";
import { FLOORS_TEXT } from "../../src/editor/textos-plantas.ts";

const leer = (ruta: string) => readFileSync(new URL(ruta, import.meta.url), "utf8");
const inventario = JSON.parse(leer("../datos/plantas/inventario.json")) as Record<string, unknown>;
const KB = inventario["kb"] as string;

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

describe("la cámara de cada KB, en este navegador (localStorage, solo por comodidad)", () => {
  const camara = { yaw: 40, tilt: 55, zoom: 2.5, target: [1, 0.5, -3] as [number, number, number] };
  it("se guarda en la clave de su KB y se lee igual; la de otra KB, aparte", () => {
    const a = almacen();
    expect(storeCamera(a, KB, camara)).toBe(true);
    expect(cameraKey(KB)).toBe(`${FLOORS_CAMERA_KEY}:${KB}`);
    expect(a.datos.has(cameraKey(KB))).toBe(true);
    expect(storedCamera(a, KB)).toEqual(camara);
    expect(storedCamera(a, "otra-kb")).toBeUndefined();
    expect(storeCamera(a, "otra-kb", { ...camara, yaw: 0 })).toBe(true);
    expect(storedCamera(a, KB)).toEqual(camara);
    expect(storedCamera(a, "otra-kb")?.yaw).toBe(0);
  });
  it("lo que no es una cámara no se pasa nunca: ni JSON roto, ni otro tipo, ni números que no lo son", () => {
    for (const basura of [
      "{",
      "",
      "null",
      "42",
      '"yaw"',
      "[1,2,3]",
      "{}",
      '{"yaw":"10"}',
      '{"yaw":null,"tilt":true}',
      '{"yaw":1e999}',
      '{"target":[1,2]}',
      '{"target":[1,2,"3"]}',
      '{"target":{"0":1,"1":2,"2":3}}',
      "x".repeat(10_000),
    ])
      expect(storedCamera(almacen({ [cameraKey(KB)]: basura }), KB), basura).toBeUndefined();
  });
  it("de lo que se lee, solo lo que puede ser de una cámara; lo demás se cae", () => {
    const a = almacen({
      [cameraKey(KB)]: JSON.stringify({ tilt: 5, yaw: "1", zoom: null, target: [0, 0], x: 1 }),
    });
    expect(storedCamera(a, KB)).toEqual({ tilt: 5 });
  });
  it("un valor fuera de rango llega al módulo, que lo recorta: la vista nunca se rompe", () => {
    const a = almacen({
      [cameraKey(KB)]: JSON.stringify({ yaw: 1e300, tilt: -400, zoom: 1e9, target: [1e300, 0, 0] }),
    });
    const leida = storedCamera(a, KB);
    expect(leida).toBeDefined();
    const c = clampCamera(leida, { centre: [0, 0, 0], radius: 10 });
    expect(c.tilt).toBeGreaterThanOrEqual(TILT_MIN);
    expect(c.tilt).toBeLessThanOrEqual(TILT_MAX);
    expect(c.zoom).toBeGreaterThanOrEqual(ZOOM_MIN);
    expect(c.zoom).toBeLessThanOrEqual(ZOOM_MAX);
    for (const x of [c.yaw, ...c.target]) expect(Number.isFinite(x)).toBe(true);
  });
  it("sin almacén, o uno que lanza (privado, bloqueado): nada leído ni guardado, sin lanzar", () => {
    expect(storedCamera(undefined, KB)).toBeUndefined();
    expect(storedCamera(roto, KB)).toBeUndefined();
    expect(storeCamera(undefined, KB, camara)).toBe(false);
    expect(storeCamera(roto, KB, camara)).toBe(false);
  });
  it("lo que no es una cámara tampoco se guarda", () => {
    const a = almacen();
    for (const basura of [null, 3, "x", [], {}, { yaw: Number.NaN }, { zoom: Infinity }])
      expect(storeCamera(a, KB, basura), JSON.stringify(basura)).toBe(false);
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

type Props = Record<string, string>;

/**
 * Cada combinación de la paleta que el lector puede tener (paleta, acento y modo: data-theme,
 * data-emphasis, data-mode), con sus variables ya puestas unas sobre otras: lo de :root, lo oscuro,
 * lo de la paleta y lo de su acento.
 */
function combinaciones(css: string): { nombre: string; props: Props }[] {
  const base: Props = {};
  const oscuro: Props = {};
  const propias = new Map<string, Map<string, Props>>();
  for (const [, sel = "", cuerpo = ""] of css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const s = sel.trim().replace(/\s+/g, " ");
    const p: Props = Object.fromEntries(
      [...cuerpo.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m): [string, string] => [
        m[1] ?? "",
        (m[2] ?? "").trim(),
      ]),
    );
    if (s === ":root") Object.assign(base, p);
    else if (s === ':root[data-mode="dark"]' || s === ":root:not([data-mode])")
      Object.assign(oscuro, p);
    const m =
      /^:root\[data-theme="([\w-]+)"\](\[data-emphasis="([\w-]+)"\])?(\[data-mode="dark"\])?$/.exec(
        s,
      );
    if (m?.[1] === undefined) continue;
    const bloques = propias.get(m[1]) ?? new Map<string, Props>();
    const k = `${m[3] ?? ""}|${m[4] === undefined ? "claro" : "oscuro"}`;
    bloques.set(k, { ...bloques.get(k), ...p });
    propias.set(m[1], bloques);
  }
  if (!propias.has("neutral")) propias.set("neutral", new Map());
  const out: { nombre: string; props: Props }[] = [];
  for (const [tema, bloques] of propias) {
    const acentos = new Set(["", ...[...bloques.keys()].map((k) => k.split("|")[0] ?? "")]);
    for (const acento of acentos)
      for (const modo of ["claro", "oscuro"] as const) {
        const capas: Props[] = [
          base,
          modo === "oscuro" ? oscuro : {},
          bloques.get("|claro") ?? {},
          modo === "oscuro" ? (bloques.get("|oscuro") ?? {}) : {},
          acento === "" ? {} : (bloques.get(`${acento}|claro`) ?? {}),
          acento !== "" && modo === "oscuro" ? (bloques.get(`${acento}|oscuro`) ?? {}) : {},
        ];
        out.push({
          nombre: `${tema} ${acento || "-"} ${modo}`,
          props: capas.reduce<Props>((acc, c) => ({ ...acc, ...c }), {}),
        });
      }
  }
  return out;
}

const luminancia = (hex: string): number => {
  const [r = 0, g = 0, b = 0] = [0, 2, 4]
    .map((i) => parseInt(hex.replace("#", "").slice(i, i + 2), 16) / 255)
    .map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contraste = (a: string, b: string): number => {
  const [x = 0, y = 0] = [luminancia(a), luminancia(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

describe("FLOORS_THEME: los colores de la vista en 3D, de nuestra paleta", () => {
  const estilos = leer("../../src/editor/estilos.css");
  const nuestras = definiciones(estilos);
  const paletaCss = leer("../../vendor/mae-sitio/palette.css");
  const paleta = definiciones(paletaCss);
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
  const colores = Object.entries(FLOORS_THEME);
  /** Las variables de un bloque de la hoja de MAE (sin comentarios), por el comienzo de su selector. */
  const hojaMae = leer("../../vendor/mae-floors-v2/floors.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const bloque = (selector: RegExp): Map<string, string> =>
    new Map(
      [
        ...(
          new RegExp(selector.source + /\s*\{([^}]*)\}/.source, selector.flags).exec(
            hojaMae,
          )?.[1] ?? ""
        ).matchAll(/(--floors-[\w-]+)\s*:\s*([^;]+);/g),
      ].map((m) => [m[1] ?? "", (m[2] ?? "").trim()]),
    );
  const claro = bloque(/^\.mae-floors3d/m);
  const oscuro = bloque(/:root\[data-mode="dark"\] \.mae-floors3d/);

  it("da cada variable que el módulo lee (THEME_VARS) y las de su hoja, salvo las que deja a su hoja", () => {
    const delModulo = Object.values(THEME_VARS).map(([v]) => v);
    expect(claro.size).toBeGreaterThan(0);
    expect(delModulo).toContain("--floors-link-selected");
    expect(Object.keys(FLOORS_THEME).filter((k) => FROM_MAE_SHEET.includes(k))).toEqual([]);
    expect([...Object.keys(FLOORS_THEME), ...FROM_MAE_SHEET].sort()).toEqual(
      [...new Set([...delModulo, ...claro.keys()])].sort(),
    );
  });
  it("lo que deja a la hoja de MAE, su hoja lo da en claro y en oscuro (el halo, del color de la losa)", () => {
    expect(oscuro.size).toBeGreaterThan(0);
    for (const k of FROM_MAE_SHEET) {
      expect(claro.get(k), `${k} en claro`).toBeDefined();
      if (k === "--floors-halo") {
        // Un anillo de 1 px en --floors-slab, que es la nuestra (var(--panel)): sigue al modo sin más.
        const refs = [...(claro.get(k) ?? "").matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]);
        expect(new Set(refs), k).toEqual(new Set(["--floors-slab"]));
        expect(FLOORS_THEME["--floors-slab"]).toBe("var(--panel)");
      } else expect(oscuro.get(k), `${k} en oscuro`).toBeDefined();
    }
  });
  it("cada color, un var() de una variable nuestra", () => {
    for (const [k, v] of colores) expect(v, k).toMatch(/^var\(--[\w-]+\)$/);
  });
  it("y esa variable es un #rrggbb en cada paleta, modo y acento (three.js no lee color-mix() ni el alfa)", () => {
    for (const [k, v] of colores) {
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
  it("los enlaces en reposo, translúcidos en los dos modos: una opacidad que el módulo toma tal cual (entre 0 y 1)", () => {
    for (const [modo, hoja] of [
      ["claro", claro],
      ["oscuro", oscuro],
    ] as const) {
      const v = hoja.get("--floors-link-rest-opacity") ?? "";
      expect(Number(v), modo).toBeGreaterThan(0);
      expect(Number(v), modo).toBeLessThan(1);
      expect(restOpacity(v), modo).toBe(Number(v));
    }
  });

  // Nuestro puente (el :root de estilos.css) sobre cada combinación, y un color siguiendo var().
  const puente: Props = Object.fromEntries(
    [
      ...(/:root\s*\{([^}]*)\}/.exec(estilos.replace(/\/\*[\s\S]*?\*\//g, ""))?.[1] ?? "").matchAll(
        /(--[\w-]+)\s*:\s*([^;]+);/g,
      ),
    ].map((m) => [m[1] ?? "", (m[2] ?? "").trim()]),
  );
  const color = (p: Props, v: string): string => {
    let x = v;
    for (let i = 0; i < 12; i++) {
      const ref = /^var\((--[\w-]+)\)$/.exec(x)?.[1];
      if (ref === undefined) return x;
      const sig = puente[ref] ?? p[ref];
      if (sig === undefined) throw new Error(`${ref}: no se define`);
      x = sig;
    }
    throw new Error(`${v}: demasiados var()`);
  };
  /** Las combinaciones en las que `delante` no llega a 3:1 sobre `detras`. */
  const flojos = (delante: string, detras: string): string[] =>
    combinaciones(paletaCss).flatMap(({ nombre, props }) => {
      const [a, b] = [color(props, delante), color(props, detras)];
      const r = contraste(a, b);
      return r < 3 ? [`${nombre}: ${a} sobre ${b}, ${r.toFixed(2)}`] : [];
    });

  it("lee cada paleta con sus acentos y sus dos modos (si no, lo de abajo no prueba nada)", () => {
    const todas = combinaciones(paletaCss);
    expect(todas.length).toBeGreaterThanOrEqual(100);
    expect(todas.map((c) => c.nombre)).toContain("acario orange oscuro");
  });
  it("un enlace elegido, a 3:1 o más sobre la losa, en cada paleta, acento y modo (WCAG 1.4.11)", () => {
    expect(
      flojos(FLOORS_THEME["--floors-link-selected"] ?? "", FLOORS_THEME["--floors-slab"] ?? ""),
    ).toEqual([]);
  });
  it("un conflicto de posición en un armario, a 3:1 o más sobre la losa, en cada paleta, acento y modo", () => {
    expect(
      flojos(FLOORS_THEME["--floors-conflict"] ?? "", FLOORS_THEME["--floors-slab"] ?? ""),
    ).toEqual([]);
  });
  it("la medida ve uno que no llega: el texto apagado sobre la losa, en alguna paleta", () => {
    expect(flojos("var(--apagado)", FLOORS_THEME["--floors-slab"] ?? "")).not.toEqual([]);
  });
  it("THEME_ATTRIBUTES: los atributos de <html> con los que la paleta cambia", () => {
    for (const a of THEME_ATTRIBUTES) expect(paletaCss, a).toContain(`[${a}=`);
    const usados = new Set([...paletaCss.matchAll(/\[(data-[\w-]+)=/g)].map((m) => m[1]));
    expect([...usados].sort()).toEqual([...THEME_ATTRIBUTES].sort());
  });
});

describe("las palabras del módulo (su `strings`), de nuestro catálogo", () => {
  it("todas las que el módulo tiene (si añade una, falla aquí), en cada idioma, sin vacíos", () => {
    const claves = Object.keys(stringsFor("en")).sort();
    expect(claves).toContain("showDevices");
    for (const t of [FLOORS_TEXT.en, FLOORS_TEXT.es]) {
      const s = floorsStrings(t);
      expect(Object.keys(s).sort()).toEqual(claves);
      for (const k of claves) expect(s[k as keyof typeof s].trim(), k).not.toBe("");
      // «Reset view» es nuestro botón: el módulo, si lo nombra, dice lo mismo.
      expect(s.reset).toBe(t.reset);
    }
    expect(floorsStrings(FLOORS_TEXT.es).hint).not.toBe(floorsStrings(FLOORS_TEXT.en).hint);
  });
  it("lo que hace el doble clic va entre paréntesis tras un nombre: empieza en minúscula y dice la tecla", () => {
    for (const k of ["showDevices", "showMembers", "showFaceplate"] as const) {
      for (const lang of ["en", "es"] as const) {
        const s = floorsStrings(FLOORS_TEXT[lang])[k];
        expect(s.charAt(0), `${k} ${lang}`).toBe(s.charAt(0).toLowerCase());
        // Mayús+Intro hace lo que el doble clic (PR #1175 de MAE): quien usa el teclado lo lee aquí.
        expect(s, `${k} ${lang}`).toContain(lang === "es" ? "Mayús+Intro" : "Shift+Enter");
      }
      expect(floorsStrings(FLOORS_TEXT.es)[k]).not.toBe(floorsStrings(FLOORS_TEXT.en)[k]);
    }
  });
  it("las del panel frontal: todas las del módulo (si añade una, falla aquí), sin vacíos, cada idioma la suya", () => {
    const claves = Object.keys(faceplateStrings("en")).sort();
    for (const t of [FLOORS_TEXT.en, FLOORS_TEXT.es]) {
      expect(Object.keys(t.faceplate).sort()).toEqual(claves);
      for (const k of claves)
        expect(t.faceplate[k as keyof typeof t.faceplate].trim(), k).not.toBe("");
    }
    for (const k of claves)
      expect(FLOORS_TEXT.es.faceplate[k as keyof typeof FLOORS_TEXT.es.faceplate], k).not.toBe(
        FLOORS_TEXT.en.faceplate[k as keyof typeof FLOORS_TEXT.en.faceplate],
      );
  });
});

describe("hoverTargets y tiedEntries: lo que marca una entrada, y las entradas ligadas a lo elegido", () => {
  const m = parseModel(inventario);
  it("un documento: los elementos que cubre o a los que enlaza, y nada que no sea un elemento", () => {
    expect(hoverTargets(m, "p:restore-db")).toEqual(["app:db", "vm:db-1"]);
    expect(hoverTargets(m, "d:network-design")).toEqual(["sw:s1", "vlan:10"]);
  });
  it("un aspecto: aquello de lo que trata; sin nada, nada", () => {
    expect(hoverTargets(m, "a:backups")).toEqual(["app:db", "vm:db-1"]);
    expect(hoverTargets(m, "a:break-glass")).toEqual([]);
  });
  it("un elemento: él, sus enlaces y sus puertos conectados; no sus documentos", () => {
    const t = hoverTargets(m, "sw:s1");
    expect(t).toContain("sw:s1");
    // Un enlace del modelo (apilado con el otro switch) y los del cableado (sus puertos).
    for (const x of ["sw:s2", "ap:lyra", "ap:orion", "dev:s1-1", "dev:s1-2", "fw:edge"])
      expect(t, x).toContain(x);
    // Lo que cuelga de otro switch, no.
    expect(t).not.toContain("dev:l2-1");
    expect(t).not.toContain("p:replace-switch");
    expect(t).toEqual([...t].sort());
  });
  it("las entradas ligadas a un elemento: lo que lo cubre, enlaza o trata de él; a nada, ninguna", () => {
    expect([...tiedEntries(m, "sw:s1")].sort()).toEqual(["d:network-design", "p:replace-switch"]);
    expect([...tiedEntries(m, "vm:db-1")].sort()).toEqual(["a:backups", "p:restore-db"]);
    expect(tiedEntries(m, "desk:1").size).toBe(0);
    expect(tiedEntries(m, null).size).toBe(0);
  });
  it("son, de lo que la escena enciende (ties del módulo), lo que no es un elemento: para cada elemento", () => {
    // Nuestras listas marcan lo mismo que la vista en 3D ilumina; si el módulo cambia su regla, falla aquí.
    const elementos = new Set(m.nodes.map((n) => n.id));
    for (const id of [...elementos, ...m.aspects.map((a) => a.id), null]) {
      const escena = [...ties(m, id).ids].filter((x) => x !== id && !elementos.has(x)).sort();
      expect([...tiedEntries(m, id)].sort(), String(id)).toEqual(escena);
    }
  });
});

describe("hereFor y su botón: dónde va «Estás aquí», y cuándo se ve el botón que lo quita", () => {
  const m = parseFloorModel(inventario);
  it("en lo elegido, si es un elemento del mapa (también una sala, que es una región)", () => {
    expect(hereFor(m, "sw:s1")).toEqual(["sw:s1"]);
    expect(hereFor(m, "room:lab")).toEqual(["room:lab"]);
    expect(hereToggleHidden(m, "sw:s1")).toBe(false);
    expect(hereToggleHidden(m, "room:lab")).toBe(false);
  });
  it("un documento, un aspecto, nada, el tipo de un grupo sin sitio o algo que el mapa no tiene: en ninguno, y el botón oculto", () => {
    for (const id of ["p:restore-db", "a:backups", null, "device", "m:nope"]) {
      expect(hereFor(m, id), String(id)).toBeNull();
      expect(hereToggleHidden(m, id), String(id)).toBe(true);
    }
  });
});

/** Una entrada de la lista, en texto: «nombre [papel]», su sitio si es un grupo, y lo de dentro sangrado. */
function texto(e: OutlineEntry, sangria = ""): string[] {
  const donde = e.where.length > 0 ? ` en ${e.where.join(" › ")}` : "";
  return [
    `${sangria}${e.label} [${e.role}]${donde}`,
    ...e.children.flatMap((c) => texto(c, `${sangria}  `)),
  ];
}

describe("foldedModel: el mapa plegado como lo dibuja la escena (enlace de datos en red), una vez", () => {
  const mod = { parseModel, mergeLayers, DEFAULT_MERGE, ModelError };
  const plegado = foldedModel(mod, inventario);
  const nuestro = parseFloorModel(plegado);
  it("sin la planta de enlace de datos: lo suyo, en la de red", () => {
    expect(DEFAULT_MERGE).toMatchObject({ from: "layer:datalink", into: "layer:network" });
    expect(parseFloorModel(inventario).floors.map((f) => f.id)).toContain("layer:datalink");
    expect(nuestro.floors.map((f) => f.id)).toEqual([
      "layer:physical",
      "layer:network",
      "layer:hosts",
      "layer:services",
      "layer:organisation",
    ]);
    expect(nuestro.nodes.find((n) => n.id === "sw:s1")?.floor).toBe("layer:network");
    expect(nuestro.nodes.some((n) => n.floor === "layer:datalink")).toBe(false);
    expect(nuestro.nodes.length).toBe(parseFloorModel(inventario).nodes.length);
  });
  it("el rail y la lista nombran la planta que dibuja la escena", () => {
    expect(selectionSummary(nuestro, "sw:s1")?.floor).toBe("Network");
    const m = parseModel(plegado);
    const lista = floorOutline(m, groupTree(m));
    expect(lista.map((f) => f.id)).not.toContain("layer:datalink");
    expect(lista.find((f) => f.id === "layer:network")?.entries.length).toBeGreaterThan(0);
  });
  it("lo que el parse de MAE no guarda, como se leyó; y plegar lo plegado (ya sin la planta) no cambia nada", () => {
    for (const k of ["schema", "kb", "type", "facet", "crossing"])
      expect(plegado[k], k).toEqual(inventario[k]);
    expect(foldedModel(mod, plegado)).toEqual(plegado);
  });
  it("un mapa que MAE no lee, nuestra negativa (InvalidFloorModel), no la suya", () => {
    expect(() => foldedModel(mod, { ...inventario, schema: "floor_model/9" })).toThrow(
      InvalidFloorModel,
    );
  });
});

describe("floorOutline: la lista anidada del teléfono y sin WebGL (los grupos de la escena)", () => {
  const m = parseModel(inventario);
  const lista = floorOutline(m, groupTree(m));
  const planta = (id: string) => lista.find((f) => f.id === id);
  const fisica = (planta("layer:physical")?.entries ?? []).flatMap((e) => texto(e));
  it("las plantas, de la de arriba a la de abajo (como están apiladas), con su nombre", () => {
    expect(lista.map((f) => f.label)).toEqual([
      "Organisation",
      "Services and applications",
      "Hosts",
      "Network",
      "Data link",
      "Physical",
    ]);
  });
  it("lo físico, anidado por donde está: sitio › edificio › planta › sala › armario › equipo", () => {
    expect(fisica.slice(0, 5)).toEqual([
      "North campus [region]",
      "  Building One [region]",
      "    Ground floor [region]",
      "      CPD [region]",
      "        Rack S1 [region]",
    ]);
    // El CPD, con sus dos armarios; el laboratorio, con sus cinco; la oficina, sus mesas y sus salas.
    const hijos = (sala: string) => {
      const i = fisica.indexOf(`      ${sala} [region]`);
      expect(i, sala).toBeGreaterThanOrEqual(0);
      const fin = fisica.findIndex((l, j) => j > i && /^ {0,6}\S/.test(l));
      return fisica.slice(i + 1, fin === -1 ? undefined : fin).filter((l) => /^ {8}\S/.test(l));
    };
    expect(hijos("CPD").filter((l) => l.includes("Rack"))).toEqual([
      "        Rack S1 [region]",
      "        Rack S2 [region]",
    ]);
    // Los que llevan algo son regiones; uno vacío, un sólido (ADR-122, B3).
    expect(hijos("Lab").filter((l) => l.includes("Rack"))).toEqual([
      "        Rack L1 [region]",
      "        Rack L2 [region]",
      "        Rack L4 [region]",
      "        Rack L5 [region]",
      "        Rack L3 [element]",
    ]);
    expect(hijos("Open-plan office")).toContain("        Desk 1 [element]");
    expect(fisica).toContain("      Meeting room Orion [region]");
  });
  it("un equipo, dentro de su armario y con su página; un armario, con lo que lleva", () => {
    const servidor = (planta("layer:physical")?.entries ?? [])
      .flatMap(function todas(e): OutlineEntry[] {
        return [e, ...e.children.flatMap(todas)];
      })
      .find((e) => e.id === "rack:s1");
    expect(servidor?.children.map((c) => c.id)).toContain("dev:s1-1");
    expect(servidor?.children.find((c) => c.id === "dev:s1-1")).toEqual({
      id: "dev:s1-1",
      label: "Server S1-1",
      page: { kb: KB, nodeId: "dev:s1-1" },
      role: "element",
      where: [],
      children: [],
    });
  });
  it("arriba, cada cosa en el grupo de donde está o corre, con su sitio; nunca como un enlace", () => {
    const rack = planta("layer:datalink")?.entries.find((e) => e.id === "rack:s1");
    expect(rack?.role).toBe("group");
    expect(rack?.label).toBe("Rack S1");
    expect(rack?.where).toEqual(["North campus", "Building One", "Ground floor", "CPD"]);
    expect(rack?.children.map((c) => c.id)).toContain("sw:s1");
    // Las máquinas virtuales, por el hipervisor en el que corren (una rejilla en la escena).
    // El hipervisor, en el grupo del servidor en el que corre; sus máquinas, dentro de él.
    const servidor = planta("layer:hosts")?.entries.find((e) => e.id === "dev:s1-1");
    expect(servidor?.role).toBe("group");
    const hv = servidor?.children.find((e) => e.id === "hv:s1-1");
    expect(hv?.role).toBe("region");
    expect(hv?.children.filter((c) => c.id.startsWith("vm:")).length).toBe(8);
  });
  it("lo que no tiene sitio, aparte y por su tipo, sin página: el portátil, y el equipo de dos sitios", () => {
    const sueltos = (planta("layer:physical")?.entries ?? []).filter((e) => e.role === "unplaced");
    expect(sueltos.map((e) => e.label)).toEqual(["device"]);
    expect(sueltos[0]?.children.map((c) => c.id).sort()).toEqual(["dev:bench-1", "dev:laptop-1"]);
    expect(sueltos[0]?.page).toBeUndefined();
  });
  it("cada elemento del modelo sale una vez, y solo una", () => {
    const ids = (e: OutlineEntry): string[] => [
      ...(e.role === "element" || e.role === "region" ? [e.id] : []),
      ...e.children.flatMap(ids),
    ];
    const todos = lista.flatMap((f) => f.entries.flatMap(ids));
    expect([...todos].sort()).toEqual(m.nodes.map((n) => n.id).sort());
  });
});

describe("portTable: los puertos del equipo elegido, en el panel", () => {
  const m = parseModel(inventario);
  const marcados = (n: string) =>
    portTable(m, n, inspectPorts)
      .filter((r) => r.conflict)
      .map((r) => r.port);
  it("todos, en el orden de su tabla, usados o no", () => {
    const filas = portTable(m, "sw:s1", inspectPorts);
    expect(filas.map((r) => r.port)).toEqual([
      ...Array.from({ length: 24 }, (_, i) => `ge-${String(i + 1)}`),
      "ae1",
    ]);
    expect(filas.find((r) => r.port === "ge-12")).toEqual({
      port: "ge-12",
      peers: [],
      attrs: [],
      conflict: false,
      unused: true,
    });
  });
  it("sin usar, los que el inspector de MAE dice que nada toca; los demás, no", () => {
    for (const n of ["sw:s1", "sw:s2", "sw:l1", "dev:l2-1", "dev:s1-1"]) {
      const sinUsar = portTable(m, n, inspectPorts)
        .filter((r) => r.unused)
        .map((r) => r.port);
      expect(sinUsar, n).toEqual(inspectPorts(m, n).unused.map((u) => u.row.port));
    }
    // Lo que se ve en el flujo 15: del switch S1, los que llevan algo; los otros, plegados.
    const usados = portTable(m, "sw:s1", inspectPorts).filter((r) => !r.unused);
    expect(usados.every((r) => r.peers.length > 0 || r.attrs.length > 0 || r.conflict)).toBe(true);
    // Uno en conflicto nunca se pliega, aunque no lleve nada más.
    const enConflicto = portTable(m, "dev:l2-1", inspectPorts).find((r) => r.port === "eno1");
    expect(enConflicto).toMatchObject({ conflict: true, unused: false });
  });
  it("con qué conecta (con su página), por qué puerto, y lo demás; una VLAN, por su nombre", () => {
    const ge1 = portTable(m, "sw:s1", inspectPorts).find((r) => r.port === "ge-1");
    expect(ge1?.peers).toEqual([
      { id: "dev:s1-1", label: "Server S1-1", page: { kb: KB, nodeId: "dev:s1-1" } },
    ]);
    expect(ge1?.peerPort).toBe("eno1");
    expect(ge1?.attrs.map((a) => a.name)).toEqual(["mode", "native", "vlans"]);
    expect(ge1?.attrs[0]?.value).toBe("trunk");
    const vlans = ge1?.attrs[2]?.value;
    expect(Array.isArray(vlans) ? vlans.map((v) => v.label) : vlans).toEqual([
      "VLAN 10 Servers",
      "VLAN 20 Office",
    ]);
  });
  it("un puerto compartido, con cada uno de los suyos", () => {
    const vmbr = portTable(m, "dev:s1-1", inspectPorts).find((r) => r.port === "vmbr0");
    expect(vmbr?.peers.map((p) => p.id)).toEqual(["vm:web-1", "vm:db-1"]);
    expect(vmbr?.peerPort).toBeUndefined();
  });
  it("lo que las dos tablas no dicen igual, marcado: el puerto del conflicto y los que lo reclaman", () => {
    expect(marcados("dev:l2-1")).toEqual(["eno1"]);
    expect(marcados("sw:s2")).toEqual(["ge-4"]);
    expect(marcados("sw:l1")).toEqual(["ge-1"]);
    // Lo demás, sin marcar.
    expect(marcados("sw:s1")).toEqual([]);
    expect(marcados("dev:s2-1")).toEqual([]);
  });
  it("un conflicto con reclamos que no se leen no marca nada de más ni lanza", () => {
    const raro = parseModel({
      ...inventario,
      port_conflicts: [{ node: "sw:s1", port: "ge-9", claims: [null, 3, { a: "x" }, { b: {} }] }],
    });
    expect(
      portTable(raro, "sw:s1", inspectPorts)
        .filter((r) => r.conflict)
        .map((r) => r.port),
    ).toEqual(["ge-9"]);
  });
  it("un elemento sin tabla, o que el mapa no tiene: ninguno", () => {
    expect(portTable(m, "desk:1", inspectPorts)).toEqual([]);
    expect(portTable(m, "no-existe", inspectPorts)).toEqual([]);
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

describe("pathNodes: lo que se ilumina en la vista al elegir un puerto en el panel frontal", () => {
  const m = parseModel(inventario);
  it("los elementos y paneles de su ruta (portPath de MAE), una vez cada uno y en su orden", () => {
    const ruta = portPath(m, "sw:s1", "ge-1");
    expect(ruta.length).toBeGreaterThan(0);
    const ids = pathNodes({ node: "sw:s1", port: "ge-1", path: ruta });
    expect(ids[0]).toBe("sw:s1");
    expect(ids).toContain("dev:s1-1");
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("un panel de parcheo, por su id", () => {
    expect(
      pathNodes({
        node: "dev:cab-1",
        port: "eth0",
        path: [
          { node: "dev:cab-1", port: "eth0" },
          { panel: "pp:a", patch_port: "1" },
          { node: "sw:cab", port: "c1" },
          { node: "dev:cab-1", port: "eth0" },
        ],
      }),
    ).toEqual(["dev:cab-1", "pp:a", "sw:cab"]);
  });
  it("nada elegido, nada", () => {
    expect(pathNodes({ node: "sw:s1", port: "x", path: [] })).toEqual([]);
  });
});

describe("hasFaceplate: a quién ofrece el rail su panel frontal", () => {
  const m = parseModel(inventario);
  it("un equipo con tabla de puertos y un panel de parcheo (sus posiciones), sí; una mesa, no", () => {
    expect(hasFaceplate(faceplate(m, "sw:s1"))).toBe(true);
    expect(hasFaceplate(faceplate(m, "pp:a"))).toBe(true);
    expect(hasFaceplate(faceplate(m, "desk:1"))).toBe(false);
    expect(hasFaceplate(faceplate(m, "no-existe"))).toBe(false);
  });
});
