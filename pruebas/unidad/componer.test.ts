// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { cargarMaeOrg } from "../../src/mae-org/cargar";
import { componer } from "../../src/mae-org/componer";
import { documentoSintetico } from "../comun/sinteticos";
import { bytesWasm, maeOrg } from "./maeorg";

describe("composición (la vista previa y la página salen de aquí)", () => {
  it("es determinista: la misma entrada da el mismo HTML, también con otra instancia", async () => {
    const otra = await cargarMaeOrg(bytesWasm());
    for (let semilla = 1; semilla <= 20; semilla++) {
      const e = documentoSintetico(semilla);
      const a = componer(maeOrg, e);
      expect(componer(maeOrg, e)).toEqual(a);
      expect(componer(otra, e)).toEqual(a);
    }
  });

  it("usa el mapa de enlaces: un destino del mapa sale con su href; uno que no está, no", () => {
    const e = {
      texto: "Ver [[id:dentro][a]] y [[id:fuera][b]].\n",
      enlaces: { dentro: { href: "/destino-dentro" } },
    };
    const { html } = componer(maeOrg, e);
    expect(html).toContain('href="/destino-dentro"');
    expect(html).not.toContain('fuera"');
  });

  it("la hora de las macros está fijada: mae-org compone la época y lo avisa", () => {
    // La misma composición pide la hora de las macros fijada en la prueba. mae-org no lee el reloj; si un día lo
    // hiciera, esta prueba cae y la hora pasa a ser una entrada explícita de componer().
    const { html, diagnosticos } = componer(maeOrg, { texto: "{{{time(%Y)}}}\n", enlaces: {} });
    expect(html).toContain("1970");
    expect(diagnosticos.map((d) => d.kind)).toContain("macro_environment");
  });

  it("mae-org no puede leer el reloj ni nada de fuera: el WASM no importa ninguna función", () => {
    // Es la razón de que la hora de las macros esté fijada: sin importaciones, el módulo no
    // tiene cómo saber la hora, ni leer el entorno, ni hacer E/S.
    expect(WebAssembly.Module.imports(new WebAssembly.Module(bytesWasm()))).toEqual([]);
    const a = componer(maeOrg, { texto: "{{{modification-time(%Y)}}}\n", enlaces: {} });
    expect(a.html).toContain("1970");
  });

  it("las anclas de los encabezados: CUSTOM_ID cuando lo hay, y títulos repetidos distintos", () => {
    // Las URL con #ancla dependen de esto, y la prueba de la misma composición no lo ve (las dos partes cambiarían juntas): si
    // mae-org cambia cómo las forma, esta prueba cae antes de que se muevan los enlaces.
    const conId = componer(maeOrg, {
      texto: "* T\n:PROPERTIES:\n:CUSTOM_ID: mio\n:END:\n* A\n* A\n",
      enlaces: {},
    });
    expect(conId.html.match(/id="[^"]*"/g)).toEqual([
      'id="cid-mio"',
      'id="h-t"',
      'id="h-a"',
      'id="h-a--2"',
    ]);
  });
});
