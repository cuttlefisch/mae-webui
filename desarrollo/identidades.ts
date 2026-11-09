// SPDX-License-Identifier: GPL-3.0-or-later
// Genera las identidades desechables del entorno de desarrollo (los editores y el lector), las que
// falten, en .cache/entorno/identidades/: clave (0600), certificado, huella y la lista
// autorizadas.txt que el demonio autoriza al arrancar. Nunca van al repositorio ni salen de la máquina.
//
// autorizadas.txt se escribe entera de golpe y solo si cambia: un demonio que la lee al arrancar
// (otra ejecución a la vez) nunca la ve a medias. Las identidades que ya hay no se tocan, y
// `scripts/entorno.sh` corre esto con un cerrojo: dos ejecuciones a la vez nunca generan la misma.
//
// La generación es una función (generarIdentidades): las pruebas la llaman en el mismo proceso, sin
// lanzar otro (con la máquina cargada, lanzar Node varias veces por prueba pasaba del plazo).
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crearIdentidad } from "../src/demonio/identidad.ts";
import { DIR_ENTORNO, DIR_IDENTIDADES, DIR_PUBLICO, IDENTIDADES } from "./entorno.ts";

export interface DirectoriosIdentidades {
  entorno: string;
  identidades: string;
  publico: string;
  /**
   * Cerrar a 0700 también el directorio del entorno aunque ya existiera abierto. Solo el del
   * entorno por omisión (dentro de la copia de trabajo): uno que se pasa de fuera puede ser cualquier
   * directorio, y no se le cambian los permisos.
   */
  cerrarEntorno: boolean;
}

/** Genera las identidades que falten y la lista autorizada; devuelve las nuevas. */
export function generarIdentidades(d: DirectoriosIdentidades): string[] {
  mkdirSync(d.identidades, { recursive: true, mode: 0o700 });
  if (d.cerrarEntorno) chmodSync(d.entorno, 0o700);
  // Cerrado aunque ya existiera abierto (lo creara quien lo creara).
  chmodSync(d.identidades, 0o700);
  mkdirSync(d.publico, { recursive: true });
  const nuevas: string[] = [];
  const lineas: string[] = [];
  for (const editor of IDENTIDADES) {
    const base = join(d.identidades, editor);
    // La clave es lo último y entra de golpe (rename): si algo se corta antes, no hay .key y la
    // próxima vez se genera entera.
    if (!existsSync(`${base}.key`)) {
      const i = crearIdentidad(editor);
      writeFileSync(`${base}.crt`, i.certificado);
      writeFileSync(`${base}.huella`, `${i.huella}\n`);
      writeFileSync(`${base}.linea`, `${i.linea}\n`);
      writeFileSync(`${base}.key.nueva`, i.clave, { mode: 0o600 });
      renameSync(`${base}.key.nueva`, `${base}.key`);
      nuevas.push(`${editor} ${i.huella}`);
    }
    lineas.push(readFileSync(`${base}.linea`, "utf8").trim());
  }
  const autorizadas = join(d.identidades, "autorizadas.txt");
  const texto = `${lineas.join("\n")}\n`;
  if (!existsSync(autorizadas) || readFileSync(autorizadas, "utf8") !== texto) {
    writeFileSync(`${autorizadas}.nueva`, texto);
    renameSync(`${autorizadas}.nueva`, autorizadas);
  }
  return nuevas;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const n of generarIdentidades({
    entorno: DIR_ENTORNO,
    identidades: DIR_IDENTIDADES,
    publico: DIR_PUBLICO,
    cerrarEntorno: process.env["MAE_WEB_DIR_ENTORNO"] === undefined,
  })) {
    console.log(`identidad nueva: ${n}`);
  }
}
