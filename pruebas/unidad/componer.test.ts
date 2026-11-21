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

describe("componer() y la lista cerrada", () => {
  // Un mae-org de mentira que devuelve lo que se le diga: mae-org de verdad no saca nada fuera de la
  // lista (la prueba hostil), así que solo así se ve que componer() comprueba lo que devuelve.
  const devuelve = (body: string) =>
    ({ renderHtml: () => ({ body, diagnostics: [] }) }) as unknown as Parameters<
      typeof componer
    >[0];

  it("una salida fuera de la lista es un error de composición, no una página", () => {
    for (const fuera of [
      "<p>x</p><script>alert(1)</script>",
      '<p onclick="alert(1)">x</p>',
      '<a href="javascript:alert(1)">x</a>',
      '<p id="mw-carcasa">x</p>',
    ]) {
      expect(() => componer(devuelve(fuera), { texto: "x", enlaces: {} }), fuera).toThrow(
        /^fuera de la lista cerrada: /,
      );
    }
  });

  it("lo que cabe en la lista sale tal cual", () => {
    const html = '<p class="org-p"><a href="/n01">x</a></p>';
    expect(componer(devuelve(html), { texto: "x", enlaces: {} }).html).toBe(html);
  });

  it("el error dice la razón, no el contenido (el almacén lo apunta en su índice)", () => {
    const secreto = "texto-del-nodo-que-no-debe-salir";
    // El contenido va detrás de lo que falla y delante: un mensaje que citara lo que hay alrededor
    // del fallo, en cualquier dirección, lo llevaría.
    for (const fuera of [
      `<p>${secreto}</p><b>${secreto}</b>`,
      `<a href="javascript:${secreto}">${secreto}</a>`,
      `<p id="${secreto}">${secreto}</p>`,
      `<p class="${secreto}">${secreto}</p>`,
      `<p>${secreto} < ${secreto}</p>`,
      `<p onclick="${secreto}">${secreto}</p>`,
    ]) {
      let mensaje = "";
      try {
        componer(devuelve(fuera), { texto: "x", enlaces: {} });
      } catch (e) {
        mensaje = (e as Error).message;
      }
      expect(mensaje, fuera).toMatch(/^fuera de la lista cerrada: /);
      expect(mensaje, fuera).not.toContain(secreto);
    }
  });

  it("ni el nombre de una etiqueta o un atributo fuera de la lista (sale del cuerpo)", () => {
    const secreto = "palabrasecretadelnodo";
    for (const fuera of [`<${secreto}>x</${secreto}>`, `<p ${secreto}="1">x</p>`]) {
      let mensaje = "";
      try {
        componer(devuelve(fuera), { texto: "x", enlaces: {} });
      } catch (e) {
        mensaje = (e as Error).message;
      }
      expect(mensaje, fuera).toMatch(/^fuera de la lista cerrada: /);
      expect(mensaje, fuera).not.toContain(secreto);
    }
  });

  it("una entidad numérica fuera de Unicode en un href no pasa, y es un error de la lista", () => {
    for (const fuera of ['<a href="&#x110000;">x</a>', '<a href="&#99999999;">x</a>']) {
      expect(() => componer(devuelve(fuera), { texto: "x", enlaces: {} }), fuera).toThrow(
        /^fuera de la lista cerrada: un href no seguro/,
      );
    }
  });
});
