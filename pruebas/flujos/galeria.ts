// SPDX-License-Identifier: GPL-3.0-or-later
// La galería de los flujos (ADR-0021): una página con la captura de cada paso de cada flujo en cada
// combinación (ancho, modo y navegador), lo que el paso esperaba y si cumplió las invariantes. Es para
// revisar a ojo antes de fusionar; lo que gatea son las pruebas.
//
//   node pruebas/flujos/galeria.ts [test-results/flujos]   → test-results/flujos/galeria.html
//
// Las rutas de las capturas son relativas a la página: se publica la carpeta entera.
import { readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { Entrada } from "./flujo.ts";

const dir = process.argv[2] ?? join("test-results", "flujos");
const escapar = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );

const entradas: Entrada[] = readFileSync(join(dir, "manifiesto.jsonl"), "utf8")
  .split("\n")
  .filter((l) => l.trim() !== "")
  .map((l) => JSON.parse(l) as Entrada);

const problemasEn = (e: Entrada): string[] => [
  ...e.consola,
  ...(e.sinInvariantes === undefined
    ? [
        ...e.problemas.pisan.map((p) => `se pisan: ${p}`),
        ...(e.problemas.desborde > 0
          ? [
              `desborde de lado: ${String(e.problemas.desborde)} px (${e.problemas.desbordan.join(", ")})`,
            ]
          : []),
        ...e.problemas.noPulsables.map((p) => `tapado: ${p}`),
        ...e.problemas.sinNombre.map((p) => `sin nombre: ${p}`),
        ...(e.problemas.h1 !== 1 ? [`h1: ${String(e.problemas.h1)}`] : []),
        ...(e.problemas.focoOculto !== null ? [`foco oculto: ${e.problemas.focoOculto}`] : []),
        ...e.problemas.cortados.map((p) => `fuera de la ventana: ${p}`),
      ]
    : [`sin invariantes: ${e.sinInvariantes}`]),
];

// Por flujo y paso; dentro, una fila por navegador y columnas por ancho y modo.
const porFlujo = new Map<string, Entrada[]>();
for (const e of entradas) porFlujo.set(e.flujo, [...(porFlujo.get(e.flujo) ?? []), e]);
const combinacion = (e: Entrada) => `${String(e.combinacion.ancho)} px · ${e.combinacion.modo}`;

const secciones = [...porFlujo.entries()]
  .sort(([a], [b]) => a.localeCompare(b, "es", { numeric: true }))
  .map(([flujo, es]) => {
    const pasos = [...new Set(es.map((e) => e.paso))].sort((a, b) => a - b);
    const cuerpo = pasos
      .map((n) => {
        const delPaso = es.filter((e) => e.paso === n);
        const nombre = delPaso[0]?.nombrePaso ?? "";
        const figuras = delPaso
          .sort((a, b) =>
            `${a.navegador}${String(9999 - a.combinacion.ancho)}${a.combinacion.modo}`.localeCompare(
              `${b.navegador}${String(9999 - b.combinacion.ancho)}${b.combinacion.modo}`,
            ),
          )
          .map((e) => {
            const p = problemasEn(e);
            return (
              `<figure class="${p.length ? "mal" : "bien"}"><a href="${escapar(relative(dir, e.captura))}">` +
              `<img loading="lazy" src="${escapar(relative(dir, e.captura))}" alt="${escapar(`${flujo} paso ${String(n)}, ${e.navegador}, ${combinacion(e)}`)}"></a>` +
              `<figcaption>${escapar(`${e.navegador} · ${combinacion(e)}`)}` +
              (p.length ? `<ul>${p.map((x) => `<li>${escapar(x)}</li>`).join("")}</ul>` : "") +
              `</figcaption></figure>`
            );
          })
          .join("");
        return `<h3>${escapar(`${String(n)}. ${nombre}`)}</h3><div class="fila">${figuras}</div>`;
      })
      .join("");
    const mal = es.filter((e) => problemasEn(e).length > 0).length;
    return `<section><h2>${escapar(`${flujo} — ${es[0]?.titulo ?? ""}`)} <small>${String(es.length)} capturas, ${String(mal)} con problemas</small></h2>${cuerpo}</section>`;
  })
  .join("");

const pagina = `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Galería de los flujos</title>
<style>
:root { color-scheme: light dark; --fondo: #fff; --texto: #1d1d1f; --apagado: #666; --mal: #b3261e; --borde: #ddd; }
@media (prefers-color-scheme: dark) { :root { --fondo: #1e1e1e; --texto: #eee; --apagado: #aaa; --mal: #f2b8b5; --borde: #444; } }
body { margin: 0; padding: 1rem; font-family: system-ui, sans-serif; background: var(--fondo); color: var(--texto); }
h2 small { color: var(--apagado); font-weight: 400; font-size: 0.8rem; }
.fila { display: flex; gap: 0.75rem; overflow-x: auto; padding-bottom: 0.5rem; }
figure { margin: 0; flex: 0 0 auto; width: 16rem; border: 1px solid var(--borde); border-radius: 6px; padding: 0.4rem; }
figure.mal { border-color: var(--mal); }
figure img { width: 100%; height: auto; display: block; }
figcaption { font-size: 0.8rem; color: var(--apagado); margin-top: 0.3rem; }
figcaption ul { color: var(--mal); margin: 0.2rem 0 0; padding-left: 1rem; }
</style></head><body><h1>Galería de los flujos</h1>
<p>${String(entradas.length)} capturas. Cada paso de cada flujo, por navegador, ancho y modo (ADR-0021).</p>
${secciones}</body></html>
`;
writeFileSync(join(dir, "galeria.html"), pagina);
console.log(`galería: ${join(dir, "galeria.html")} (${String(entradas.length)} capturas)`);
