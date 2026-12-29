// SPDX-License-Identifier: GPL-3.0-or-later
// El mapa de las rutas por nombre del sitio de antes (rutas-antiguas.ts) y su comprobación
// (comprobar-rutas-antiguas.ts): la forma, la búsqueda de una petición y lo que no cuadra con el
// repositorio de publicación.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { redireccionAntigua } from "../../src/servicio/bff/antiguas.ts";
import { principal } from "../../src/servicio/bff/comprobar-rutas-antiguas.ts";
import {
  MapaInvalido,
  buscarEnMapa,
  comprobarMapa,
  idsDeOrg,
  leerMapaAntiguas,
} from "../../src/servicio/bff/rutas-antiguas.ts";

const KB = "0eecc885-b0f2-49e0-982d-e3918374cded";
const PAGINA = "5e1ec70a-0000-4000-8000-0000000018a1";
const APARTADO = "5e1ec70a-0000-4000-8000-0000000018a2";
const mapa = (rutas: Record<string, unknown>, mas: Record<string, unknown> = {}) =>
  JSON.stringify({ schema: 1, rutas, ...mas });
const problemas = (texto: string): readonly string[] => {
  try {
    leerMapaAntiguas(texto);
  } catch (e) {
    if (e instanceof MapaInvalido) return e.problemas;
    throw e;
  }
  throw new Error("el mapa valió");
};

describe("la forma del mapa (schema 1)", () => {
  it("cada ruta, descodificada, con su página o su apartado", () => {
    const m = leerMapaAntiguas(
      mapa({
        "/procedimientos/compras": { kb: KB, id: PAGINA },
        "/políticas/acceso único": { kb: KB, id: APARTADO },
        "/carpeta/": { kb: KB, id: PAGINA },
      }),
    );
    expect(m.rutas.get("/procedimientos/compras")?.lector).toBe(`/kb/${KB}/${PAGINA}`);
    expect(m.rutas.get("/políticas/acceso único")?.destino).toEqual({ kb: KB, id: APARTADO });
  });

  it("lo que no es el schema 1 no arranca", () => {
    expect(problemas("no")).toEqual(["no es JSON"]);
    expect(problemas("[]")).toEqual(["no es un objeto"]);
    expect(problemas(mapa({}, { schema: 2 }))).toEqual(["schema: solo 1"]);
    expect(problemas(JSON.stringify({ rutas: {} }))).toEqual(["schema: solo 1"]);
    expect(problemas(mapa({}, { otra: 1 }))).toEqual(["claves que no son del schema 1: otra"]);
    expect(problemas(JSON.stringify({ schema: 1, rutas: [] }))).toEqual(["rutas: no es un objeto"]);
  });

  it("una ruta que no es del sitio de antes, o que es de este servidor", () => {
    for (const ruta of [
      "",
      "/",
      "sin-barra",
      "/kb/x",
      "/_/entrar",
      "/site-assets/a.css",
      "//otro.example/x",
      "/a//b",
      "/a/../b",
      "/a/./b",
      "/a?b",
      "/a#b",
      "/a\\b",
      "/a\u0000b",
      "/a\u202Eb",
      `/${"x".repeat(2048)}`,
    ])
      expect(problemas(mapa({ [ruta]: { kb: KB, id: PAGINA } })), JSON.stringify(ruta)).toEqual([
        `${JSON.stringify(ruta)}: no es una ruta del sitio de antes`,
      ]);
  });

  it("un destino que no es {kb, id} de una página del lector", () => {
    for (const d of [
      null,
      "x",
      { kb: KB },
      { kb: KB, id: PAGINA, ancla: "x" },
      { kb: KB, id: 1 },
      { kb: "Mayus", id: PAGINA },
      { kb: KB, id: "" },
      { kb: KB, id: "tags" },
      { kb: KB, id: "explorer.json" },
      { kb: KB, id: "a\u0000b" },
    ]) {
      const p = problemas(mapa({ "/a": d }));
      expect(p, JSON.stringify(d)).toHaveLength(1);
      expect(p[0], JSON.stringify(d)).toMatch(/^"\/a": el destino/);
    }
  });

  it("una ruta repetida (JSON.parse se quedaría con la última): no arranca", () => {
    const d = JSON.stringify({ kb: KB, id: PAGINA });
    expect(problemas(`{"schema":1,"rutas":{"/a":${d},"/a":${d}}}`)).toEqual([
      "rutas: una ruta repetida",
    ]);

    // La misma, escrita de otra forma (un escape), también.
    expect(problemas(`{"schema":1,"rutas":{"/a":${d},"/\\u0061":${d}}}`)).toEqual([
      "rutas: una ruta repetida",
    ]);
    // Una comilla o una «/» escapadas dentro de una ruta no confunden la cuenta.
    expect(
      leerMapaAntiguas(`{"schema":1,"rutas":{"/a\\"b":${d},"/c\\/d":${d},"/x": ${d}}}`).rutas.size,
    ).toBe(3);
  });
});

