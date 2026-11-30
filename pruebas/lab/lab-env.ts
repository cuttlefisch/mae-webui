// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que la prueba del laboratorio (pruebas/lab/) lee de su entorno: nada de él va en el repositorio
// (ni la dirección, ni la KB, ni la cuenta). Los secretos se leen de ficheros (nunca de una variable con
// el secreto ni de los argumentos de un proceso), y no salen de aquí: ni a la terminal, ni a un
// registro, ni al mensaje de una aserción.
//
// LAB_BASE_URL       la dirección del servidor de mae-web en el laboratorio (https://…, sin ruta)
// LAB_KB             el id de la KB de pruebas (firma; la cuenta de prueba es su editora tras vincular)
// LAB_USER           el usuario de la cuenta de prueba en el proveedor de identidad
// LAB_PASSWORD_FILE  un fichero con su contraseña
// LAB_TOTP_FILE      un fichero con su semilla TOTP (base32; 30 s, 6 cifras, SHA-1)
// LAB_STATE_DIR      un directorio propio (0700) donde queda, entre las dos fases, la copia cifrada de la
//                    clave de prueba, su frase y su huella
import { readFileSync, statSync } from "node:fs";
import { codigoTotp, pasoTotp } from "../../desarrollo/authentik.ts";

export interface LabConfig {
  baseUrl: string;
  kb: string;
  user: string;
  password: string;
  totpSecretHex: string;
  stateDir: string;
}

function required(name: string): string {
  const v = process.env[name];
  if (v === undefined || v.trim() === "")
    throw new Error(`falta ${name} (ver pruebas/lab/lab-env.ts)`);
  return v.trim();
}

/** Un secreto de un fichero: la primera línea, sin espacios a los lados. */
function secretFrom(name: string): string {
  const path = required(name);
  const v = readFileSync(path, "utf8").split("\n")[0]?.trim() ?? "";
  if (v === "") throw new Error(`${name}: el fichero está vacío`);
  return v;
}

/** RFC 4648 base32 (mayúsculas o minúsculas, sin relleno o con él) a hex. */
export function base32ToHex(b32: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = b32.toUpperCase().replace(/=+$/, "").replace(/\s+/g, "");
  let bits = "";
  for (const c of clean) {
    const i = alphabet.indexOf(c);
    if (i === -1) throw new Error("la semilla TOTP no es base32");
    bits += i.toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes).toString("hex");
}

export function readLabConfig(): LabConfig {
  const baseUrl = required("LAB_BASE_URL").replace(/\/+$/, "");
  const u = new URL(baseUrl);
  if (u.protocol !== "https:" || u.pathname !== "/") {
    throw new Error("LAB_BASE_URL: https://…, sin ruta");
  }
  const stateDir = required("LAB_STATE_DIR");
  const mode = statSync(stateDir).mode & 0o777;
  if ((mode & 0o077) !== 0) throw new Error("LAB_STATE_DIR: tiene que ser solo del usuario (0700)");
  return {
    baseUrl,
    kb: required("LAB_KB"),
    user: required("LAB_USER"),
    password: secretFrom("LAB_PASSWORD_FILE"),
    totpSecretHex: base32ToHex(secretFrom("LAB_TOTP_FILE")),
    stateDir,
  };
}

/** El código TOTP de ahora para la semilla en hex. */
export function totpNow(secretHex: string): string {
  return codigoTotp(secretHex, pasoTotp());
}
