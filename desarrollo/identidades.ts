// SPDX-License-Identifier: GPL-3.0-or-later
// Genera las identidades desechables de los editores del entorno de desarrollo, si faltan, en
// .cache/entorno/identidades/: clave (0600), certificado, huella y la lista autorizadas.txt que el
// demonio autoriza al arrancar. Nunca van al repositorio ni salen de la máquina.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crearIdentidad } from "../src/demonio/identidad.ts";
import { DIR_IDENTIDADES, DIR_PUBLICO, EDITORES } from "./entorno.ts";

mkdirSync(DIR_IDENTIDADES, { recursive: true, mode: 0o700 });
chmodSync(DIR_IDENTIDADES, 0o700);
mkdirSync(DIR_PUBLICO, { recursive: true });

const lineas: string[] = [];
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
writeFileSync(join(DIR_IDENTIDADES, "autorizadas.txt"), `${lineas.join("\n")}\n`);
