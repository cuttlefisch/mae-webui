// SPDX-License-Identifier: GPL-3.0-or-later
// Lo de una página bajo su título (src/editor/meta-pagina.ts): las fechas de kb/query.get y cómo se
// escriben, qué propiedades se enseñan y en qué orden, la dirección de una etiqueta, la del enlace que
// se copia y cómo se copia; y el catálogo de sus textos (textos-meta.ts), igual en los dos idiomas.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Propiedad } from "../../src/editor/campos.ts";
import {
  copyText,
  dateLine,
  dateLineWith,
  datesFrom,
  formatDate,
  KEY_PROPERTIES,
  pageAddress,
  pickProperties,
  MAX_VALUE_CHARS,
  plainValue,
  propertyLabel,
  tagHref,
  updatedFrom,
} from "../../src/editor/meta-pagina.ts";
import { leerRuta } from "../../src/editor/rutas.ts";
import { META_TEXT } from "../../src/editor/textos-meta.ts";

const prop = (clave: string, valor: string, deMae = false): Propiedad => ({ clave, valor, deMae });
const claves = (ps: readonly Propiedad[]) => ps.map((p) => p.clave);

describe("las fechas", () => {
  it("de una respuesta de kb/query.get: created_at y modified_at, si son fechas", () => {
    expect(
      datesFrom({ created_at: "2026-11-24T22:05:40Z", modified_at: "2026-11-28T09:00:00.123Z" }),
    ).toEqual({ created: "2026-11-24T22:05:40Z", modified: "2026-11-28T09:00:00.123Z" });
    // MAE dice null cuando no lo sabe; una KB cifrada no las trae; lo que no es una fecha, tampoco.
    expect(datesFrom({ created_at: null, modified_at: null })).toEqual({
      created: null,
      modified: null,
    });
    expect(datesFrom({ body: "x" })).toEqual({ created: null, modified: null });
    expect(datesFrom({ created_at: 1795878000, modified_at: "ayer" })).toEqual({
      created: null,
      modified: null,
    });
    expect(datesFrom({ created_at: "2026-13-45T99:99:99Z" })).toEqual({
      created: null,
      modified: null,
    });
    for (const nada of [null, undefined, "2026-11-24T22:05:40Z", 3, []])
      expect(datesFrom(nada)).toEqual({ created: null, modified: null });
  });

  it("la respuesta de kb/query.get del ejemplo de MAE (copiado tal cual): su created_at", () => {
    const ejemplo = JSON.parse(
      readFileSync(new URL("../datos/revisiones/query_published.json", import.meta.url), "utf8"),
    ) as { examples: { request: { method: string }; response: { result: unknown } }[] };
    const get = ejemplo.examples.find((e) => e.request.method === "kb/query.get");
    expect(get).toBeDefined();
    expect(datesFrom(get?.response.result)).toEqual({
      created: "2000-01-02T12:00:00Z",
      modified: null,
    });
  });

  it("se escriben en el idioma de la interfaz, con el día, el mes corto y el año", () => {
    expect(formatDate("2026-11-24T22:05:40Z", "es", "UTC")).toBe("24 nov 2026");
    expect(formatDate("2026-11-24T22:05:40Z", "en", "UTC")).toBe("Nov 24, 2026");
    // En la zona de quien lee: a las 23:30 UTC, en Madrid ya es el día siguiente.
    expect(formatDate("2026-11-24T23:30:00Z", "es", "Europe/Madrid")).toBe("25 nov 2026");
    expect(formatDate("no es una fecha", "es", "UTC")).toBeNull();
  });

  it("la línea: creada y modificada; modificada, solo si es otro día", () => {
    const t = META_TEXT.en;
    expect(
      dateLine(
        { created: "2026-11-24T10:00:00Z", modified: "2026-11-28T10:00:00Z" },
        "en",
        t,
        "UTC",
      ),
    ).toEqual([
      { label: "Created", iso: "2026-11-24T10:00:00Z", text: "Nov 24, 2026" },
      { label: "Modified", iso: "2026-11-28T10:00:00Z", text: "Nov 28, 2026" },
    ]);
    expect(
      dateLine(
        { created: "2026-11-24T10:00:00Z", modified: "2026-11-24T18:00:00Z" },
        "en",
        t,
        "UTC",
      ),
    ).toHaveLength(1);
    expect(
      dateLine({ created: null, modified: "2026-11-28T10:00:00Z" }, "es", META_TEXT.es, "UTC"),
    ).toEqual([{ label: "Modificada", iso: "2026-11-28T10:00:00Z", text: "28 nov 2026" }]);
    expect(dateLine({ created: null, modified: null }, "en", t, "UTC")).toEqual([]);
  });
});

