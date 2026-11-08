// SPDX-License-Identifier: GPL-3.0-or-later
// Genera las identidades desechables de los editores del entorno de desarrollo, si faltan, en
// .cache/entorno/identidades/: clave (0600), certificado, huella y la lista autorizadas.txt que el
// demonio autoriza al arrancar. Nunca van al repositorio ni salen de la máquina.
//
// Puede correr dos veces a la vez (dos `scripts/entorno.sh pruebas` en la misma copia): generar va
// con un cerrojo, y autorizadas.txt se escribe entera de golpe y solo si cambia, para que un demonio
// que la lee al arrancar nunca la vea a medias.
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { crearIdentidad } from "../src/demonio/identidad.ts";
import { DIR_IDENTIDADES, DIR_PUBLICO, EDITORES } from "./entorno.ts";

mkdirSync(DIR_IDENTIDADES, { recursive: true, mode: 0o700 });
chmodSync(DIR_IDENTIDADES, 0o700);
mkdirSync(DIR_PUBLICO, { recursive: true });

/** Otra generación a la vez: se espera a que acabe. Un cerrojo de más de un minuto es de una cortada. */
const cerrojo = join(DIR_IDENTIDADES, ".generando");

function edad(fichero: string): number | undefined {
  try {
    return Date.now() - statSync(fichero).mtimeMs;
  } catch {
    return undefined;
  }
}

function tomarCerrojo(): void {
  const fin = Date.now() + 60_000;
  for (;;) {
    try {
      closeSync(openSync(cerrojo, "wx"));
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const ms = edad(cerrojo);
    if (ms === undefined) continue;
    if (ms > 60_000) {
      rmSync(cerrojo, { force: true });
      continue;
    }
    if (Date.now() > fin) throw new Error(`otra generación de identidades no acaba: ${cerrojo}`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
}

tomarCerrojo();
const lineas: string[] = [];
try {
  generar();
} finally {
  rmSync(cerrojo, { force: true });
}

function generar(): void {
  for (const editor of EDITORES) {
    const base = join(DIR_IDENTIDADES, editor);
    // La clave es lo último y entra de golpe (rename): si algo se corta antes, no hay .key y la
    // próxima vez se genera entera.
    if (!existsSync(`${base}.key`)) {
      const i = crearIdentidad(editor);
      writeFileSync(`${base}.crt`, i.certificado);
      writeFileSync(`${base}.huella`, `${i.huella}\n`);
      writeFileSync(`${base}.linea`, `${i.linea}\n`);
      writeFileSync(`${base}.key.nueva`, i.clave, { mode: 0o600 });
      renameSync(`${base}.key.nueva`, `${base}.key`);
      console.log(`identidad nueva: ${editor} ${i.huella}`);
    }
    lineas.push(readFileSync(`${base}.linea`, "utf8").trim());
  }
  const autorizadas = join(DIR_IDENTIDADES, "autorizadas.txt");
  const texto = `${lineas.join("\n")}\n`;
  if (!existsSync(autorizadas) || readFileSync(autorizadas, "utf8") !== texto) {
    writeFileSync(`${autorizadas}.nueva`, texto);
    renameSync(`${autorizadas}.nueva`, autorizadas);
  }
}
