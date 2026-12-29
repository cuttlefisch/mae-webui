// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que se construye de la página de la clave (ADR-0017), con la configuración de Vite del
// repositorio y para producción: no nombra las opciones de prueba de mae-crypto (la entropía
// sustituida) ni toca ningún almacén del navegador, y la semilla solo la exporta e importa clave.ts
// (para envolverla y guardarla en este dispositivo, ADR-0017, enmienda del 2026-12-04: una mención de
// cada una, la de guardarEnDispositivo y la de abrirDeDispositivo). El cargador
// de mae-crypto nombra la opción de prueba en su guarda (la que la rechaza sin
// dangerouslyReplaceEntropyForTests), y el SharedWorker del editor va en la misma construcción: por
// eso se compara con una referencia que solo lleva esos dos (pruebas/datos/referencia-mae-crypto.ts),
// construida igual. La página no añade ni una mención.
//
// Contar menciones no ve un nombre calculado (["random" + "Fill"], atob(…)). Por eso, además, el grafo de
// módulos de lo construido: ningún módulo de pruebas/ (la entropía de prueba vive en
// pruebas/comun/entropia-de-prueba.ts, y su marca no está en lo construido), solo módulos de src/,
// vendor/ y node_modules/, y de mae-crypto solo importan cargar.ts (instantiate) y clave.ts
// (MaeCryptoError). Que cargar.ts instancia con el azar del navegador, se nombre como se nombre la
// opción, lo prueba lo que hace (clave.test.ts, «la carga de mae-crypto»).
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build, parseSync, type Plugin } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MARCA_ENTROPIA_DE_PRUEBA } from "../comun/entropia-de-prueba.ts";

const RAIZ = fileURLToPath(new URL("../../", import.meta.url));
const SALIDA = join(RAIZ, ".cache", "construccion-clave", String(process.pid));

/** Lo que no puede añadir la página: la entropía de prueba, la semilla, los almacenes. */
const PROHIBIDO = [
  "dangerouslyReplaceEntropyForTests",
  "randomFill",
  "exportSeed",
  "importSeed",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "cookie",
  "caches",
] as const;

/** La configuración de una construcción: la sesión del servidor (la única que se construye: vite.config.ts). */
const OIDC = { MAE_WEB_IDENTIDAD: "servidor" };

/** Lo construido: el texto de cada .js, los módulos del grafo y lo que cada uno importa de mae-crypto. */
interface Construido {
  js: Map<string, string>;
  /** Los módulos del grafo, relativos a la raíz (los virtuales, tal cual). */
  modulos: string[];
  /** Por módulo de la raíz que importa mae-crypto, lo que importa («*» un espacio de nombres). */
  deMaeCrypto: Map<string, string[]>;
}

const CARGADOR = join(RAIZ, "vendor", "mae-crypto", "mae-crypto.mjs");

/** Lo que un módulo importa (o reexporta) de mae-crypto, y si hace import() de algo que no es un texto fijo. */
function importacionesDeMaeCrypto(codigo: string): string[] {
  const nombres: string[] = [];
  const esMaeCrypto = (v: unknown) =>
    typeof v === "string" && (v === "mae-crypto" || v.endsWith("mae-crypto.mjs"));
  const visitar = (n: unknown): void => {
    if (Array.isArray(n)) {
      for (const x of n) visitar(x);
      return;
    }
    if (typeof n !== "object" || n === null) return;
    const o = n as Record<string, unknown> & { type?: string };
    const fuente = (o["source"] as { value?: unknown } | null | undefined)?.value;
    if (
      (o.type === "ImportDeclaration" ||
        o.type === "ExportNamedDeclaration" ||
        o.type === "ExportAllDeclaration") &&
      esMaeCrypto(fuente)
    ) {
      const especificadores = (o["specifiers"] ?? []) as {
        type: string;
        imported?: { name?: string; value?: string };
        local?: { name?: string; value?: string };
      }[];
      if (o.type === "ExportAllDeclaration") nombres.push("*");
      for (const e of especificadores) {
        nombres.push(
          e.type === "ImportNamespaceSpecifier" || e.type === "ImportDefaultSpecifier"
            ? "*"
            : String(e.imported?.name ?? e.imported?.value ?? e.local?.name ?? e.local?.value),
        );
      }
    }
    // Un import() de mae-crypto, o de algo calculado: cuenta como todo.
    if (o.type === "ImportExpression") {
      const f = o["source"] as { type?: string; value?: unknown } | undefined;
      if (f?.type !== "Literal" || esMaeCrypto(f.value)) nombres.push("import()");
    }
    for (const [k, v] of Object.entries(o)) if (k !== "type") visitar(v);
  };
  const { program, errors } = parseSync("modulo.js", codigo);
  if (errors.length > 0) throw new Error("no se pudo leer un módulo construido");
  visitar(program);
  return nombres;
}

