// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, test } from "@playwright/test";
import { formato } from "../../src/mae-org/formato";
import { resaltar, ResaltadoPorSeccion } from "../../src/mae-org/resaltado";
import { documentoSintetico } from "../comun/sinteticos";
import { abrir, maeOrgNode, type Pruebas } from "./comun";

/** La descarga del WASM, no el módulo de Vite que exporta su URL (…wasm?url). */
const esElWasm = (url: URL): boolean =>
  url.pathname.endsWith("/mae_org_wasm.wasm") && !url.searchParams.has("url");

test("el resaltado del Worker es el de Node, en unidades UTF-16 del navegador", async ({
  page,
}) => {
  await abrir(page);
  const texto = "𝄞😀 ñ € [[id:x][desc]] fin\n";
  const ds = await page.evaluate(
    (t: string) => (globalThis as unknown as { pruebas: Pruebas }).pruebas.cliente.resaltar(t),
    texto,
  );
  const destino = ds.find((d) => d.clase === "org-link-path");
  expect(destino && texto.slice(destino.desde, destino.hasta)).toBe("id:x");
  for (let semilla = 1; semilla <= 15; semilla++) {
    const t = documentoSintetico(semilla).texto;
    const enNavegador = await page.evaluate(
      (x: string) => (globalThis as unknown as { pruebas: Pruebas }).pruebas.cliente.resaltar(x),
      t,
    );
    expect(enNavegador, `semilla ${String(semilla)}`).toEqual(resaltar(maeOrgNode, t));
  }
});

test("el formato a la vista del Worker es el de Node, en unidades UTF-16 del navegador", async ({
  page,
}) => {
  await abrir(page);
  const pedir = (t: string) =>
    page.evaluate(
      (x: string) => (globalThis as unknown as { pruebas: Pruebas }).pruebas.cliente.formato(x),
      t,
    );
  const texto = "𝄞 ñ *b* y\n";
  const [negrita] = await pedir(texto);
  expect(negrita?.ocultos.map((o) => texto.slice(o.desde, o.hasta))).toEqual(["*", "*"]);
  expect(negrita && texto.slice(negrita.desde, negrita.hasta)).toBe("*b*");
  for (let semilla = 1; semilla <= 15; semilla++) {
    const t = documentoSintetico(semilla).texto;
    expect(await pedir(t), `semilla ${String(semilla)}`).toEqual(formato(maeOrgNode, t));
  }
});

test("el navegador no carga un WASM de mae-org con la huella cambiada", async ({ page }) => {
  await abrir(page);
  const r = await page.evaluate(() =>
    (globalThis as unknown as { pruebas: Pruebas }).pruebas.cargarAlterado(),
  );
  expect(r).toBe("HuellaIncorrecta");
});

test("peticiones concurrentes: cada respuesta llega a su petición", async ({ page }) => {
  await abrir(page);
  const htmls = await page.evaluate(async () => {
    const { cliente } = (globalThis as unknown as { pruebas: Pruebas }).pruebas;
    const textos = Array.from({ length: 20 }, (_, i) => `* Encabezado ${String(i)}\n`);
    const rs = await Promise.all(textos.map((texto) => cliente.componer({ texto, enlaces: {} })));
    return rs.map((r) => r.html);
  });
  htmls.forEach((h, i) => {
    expect(h).toContain(`Encabezado ${String(i)}<`);
  });
});

test("un error dentro del Worker rechaza su promesa y el Worker sigue sirviendo", async ({
  page,
}) => {
  await abrir(page);
  const r = await page.evaluate(async () => {
    const { cliente } = (globalThis as unknown as { pruebas: Pruebas }).pruebas;
    // Una entrada que mae-org no puede leer: el texto no es una cadena.
    const malo = await cliente.componer({ texto: 5 as unknown as string, enlaces: {} }).then(
      () => "resuelta",
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );
    const bueno = await cliente.componer({ texto: "* Sigue\n", enlaces: {} });
    return { malo, bueno: bueno.html };
  });
  expect(r.malo).not.toBe("resuelta");
  expect(r.bueno).toContain("Sigue");
});

test("el Worker no carga un WASM servido con un byte cambiado, y no lo reintenta", async ({
  page,
}) => {
  let descargas = 0;
  await page.route(esElWasm, async (ruta) => {
    descargas++;
    const r = await ruta.fetch();
    const bytes = Buffer.from(await r.body());
    bytes[1000] = (bytes[1000] ?? 0) ^ 0xff;
    await ruta.fulfill({ response: r, body: bytes });
  });
  await abrir(page);
  const r = await page.evaluate(() =>
    (globalThis as unknown as { pruebas: Pruebas }).pruebas.cliente
      .componer({ texto: "* A\n", enlaces: {} })
      .then(
        () => "compuesto",
        (e: unknown) => (e instanceof Error ? e.message : String(e)),
      ),
  );
  expect(r).toContain("HuellaIncorrecta");
  // Una segunda petición falla igual sin volver a descargar: reintentar no arregla un fichero que no
  // es el fijado.
  const r2 = await page.evaluate(() =>
    (globalThis as unknown as { pruebas: Pruebas }).pruebas.cliente
      .componer({ texto: "* B\n", enlaces: {} })
      .then(
        () => "compuesto",
        (e: unknown) => (e instanceof Error ? e.message : String(e)),
      ),
  );
  expect(r2).toContain("HuellaIncorrecta");
  expect(descargas).toBe(1);
});

test("un fallo pasajero al descargar el WASM no deja el Worker roto", async ({ page }) => {
  let primera = true;
  await page.route(esElWasm, async (ruta) => {
    if (primera) {
      primera = false;
      await ruta.abort("failed");
    } else {
      await ruta.continue();
    }
  });
  await abrir(page);
  const r = await page.evaluate(async () => {
    const { cliente } = (globalThis as unknown as { pruebas: Pruebas }).pruebas;
    const a = await cliente.componer({ texto: "* A\n", enlaces: {} }).then(
      () => "compuesto",
      () => "rechazado",
    );
    const b = await cliente.componer({ texto: "* B\n", enlaces: {} });
    return { a, b: b.html };
  });
  expect(r.a).toBe("rechazado");
  expect(r.b).toContain("B");
});

test("resaltado por sección: el Worker de verdad va por sección y da lo mismo que en Node", async ({
  page,
}) => {
  await abrir(page);
  const texto = "intro *b*\n* Uno\ntexto *x* aquí\n** Dos\nmás\n";
  const despues = texto.replace("*x*", "*xyz*");
  const i = texto.indexOf("*x*") + 2;
  const [primero, segundo] = await page.evaluate(
    async ({ texto, despues, i }) => {
      const c = (globalThis as unknown as { pruebas: Pruebas }).pruebas.cliente;
      const a = await c.resaltarDocumento(texto, "prueba-seccion", null);
      const b = await c.resaltarDocumento(despues, "prueba-seccion", {
        desde: i,
        hasta: i,
        longitudAntes: texto.length,
      });
      await c.olvidar("prueba-seccion");
      return [a, b];
    },
    { texto, despues, i },
  );
  expect(primero?.completo).toBe(true);
  const enNode = new ResaltadoPorSeccion(maeOrgNode);
  enNode.resaltar(texto);
  expect(segundo).toEqual(
    enNode.resaltar(despues, { desde: i, hasta: i, longitudAntes: texto.length }),
  );
  expect(segundo?.completo).toBe(false);
});