describe("la búsqueda de una petición", () => {
  const m = leerMapaAntiguas(
    mapa({
      "/procedimientos/compras": { kb: KB, id: PAGINA },
      "/políticas/acceso único": { kb: KB, id: APARTADO },
      [`/${PAGINA}`]: { kb: KB, id: APARTADO },
    }),
  );

  it("cada tramo descodificado una vez, la consulta fuera", () => {
    expect(buscarEnMapa(m, "/procedimientos/compras?x=1")).toBe(`/kb/${KB}/${PAGINA}`);
    expect(buscarEnMapa(m, "/pol%C3%ADticas/acceso%20%C3%BAnico")).toBe(`/kb/${KB}/${APARTADO}`);
    expect(buscarEnMapa(m, "/procedimientos/compras/")).toBeNull();
    expect(buscarEnMapa(m, "/Procedimientos/compras")).toBeNull();
    // Un tramo con «/» dentro, o que no es UTF-8, no está en ningún mapa.
    expect(buscarEnMapa(m, "/procedimientos%2Fcompras")).toBeNull();
    expect(buscarEnMapa(m, "/%FF/compras")).toBeNull();
  });

  it("el mapa va antes que las demás formas; sin él, las de siempre", () => {
    const o = { porOmision: KB, mapa: m };
    expect(redireccionAntigua("/procedimientos/compras", o)).toBe(`/kb/${KB}/${PAGINA}`);
    // /<id> está en el mapa: gana su destino.
    expect(redireccionAntigua(`/${PAGINA}`, o)).toBe(`/kb/${KB}/${APARTADO}`);
    expect(redireccionAntigua(`/${APARTADO}`, o)).toBe(`/kb/${KB}/${APARTADO}`);
    expect(redireccionAntigua("/procedimientos/compras", { porOmision: KB })).toBeNull();
    // Las rutas propias, ni con mapa.
    expect(redireccionAntigua(`/kb/${KB}/${PAGINA}`, o)).toBeNull();
  });
});

describe("la comprobación con el repositorio de publicación", () => {
  const org = `:PROPERTIES:\n:ID: ${PAGINA}\n:END:\n#+title: P\n\n* A\n  :PROPERTIES:\n  :id:   ${APARTADO}  \n  :END:\n:ID: no-es-un-cajón-pero-cuenta\n`;

  it("los :ID: de un texto org: la página y sus apartados", () => {
    expect(idsDeOrg(org)).toEqual([PAGINA, APARTADO, "no-es-un-cajón-pero-cuenta"]);
    expect(idsDeOrg("texto con :ID: dentro de una línea")).toEqual([]);
  });

  it("de otra KB, o con un id que no está: lo dice; si todo está, nada", () => {
    const m = leerMapaAntiguas(
      mapa({
        "/a": { kb: KB, id: PAGINA },
        "/b": { kb: "otra", id: PAGINA },
        "/c": { kb: KB, id: "falta" },
      }),
    );
    expect(comprobarMapa(m, KB, new Set(idsDeOrg(org)))).toEqual({
      otraKb: [["/b", "otra"]],
      sinId: [["/c", "falta"]],
    });
    const bien = leerMapaAntiguas(mapa({ "/a": { kb: KB, id: APARTADO } }));
    expect(comprobarMapa(bien, KB, new Set(idsDeOrg(org)))).toEqual({ otraKb: [], sinId: [] });
  });
});

describe("la orden (comprobar-rutas-antiguas.ts)", () => {
  let dir = "";
  afterEach(() => {
    if (dir !== "") rmSync(dir, { recursive: true, force: true });
    dir = "";
    vi.restoreAllMocks();
  });
  const montar = (rutas: Record<string, unknown>) => {
    dir = mkdtempSync(join(tmpdir(), "rutas-antiguas-"));
    mkdirSync(join(dir, "repo", "carpeta"), { recursive: true });
    mkdirSync(join(dir, "repo", ".git"), { recursive: true });
    writeFileSync(join(dir, "repo", "carpeta", "p.org"), `:PROPERTIES:\n:ID: ${PAGINA}\n:END:\n`);
    // Lo de las carpetas ocultas no cuenta.
    writeFileSync(join(dir, "repo", ".git", "x.org"), `:ID: ${APARTADO}\n`);
    writeFileSync(join(dir, "mapa.json"), mapa(rutas));
    return [join(dir, "mapa.json"), join(dir, "repo")] as const;
  };

  it("0 si todo cuadra; 1 si un id no está (y lo dice); 2 sin argumentos o sin ficheros org", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    let [m, repo] = montar({ "/a": { kb: KB, id: PAGINA } });
    expect(principal(["--kb", KB, m, repo])).toBe(0);
    expect(log.mock.calls.flat().join("\n")).toContain("1 ruta(s); todas a");
    rmSync(dir, { recursive: true, force: true });
    [m, repo] = montar({ "/a": { kb: KB, id: PAGINA }, "/b": { kb: KB, id: APARTADO } });
    expect(principal(["--kb", KB, m, repo])).toBe(1);
    expect(err.mock.calls.flat().join("\n")).toContain(`"/b" → "${APARTADO}"`);
    expect(principal([m, repo])).toBe(2);
    mkdirSync(join(dir, "vacia"));
    expect(principal(["--kb", KB, m, join(dir, "vacia")])).toBe(2);
  });

  it("1 si el mapa no tiene la forma", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const [m, repo] = montar({ "/kb/x": { kb: KB, id: PAGINA } });
    expect(principal(["--kb", KB, m, repo])).toBe(1);
  });
});
