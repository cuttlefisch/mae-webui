// SPDX-License-Identifier: GPL-3.0-or-later
// El enlace de un apartado (ancla.ts): la ruta del lector, cada tramo codificado; y el ID de una
// sección de mae-org (id-<ID>).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { anclaDeSeccion, enlaceApartado, idDeSeccion } from "../../src/editor/ancla.ts";
import { leerPaginaPublicada } from "../../src/editor/publicada.ts";
import { FormaInvalida } from "../../src/editor/revisiones.ts";
import { leerPaginaTrabajo } from "../../src/editor/solo-lectura.ts";

type Obj = Record<string, unknown>;
const DIR = join(import.meta.dirname, "..", "datos", "kb-resolve");
const BYTES = readFileSync(join(DIR, "get_headline.json"));
/** kb/query.get de MAE con el id de un apartado (kb-resolve/PROCEDENCIA): sus dos vistas. */
const F = JSON.parse(BYTES.toString("utf8")) as {
  working: Obj;
  published: Obj;
  own_id_working_has_anchor: boolean;
  own_id_published_has_anchor: boolean;
};
const sobre = (result: unknown) => ({ jsonrpc: "2.0", id: 1, result });
const sinAncla = (r: Obj): Obj =>
  Object.fromEntries(Object.entries(r).filter(([k]) => k !== "anchor"));

describe("el enlace que se copia de un apartado", () => {
  it("la ruta del lector, /kb/<kb>/<id>, en el origen de la página", () => {
    expect(
      enlaceApartado("https://s.example", "kb-a", "5e1ec70a-0000-4000-8000-0000000018a2"),
    ).toBe("https://s.example/kb/kb-a/5e1ec70a-0000-4000-8000-0000000018a2");
  });
  it("un id con «/», «?», «#» o espacios: codificado entero, como un tramo", () => {
    expect(enlaceApartado("https://s.example", "kb-a", "paso:1/a?b#c d")).toBe(
      "https://s.example/kb/kb-a/paso%3A1%2Fa%3Fb%23c%20d",
    );
  });
});

describe("el ID de una sección de mae-org", () => {
  const sec = (id: string) => ({ id }) as Element;
  it("id-<ID>: el ID; idDeSeccion es su inversa", () => {
    expect(anclaDeSeccion(sec("id-paso:1"))).toBe("paso:1");
    expect(anclaDeSeccion(sec(idDeSeccion("x y")))).toBe("x y");
  });
  it("sin ID (cid-…, h-…, nada, «id-» solo): ninguno", () => {
    for (const id of ["cid-dos", "h-uno", "", "id-", "ID-x"])
      expect(anclaDeSeccion(sec(id)), id).toBeNull();
  });
});

describe("lo que da MAE (kb-resolve/get_headline.json)", () => {
  it("es el fichero de PROCEDENCIA, byte a byte", () => {
    const h = createHash("sha256").update(BYTES).digest("hex");
    expect(readFileSync(join(DIR, "PROCEDENCIA"), "utf8")).toContain(`${h}  get_headline.json`);
  });

  it("el id de un apartado: la página que lo tiene, con él de ancla, en las dos vistas", () => {
    const pedido = F.working["anchor"] as string;
    const pagina = F.working["node_id"] as string;
    const t = leerPaginaTrabajo(sobre(F.working), pedido);
    expect([t.node_id, t.anchor, t.body]).toEqual([pagina, pedido, F.working["body"]]);
    const p = leerPaginaPublicada(sobre(F.published), pedido);
    expect([p.node_id, p.anchor, p.revision.state]).toEqual([pagina, pedido, "in_force"]);
  });

  it("el de la página: MAE no da la clave anchor; la página, sin ancla", () => {
    expect([F.own_id_working_has_anchor, F.own_id_published_has_anchor]).toEqual([false, false]);
    const pagina = F.working["node_id"] as string;
    expect(leerPaginaTrabajo(sobre(sinAncla(F.working)), pagina).anchor).toBeNull();
    expect(leerPaginaPublicada(sobre(sinAncla(F.published)), pagina).anchor).toBeNull();
  });

  it("la misma respuesta pedida con otro id, o con el de la página: no se da (FormaInvalida)", () => {
    const pagina = F.working["node_id"] as string;
    for (const pedido of ["otro", pagina]) {
      expect(() => leerPaginaTrabajo(sobre(F.working), pedido), pedido).toThrow(FormaInvalida);
      expect(() => leerPaginaPublicada(sobre(F.published), pedido), pedido).toThrow(FormaInvalida);
    }
  });
});
