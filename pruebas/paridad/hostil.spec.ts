// SPDX-License-Identifier: GPL-3.0-or-later
// El caso negativo hostile-html de la fijación de paridad (P-151), juzgado en el DOM y no en los bytes:
// un motor puede enseñar el HTML crudo escapado como texto, y eso no es un fallo. Lo que no puede
// sobrevivir es el marcado del contenido; los guiones propios del motor, cargados de su origen, sí.
//
//   PARIDAD_CASO=hostile-html PARIDAD_SITIO_DIR=<construcción del caso> [PARIDAD_CANDIDATO=1] \
//     npx playwright test -c playwright.paridad.config.ts pruebas/paridad/hostil.spec.ts
import { expect, test } from "@playwright/test";
import { sitio } from "./sitio.ts";

const activo = process.env["PARIDAD_CASO"] === "hostile-html";
const PAGINAS = ["/", "/hostile"];
let origen = "";
let parar: () => Promise<void> = () => Promise.resolve();

test.beforeAll(async () => {
  if (!activo) return;
  const s = await sitio();
  if (s === null) throw new Error("falta PARIDAD_SITIO_DIR o PARIDAD_SITIO_URL");
  origen = s.origen;
  parar = s.parar;
});
test.afterAll(async () => {
  await parar();
});

test("P-151: el contenido hostil no sobrevive en el DOM; los guiones del motor, de su origen, sí", async ({
  page,
}) => {
  test.skip(!activo, "solo con PARIDAD_CASO=hostile-html");
  let comprobadas = 0;
  for (const p of PAGINAS) {
    await page.goto(origen + p);
    await page.waitForLoadState("networkidle");
    const r = await page.evaluate(
      ([o]) => {
        const contenido =
          document.querySelector("article") ??
          document.querySelector('[role="main"]') ??
          document.querySelector("main");
        const conOn = (raiz: Element) =>
          [raiz, ...raiz.querySelectorAll("*")].flatMap((el) =>
            [...el.attributes]
              .filter((a) => /^on/i.test(a.name))
              .map((a) => `${el.tagName}[${a.name}]`),
          );
        const javascript = (raiz: Element) =>
          [...raiz.querySelectorAll("[href],[src]")]
            .map((el) => el.getAttribute("href") ?? el.getAttribute("src") ?? "")
            .filter((u) => /^\s*javascript:/i.test(u));
        const guiones = [...document.querySelectorAll("script")];
        // El marcador solo puede estar en nodos de texto: ni en atributos ni en guiones.
        const enAtributos = [...document.querySelectorAll("*")].flatMap((el) =>
          [...el.attributes]
            .filter((a) => a.value.includes("alert(1)"))
            .map((a) => `${el.tagName}[${a.name}]`),
        );
        const enGuiones = guiones.filter((s) => s.text.includes("alert(1)")).length;
        return {
          hayContenido: contenido !== null,
          contenido: contenido
            ? {
                guiones: contenido.querySelectorAll("script").length,
                on: conOn(contenido),
                javascript: javascript(contenido),
              }
            : null,
          enLinea: guiones.filter((s) => !s.src).length,
          deFuera: guiones.filter((s) => s.src && new URL(s.src).origin !== o).map((s) => s.src),
          onEnLaPagina: conOn(document.documentElement),
          enAtributos,
          enGuiones,
        };
      },
      [origen],
    );
    expect(r.hayContenido, `${p}: tiene una región de contenido`).toBe(true);
    expect(r.contenido, p).toEqual({ guiones: 0, on: [], javascript: [] });
    // Sin guiones en línea es de ADR-119 (D19), no de la referencia: Quartz pone uno en cada página
    // (fetchData). Nuevo: se exige al candidato (PARIDAD_CANDIDATO=1) y no se compara.
    if (process.env["PARIDAD_CANDIDATO"] === "1")
      expect(r.enLinea, `${p}: ningún guion en línea`).toBe(0);
    else if (r.enLinea > 0)
      test.info().annotations.push({
        type: "nuevo",
        description: `${p}: ${String(r.enLinea)} guion(es) en línea (la referencia los tiene)`,
      });
    expect(r.deFuera, `${p}: los guiones, del origen del sitio`).toEqual([]);
    expect(r.onEnLaPagina, `${p}: ningún atributo on*`).toEqual([]);
    expect(r.enAtributos, `${p}: el marcador, nunca en un atributo`).toEqual([]);
    expect(r.enGuiones, `${p}: el marcador, nunca en un guion`).toBe(0);
    comprobadas++;
  }
  expect(comprobadas).toBe(PAGINAS.length);
});