/**
 * Apunta el grafo de módulos y lo que cada módulo de la raíz importa de mae-crypto, del código ya
 * transformado (sin los tipos, que no se construyen).
 */
function apuntarGrafo(c: Construido): Plugin {
  return {
    name: "apuntar-grafo",
    enforce: "post",
    transform(codigo, id) {
      const fichero = id.split("?")[0] ?? id;
      if (!fichero.startsWith(RAIZ) || fichero.includes(`${sep}node_modules${sep}`)) return null;
      if (!/\.[cm]?[jt]s$/.test(fichero)) return null;
      const nombres = importacionesDeMaeCrypto(codigo);
      if (nombres.length > 0) c.deMaeCrypto.set(relative(RAIZ, fichero), nombres.sort());
      return null;
    },
    buildEnd() {
      for (const id of this.getModuleIds()) {
        c.modulos.push(id.startsWith(RAIZ) ? relative(RAIZ, id) : id);
      }
    },
  };
}

/** Construye `entrada` para producción: el texto de cada .js construido, y su grafo. */
async function construir(entrada: string, nombre: string): Promise<Construido> {
  const c: Construido = { js: new Map(), modulos: [], deMaeCrypto: new Map() };
  const salida = join(SALIDA, nombre);
  const antes = Object.fromEntries(Object.keys(OIDC).map((k) => [k, process.env[k]]));
  Object.assign(process.env, OIDC);
  try {
    await build({
      root: RAIZ,
      configFile: join(RAIZ, "vite.config.ts"),
      mode: "production",
      logLevel: "silent",
      plugins: [apuntarGrafo(c)],
      // Sin el directorio público (vendor/mae-sitio/publico: el guion de antes de pintar de MAE, que
      // lee localStorage): la página de la clave no lo carga (clave.html), y aquí solo cuenta lo suyo.
      publicDir: false,
      // El SharedWorker se construye aparte, con sus propios complementos: también se apunta.
      worker: { format: "es", plugins: () => [apuntarGrafo(c)] },
      build: {
        outDir: salida,
        emptyOutDir: true,
        rolldownOptions: { input: join(RAIZ, entrada) },
      },
    });
  } finally {
    for (const [k, v] of Object.entries(antes)) {
      if (v === undefined) Reflect.deleteProperty(process.env, k);
      else process.env[k] = v;
    }
  }
  for (const f of readdirSync(salida, { recursive: true, encoding: "utf8" })) {
    if (f.endsWith(".js")) c.js.set(f, readFileSync(join(salida, f), "utf8"));
  }
  return c;
}

const cuenta = (js: Map<string, string>, palabra: string): number =>
  [...js.values()].reduce((n, t) => n + t.split(palabra).length - 1, 0);

let construida: Construido;
let pagina: Map<string, string>;
let referencia: Map<string, string>;

beforeAll(async () => {
  construida = await construir("src/editor/clave.html", "pagina");
  pagina = construida.js;
  referencia = (await construir("pruebas/datos/referencia-mae-crypto.html", "referencia")).js;
}, 180_000);

afterAll(() => {
  rmSync(SALIDA, { recursive: true, force: true });
});