describe("las propiedades bajo el título", () => {
  it("el estado primero, luego las demás en el orden del fichero, cuatro como mucho", () => {
    const ps = [
      prop("OWNER", "equipo-calidad"),
      prop("REVIEWED", "2026-11-01"),
      prop("ESTADO", "Privado"),
      prop("AREA", "Calidad"),
      prop("SCOPE", "todo"),
      prop("LEVEL", "MEDIA"),
    ];
    expect(claves(pickProperties(ps))).toEqual(["ESTADO", "OWNER", "REVIEWED", "AREA"]);
  });

  it("ESTADO antes que STATUS, sin importar mayúsculas; cada una una vez", () => {
    const ps = [prop("status", "draft"), prop("x", "1"), prop("Estado", "Público")];
    expect(claves(pickProperties(ps))).toEqual(["Estado", "status", "x"]);
  });

  it("nunca las de MAE, las ocultas ni las vacías", () => {
    const ps = [
      prop("ID", "abc", true),
      prop("KIND", "adr", true),
      prop("ROAM_ALIASES", "a b", true),
      prop("custom_id", "x"),
      prop("ROAM_REFS", "https://e"),
      prop("NOTE", "   "),
      prop("OWNER", "equipo-calidad"),
      // Una de MAE con un nombre cualquiera tampoco.
      prop("SEED", "x", true),
    ];
    expect(claves(pickProperties(ps))).toEqual(["OWNER"]);
  });

  it("la lista se configura: otras primero, otro tope", () => {
    const ps = [prop("A", "1"), prop("B", "2"), prop("C", "3")];
    expect(claves(pickProperties(ps, { first: ["C"], hidden: ["A"], max: 1 }))).toEqual(["C"]);
    expect(pickProperties(ps, { ...KEY_PROPERTIES, max: 0 })).toEqual([]);
    expect(pickProperties([])).toEqual([]);
  });

  it("la clave como se lee, y el valor sin los corchetes de un enlace de org", () => {
    expect(propertyLabel("ESTADO")).toBe("Estado");
    expect(propertyLabel("FECHA_REVISION")).toBe("Fecha revision");
    expect(propertyLabel("reviewedBy")).toBe("ReviewedBy");
    expect(propertyLabel("__")).toBe("__");
    expect(plainValue("[[id:abc][Receta de galletas]]")).toBe("Receta de galletas");
    expect(plainValue("ver [[https://e.org]]")).toBe("ver https://e.org");
    // Hostil: «[[» sin cerrar, repetido (lineal), y cortado a MAX_VALUE_CHARS.
    expect(plainValue("[[".repeat(30_000))).toBe("[[".repeat(MAX_VALUE_CHARS / 2));
    expect(plainValue(" Privado ")).toBe("Privado");
  });
});

describe("la dirección de una etiqueta", () => {
  it("el índice de la KB con ?etiqueta=, y el resto de la consulta de ahora menos «modo»", () => {
    expect(tagHref("demo", "ops", "")).toBe("/_/editor/demo/?etiqueta=ops");
    expect(tagHref("demo", "ops", "?editor=editor-b")).toBe(
      "/_/editor/demo/?editor=editor-b&etiqueta=ops",
    );
    expect(tagHref("demo", "ops", "?editor=editor-b&modo=editar&x=1")).toBe(
      "/_/editor/demo/?editor=editor-b&x=1&etiqueta=ops",
    );
    expect(tagHref("demo", "ops", "editor=editor-b")).toBe(
      "/_/editor/demo/?editor=editor-b&etiqueta=ops",
    );
    // Una etiqueta que ya estaba se cambia en su sitio, y no se repite.
    expect(tagHref("demo", "ops", "?etiqueta=old&editor=e&etiqueta=otra")).toBe(
      "/_/editor/demo/?etiqueta=ops&editor=e",
    );
  });
  it("la etiqueta, con encodeURIComponent; se lee de vuelta tal cual, en la ruta del índice", () => {
    for (const tag of ["a/b", "x?y#z", "100%", "..", "año", "a b", "a&b=c", "+"]) {
      const href = tagHref("demo", tag, "?editor=e");
      expect(href).toContain(`etiqueta=${encodeURIComponent(tag)}`);
      const url = new URL(href, "https://e.org");
      expect(leerRuta(url.pathname)).toEqual({ vista: "indice", kb: "demo" });
      expect(url.searchParams.get("etiqueta")).toBe(tag);
      expect(url.searchParams.get("editor")).toBe("e");
    }
  });
});

