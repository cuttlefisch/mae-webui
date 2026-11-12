// SPDX-License-Identifier: GPL-3.0-or-later
// La vuelta de la prueba de la siembra: lo que exporta MAE (`kb export`) de la KB sembrada con los
// vectores de org-literal-v1 tiene que ser, fichero a fichero y byte a byte, N(F) de cada vector, y
// nada más. Lo llama scripts/entorno.sh pruebas con MAE_WEB_SIEMBRA_ORG=1. Lo que la prueba cambió con
// el editor se compara con lo que dice `cambios` (ruta → texto esperado), no con N(F).
//
//   node desarrollo/comparar-exportado.ts <directorio exportado> [cambios.json]
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { rutaDeVector } from "./repo-org-literal.ts";

/** Lo que no cuadra entre lo exportado en `dir` y N(F) de cada vector (vacío si todo cuadra). */
export function compararExportado(
  dir: string,
  vectores: readonly { nombre: string; n: string }[],
  cambios: Readonly<Record<string, string>> = {},
): string[] {
  const esperados = new Map(vectores.map((v, i) => [rutaDeVector(i), v]));
  const vistos: string[] = [];
  const recorrer = (d: string) => {
    for (const f of readdirSync(d)) {
      const r = join(d, f);
      if (statSync(r).isDirectory()) recorrer(r);
      else vistos.push(relative(dir, r));
    }
  };
  recorrer(dir);
  const problemas: string[] = [];
  for (const r of vistos) if (!esperados.has(r)) problemas.push(`de más: ${r}`);
  for (const [r, v] of esperados) {
    if (!vistos.includes(r)) {
      problemas.push(`falta: ${r} (${v.nombre})`);
      continue;
    }
    const cambiado = Object.hasOwn(cambios, r) ? cambios[r] : undefined;
    if (!readFileSync(join(dir, r)).equals(Buffer.from(cambiado ?? v.n, "utf-8")))
      problemas.push(
        `distinto de ${cambiado === undefined ? "N(F)" : "lo cambiado"}: ${r} (${v.nombre})`,
      );
  }
  return problemas;
}

if (process.argv[1]?.endsWith("comparar-exportado.ts")) {
  const dir = process.argv[2];
  if (!dir) throw new Error("uso: node desarrollo/comparar-exportado.ts <directorio exportado>");
  const { vectores } = JSON.parse(
    readFileSync(new URL("../pruebas/datos/org-literal-v1.json", import.meta.url), "utf-8"),
  ) as { vectores: { nombre: string; n: string }[] };
  const fichero = process.argv[3];
  const cambios = fichero
    ? (JSON.parse(readFileSync(fichero, "utf-8")) as Record<string, string>)
    : {};
  for (const r of Object.keys(cambios))
    if (!/^vectores\/v\d{2}\.org$/.test(r))
      throw new Error(`cambios.json: ruta que no es de un vector: ${r}`);
  const problemas = compararExportado(dir, vectores, cambios);
  if (problemas.length) {
    console.error(`siembra: la exportación no es N(F):\n  ${problemas.join("\n  ")}`);
    process.exit(1);
  }
  const n = Object.keys(cambios).length;
  console.log(
    `siembra: ${String(vectores.length)} ficheros exportados, cada uno igual a N(F)` +
      (n ? ` (${String(n)} con lo que cambió el editor)` : ""),
  );
}
