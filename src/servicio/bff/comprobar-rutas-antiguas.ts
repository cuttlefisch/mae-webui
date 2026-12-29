// SPDX-License-Identifier: GPL-3.0-or-later
// Comprueba un mapa de rutas antiguas (MAE_WEB_RUTAS_ANTIGUAS, rutas-antiguas.ts) antes de ponerlo: que
// tenga la forma (la misma lectura que al arrancar), que todo vaya a la KB del repositorio de
// publicación, y que cada id esté en ese repositorio (el :ID: de una página o de un apartado de sus
// ficheros org). Sin red ni token: el repositorio es lo que siembra la KB.
//
//   node src/servicio/bff/comprobar-rutas-antiguas.ts --kb <kb-id> <mapa.json> <carpeta del repositorio>
//
// Sale con 0 si todo cuadra; 1 si algo no (lo dice, con las primeras rutas); 2 si no se puede comprobar.
// Solo escribe rutas e ids: nada más del repositorio.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  MAPA_MAX_BYTES,
  MapaInvalido,
  comprobarMapa,
  idsDeOrg,
  leerMapaAntiguas,
} from "./rutas-antiguas.ts";

/** Cuántas rutas se enseñan de cada problema. */
const ENSENAR = 20;

/** Los ficheros .org bajo `raiz`, sin entrar en las carpetas ocultas (.git). */
function ficherosOrg(raiz: string): string[] {
  const out: string[] = [];
  const pendientes = [raiz];
  for (let d = pendientes.pop(); d !== undefined; d = pendientes.pop())
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const ruta = join(d, e.name);
      if (e.isDirectory()) pendientes.push(ruta);
      else if (e.isFile() && e.name.endsWith(".org")) out.push(ruta);
    }
  return out;
}

function principal(args: readonly string[]): number {
  const i = args.indexOf("--kb");
  const kb = i >= 0 ? args[i + 1] : undefined;
  const resto = args.filter((_, k) => i < 0 || (k !== i && k !== i + 1));
  if (kb === undefined || resto.length !== 2) {
    console.error(
      "uso: comprobar-rutas-antiguas.ts --kb <kb-id> <mapa.json> <carpeta del repositorio>",
    );
    return 2;
  }
  const [rutaMapa = "", carpeta = ""] = resto;
  if (statSync(rutaMapa).size > MAPA_MAX_BYTES) {
    console.error(`el mapa pasa de ${String(MAPA_MAX_BYTES)} bytes`);
    return 1;
  }
  let mapa;
  try {
    mapa = leerMapaAntiguas(
      new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(rutaMapa)),
    );
  } catch (e) {
    if (!(e instanceof MapaInvalido)) throw e;
    console.error(`el mapa no tiene la forma (${String(e.problemas.length)} problema(s)):`);
    for (const p of e.problemas.slice(0, ENSENAR)) console.error(`  ${p}`);
    return 1;
  }
  const ficheros = ficherosOrg(carpeta);
  if (ficheros.length === 0) {
    console.error("la carpeta no tiene ficheros .org: ¿es el repositorio de publicación?");
    return 2;
  }
  const ids = new Set(ficheros.flatMap((f) => idsDeOrg(readFileSync(f, "utf8"))));
  const c = comprobarMapa(mapa, kb, ids);
  for (const [nombre, lista] of [
    ["de otra KB", c.otraKb],
    ["con un id que no está en el repositorio", c.sinId],
  ] as const) {
    if (lista.length === 0) continue;
    console.error(`${String(lista.length)} ruta(s) ${nombre}:`);
    for (const [ruta, valor] of lista.slice(0, ENSENAR))
      console.error(`  ${JSON.stringify(ruta)} → ${JSON.stringify(valor)}`);
  }
  if (c.otraKb.length > 0 || c.sinId.length > 0) return 1;
  console.log(
    `${String(mapa.rutas.size)} ruta(s); todas a ${kb}, y cada id está en el repositorio (${String(ids.size)} ids en ${String(ficheros.length)} ficheros)`,
  );
  return 0;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  try {
    process.exitCode = principal(process.argv.slice(2));
  } catch (e) {
    console.error(`no se puede comprobar: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 2;
  }
}

export { principal };