describe("el enlace que se copia", () => {
  it("el origen, la ruta del nodo y ?editor= si la URL lo trae (nada más de la consulta)", () => {
    expect(pageAddress("https://e.org", "demo", "n-1", "")).toBe(
      "https://e.org/_/editor/demo/nodo/n-1",
    );
    expect(pageAddress("https://e.org", "demo", "n-1", "?editor=editor-b&x=1")).toBe(
      "https://e.org/_/editor/demo/nodo/n-1?editor=editor-b",
    );
    expect(pageAddress("https://e.org", "demo", "n-1", "?x=1")).toBe(
      "https://e.org/_/editor/demo/nodo/n-1",
    );
  });
  it("un id con «/», «?», «#» o «%» vuelve a ser el mismo nodo", () => {
    for (const id of ["a/b", "x?y#z", "50%", "..."]) {
      const url = new URL(pageAddress("https://e.org", "demo", id, ""));
      expect(leerRuta(url.pathname)).toEqual({ vista: "nodo", kb: "demo", nodo: id });
    }
  });
});

describe("copiar", () => {
  it("por el portapapeles, si lo hay", async () => {
    const copiado: string[] = [];
    const ok = await copyText("u", {
      clipboard: {
        writeText: (t) => {
          copiado.push(t);
          return Promise.resolve();
        },
      },
      copySelected: () => {
        throw new Error("no debía usarse");
      },
    });
    expect(ok).toBe(true);
    expect(copiado).toEqual(["u"]);
  });
  it("sin portapapeles, o si lo niega, con la orden de copiar; y si tampoco, no", async () => {
    const sel: string[] = [];
    const seleccion = (r: boolean) => (t: string) => {
      sel.push(t);
      return r;
    };
    expect(await copyText("u", { clipboard: undefined, copySelected: seleccion(true) })).toBe(true);
    const niega = { writeText: () => Promise.reject(new Error("NotAllowedError")) };
    expect(await copyText("v", { clipboard: niega, copySelected: seleccion(true) })).toBe(true);
    expect(await copyText("w", { clipboard: niega, copySelected: seleccion(false) })).toBe(false);
    expect(
      await copyText("z", {
        clipboard: undefined,
        copySelected: () => {
          throw new Error("sin documento");
        },
      }),
    ).toBe(false);
    expect(sel).toEqual(["u", "v", "w"]);
  });
});

describe("el catálogo de lo de bajo el título", () => {
  it("los dos idiomas tienen los mismos textos, y ninguno vacío", () => {
    const keys = (o: object): string[] => Object.keys(o).sort();
    expect(keys(META_TEXT.en)).toEqual(keys(META_TEXT.es));
    for (const lang of ["en", "es"] as const) {
      for (const [k, v] of Object.entries(META_TEXT[lang]) as [string, unknown][]) {
        const s: unknown = typeof v === "function" ? (v as (x: string) => string)("x") : v;
        expect(typeof s, `${lang}.${k}`).toBe("string");
        expect(String(s).trim(), `${lang}.${k}`).not.toBe("");
      }
    }
  });
});

describe("la fecha del documento (ACTUALIZADO), como en el sitio", () => {
  const sembrada = { created: "2026-11-30T09:00:00Z", modified: "2026-11-30T09:00:00Z" };

  it("solo un día del calendario, AAAA-MM-DD y nada más", () => {
    expect(updatedFrom([prop("ACTUALIZADO", "2026-11-29")])).toBe("2026-11-29");
    expect(updatedFrom([prop("actualizado", "2026-11-29")])).toBe("2026-11-29");
    expect(updatedFrom([prop("UPDATED", "2024-02-29")])).toBe("2024-02-29");
    for (const v of [
      "2026-11-31",
      "2023-02-29",
      "29/11/2026",
      " 2026-11-29",
      "2026-11-29 ",
      "*2026-11-29*",
      "0000-01-01",
      "",
    ])
      expect(updatedFrom([prop("ACTUALIZADO", v)]), v).toBeNull();
    expect(updatedFrom([prop("FECHA", "2026-11-29")])).toBeNull();
  });

  it("con ella, solo ella («Updated»), el mismo día en cualquier zona; sin ella, las de MAE", () => {
    const t = META_TEXT.en;
    for (const tz of ["Pacific/Kiritimati", "America/Adak", "UTC"])
      expect(dateLineWith("2026-11-29", sembrada, "en", t, tz)).toEqual([
        { label: "Updated", iso: "2026-11-29", text: "Nov 29, 2026" },
      ]);
    expect(dateLineWith(null, sembrada, "en", t, "UTC")).toEqual(
      dateLine(sembrada, "en", t, "UTC"),
    );
    expect(dateLineWith("2026-11-29", sembrada, "es", META_TEXT.es)[0]?.label).toBe("Actualizada");
  });
});
