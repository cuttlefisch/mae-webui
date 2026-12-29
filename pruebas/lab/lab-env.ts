// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que la prueba contra una instancia (pruebas/lab/) lee de su entorno: nada de él va en el repositorio
// (ni la dirección, ni la KB, ni la cuenta). Los secretos se leen de ficheros (nunca de una variable con
// el secreto ni de los argumentos de un proceso), y no salen de aquí: ni a la terminal, ni a un
// registro, ni al mensaje de una aserción.
//
// LAB_BASE_URL       la dirección del servidor de mae-web en la instancia de pruebas (https://…, sin ruta)
// LAB_KB             el id de la KB de pruebas (firma; la cuenta de prueba es su editora tras vincular)
// LAB_USER           el usuario de la cuenta de prueba en el proveedor de identidad
// LAB_PASSWORD_FILE  un fichero con su contraseña
// LAB_TOTP_FILE      un fichero con su semilla TOTP (base32; 30 s, 6 cifras, SHA-1)
// LAB_STATE_DIR      un directorio propio (0700) donde queda, entre las dos fases, la copia cifrada de la
//                    clave de prueba, su frase y su huella
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

/**
 * Cuánto esperar (ms) para entrar con un paso TOTP que no se haya usado: authentik niega un código del
 * paso ya usado, y lo cuenta como intento fallido; unos pocos seguidos, y cierra la dirección entera
 * (pasó con dos fases seguidas en el mismo medio minuto). 0 si el de ahora está libre.
 */
export function esperaTotp(ahoraMs: number, ultimoPaso: number): number {
  return pasoTotp(ahoraMs) <= ultimoPaso ? (ultimoPaso + 1) * 30_000 - ahoraMs : 0;
}

/**
 * El código TOTP de un paso que no se ha usado (como codigoYPasoNuevos en desarrollo/authentik.ts): el
 * último usado queda en LAB_STATE_DIR, así que vale también entre una fase y la siguiente.
 */
export async function totpFresh(cfg: LabConfig): Promise<string> {
  const ruta = join(cfg.stateDir, "ultimo-paso-totp");
  const ultimo = existsSync(ruta) ? Number(readFileSync(ruta, "utf8")) || 0 : 0;
  const espera = esperaTotp(Date.now(), ultimo);
  // Medio segundo de más: el paso cambia en el borde, y el reloj del proveedor no es exactamente este.
  if (espera > 0) await new Promise((r) => setTimeout(r, espera + 500));
  const paso = pasoTotp();
  writeFileSync(ruta, String(paso), { mode: 0o600 });
  return codigoTotp(cfg.totpSecretHex, paso);
}