describe("la construcción de la página de la clave", () => {
  it("lleva la página, el cargador y el SharedWorker (si no, la comparación no prueba nada)", () => {
    const todo = [...pagina.values()].join("\n");
    expect(todo).toContain("clave-crear-boton");
    expect(todo).toContain("mae_crypto_host");
    expect(cuenta(pagina, "dangerouslyReplaceEntropyForTests")).toBeGreaterThan(0);
    expect([...referencia.values()].join("\n")).not.toContain("clave-crear-boton");
    expect([...pagina.keys()].some((f) => f.includes("trabajador-compartido"))).toBe(true);
  });

  it("no añade ninguna mención de la entropía de prueba ni de los almacenes del navegador; de la semilla, solo las de clave.ts", () => {
    const de = (js: Map<string, string>) =>
      Object.fromEntries(PROHIBIDO.map((p) => [p, cuenta(js, p)]));
    const ref = de(referencia);
    expect(de(pagina)).toEqual({
      ...ref,
      exportSeed: (ref["exportSeed"] ?? 0) + 1,
      importSeed: (ref["importSeed"] ?? 0) + 1,
    });
  });

  it("en el código, solo clave.ts y llavero.ts exportan o importan la semilla, y solo clave-dispositivo.ts nombra IndexedDB", () => {
    const fuentes = (dir: string): string[] =>
      readdirSync(join(RAIZ, dir), { recursive: true, encoding: "utf8" })
        .filter((f) => /\.ts$/.test(f))
        .map((f) => join(dir, f));
    const nombran = (re: RegExp) =>
      fuentes("src")
        .filter((f) =>
          re.test(
            readFileSync(join(RAIZ, f), "utf8")
              .split("\n")
              .filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l))
              .join("\n"),
          ),
        )
        .map((f) => f.split(sep).join("/"))
        .sort();
    expect(nombran(/\.(exportSeed|importSeed)\(/)).toEqual([
      "src/editor/clave.ts",
      "src/editor/llavero.ts",
    ]);
    expect(nombran(/indexedDB|IDBFactory/)).toEqual(["src/editor/clave-dispositivo.ts"]);
  });

  it("su grafo de módulos no lleva ningún módulo de pruebas/: solo de src/, vendor/ y node_modules/ (y los virtuales de Vite); ni la marca de la entropía de prueba", () => {
    // Si no, la comprobación no prueba nada: el grafo es el de la página y lleva el cargador.
    expect(construida.modulos).toContain(join("src", "editor", "clave-pagina.ts"));
    expect(construida.modulos).toContain(relative(RAIZ, CARGADOR));
    expect(construida.modulos).toContain(join("src", "editor", "trabajador-compartido.ts"));
    // node_modules puede ser un enlace (las copias de los mutantes): su ruta real, fuera de la raíz.
    const fuera = construida.modulos.filter(
      (m) =>
        !m.startsWith("\0") &&
        !/^(src|vendor|node_modules)\//.test(m.split(sep).join("/")) &&
        !m.split(sep).join("/").includes("/node_modules/"),
    );
    expect(fuera).toEqual([]);
    expect(construida.modulos.filter((m) => m.split(sep).includes("pruebas"))).toEqual([]);
    expect([...pagina.values()].some((t) => t.includes(MARCA_ENTROPIA_DE_PRUEBA))).toBe(false);
  });

  it("de mae-crypto solo importan cargar.ts (instantiate) y clave.ts (MaeCryptoError): nadie más puede instanciarlo con otras opciones", () => {
    expect(Object.fromEntries(construida.deMaeCrypto)).toEqual({
      [join("src", "mae-crypto", "cargar.ts")]: ["instantiate"],
      [join("src", "editor", "clave.ts")]: ["MaeCryptoError"],
    });
  });

  it("lo que mira el grafo ve un import de espacio de nombres, uno dinámico y uno calculado", () => {
    expect(importacionesDeMaeCrypto('import * as m from "mae-crypto"; void m;')).toEqual(["*"]);
    expect(importacionesDeMaeCrypto('void import("mae-crypto");')).toEqual(["import()"]);
    expect(importacionesDeMaeCrypto('const x = "mae-"; void import(x + "crypto");')).toEqual([
      "import()",
    ]);
    expect(importacionesDeMaeCrypto('export { instantiate } from "mae-crypto";')).toEqual([
      "instantiate",
    ]);
  });
});
