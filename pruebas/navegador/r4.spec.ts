// SPDX-License-Identifier: GPL-3.0-or-later
// La vista previa (Worker de mae-org en el navegador) y la página (composición en el servidor,
// aquí mae-org en Node) dan el mismo HTML para las mismas entradas.
import { expect, test } from "@playwright/test";
import { componer, type EntradaComposicion } from "../../src/mae-org/componer";
import { documentoSintetico } from "../comun/sinteticos";
import { abrir, maeOrgNode, type Pruebas } from "./comun";

test("vista previa y página dan el mismo HTML en 30 documentos sintéticos", async ({ page }) => {
  await abrir(page);
  for (let semilla = 1; semilla <= 30; semilla++) {
    const entrada = documentoSintetico(semilla);
    const navegador = await page.evaluate(
      (e: EntradaComposicion) =>
        (globalThis as unknown as { pruebas: Pruebas }).pruebas.cliente.componer(e),
      entrada,
    );
    expect(navegador, `semilla ${String(semilla)}`).toEqual(componer(maeOrgNode, entrada));
  }
});

test("con imágenes (adjuntos del nodo), vista previa y página dan el mismo HTML", async ({
  page,
}) => {
  await abrir(page);
  const sha = (c: string) => c.repeat(64);
  const entrada: EntradaComposicion = {
    texto:
      "* Con imágenes\nUna [[attachment:foto.png]], un plano [[attachment:plano.svg]], " +
      "una que no está [[attachment:no-esta.png]], un PDF [[attachment:informe.pdf]] y " +
      "[[attachment:foto.png][la foto, como enlace]].\n",
    enlaces: {},
    adjuntos: {
      kb: "kb-r4",
      lista: [
        { name: "foto.png", sha256: sha("a"), media_type: "image/png" },
        { name: "plano.svg", sha256: sha("b"), media_type: "image/svg+xml" },
        { name: "informe.pdf", sha256: sha("c"), media_type: "application/pdf" },
      ],
    },
  };
  const navegador = await page.evaluate(
    (e: EntradaComposicion) =>
      (globalThis as unknown as { pruebas: Pruebas }).pruebas.cliente.componer(e),
    entrada,
  );
  const node = componer(maeOrgNode, entrada);
  expect(navegador).toEqual(node);
  // Y lleva de verdad las imágenes (si no, la igualdad no probaría nada de ellas).
  expect(node.html).toContain(`<img src="/_/kb/kb-r4/blobs/${sha("a")}" alt="foto.png">`);
  expect(node.html).toContain('data-state="missing"');
});

const BORRADAS: [string, string][] = [
  ["5f0c2a9e-8d1b-4c3e-9a7f-2b6d4e8c1a03", "Backup procedure"],
  ["__proto__", "P"],
  ["viva", "no: está en enlaces"],
];

test("con páginas en la papelera (kb/query.titles, deleted), vista previa y página dan el mismo HTML", async ({
  page,
}) => {
  await abrir(page);
  const entrada: EntradaComposicion = {
    texto:
      "Una borrada [[id:5f0c2a9e-8d1b-4c3e-9a7f-2b6d4e8c1a03]], otra con su texto " +
      "[[id:__proto__][la del prototipo]], una viva [[id:viva]] y una que no está [[id:nada]].\n",
    enlaces: { viva: { href: "/kb/k/viva", title: "Viva" } },
    borradas: Object.fromEntries(BORRADAS),
  };
  // El mapa se hace en la página, como lo hace el editor (borradasDeTitulos: Object.fromEntries), y
  // llega al Worker por structuredClone: «__proto__» como identificador tiene que llegar como una
  // página más. (Pasado como argumento de evaluate, el serializador de Playwright lo perdería antes
  // de llegar a la página.)
  const navegador = await page.evaluate(
    ([e, pares]: [Omit<EntradaComposicion, "borradas">, [string, string][]]) =>
      (globalThis as unknown as { pruebas: Pruebas }).pruebas.cliente.componer({
        ...e,
        borradas: Object.fromEntries(pares),
      }),
    [{ texto: entrada.texto, enlaces: entrada.enlaces }, BORRADAS] as [
      Omit<EntradaComposicion, "borradas">,
      [string, string][],
    ],
  );
  const node = componer(maeOrgNode, entrada);
  expect(navegador).toEqual(node);
  expect(node.html).toContain(
    '<span class="org-unresolved" data-state="deleted">Backup procedure</span>',
  );
  expect(node.html).toContain(
    '<span class="org-unresolved" data-state="deleted">la del prototipo</span>',
  );
  expect(node.html).toContain('href="/kb/k/viva"');
});
