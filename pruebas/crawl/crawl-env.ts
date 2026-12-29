// SPDX-License-Identifier: GPL-3.0-or-later
// Lo que el rastreo de lo servido (pruebas/crawl/) lee de su entorno: nada de la instancia va
// en el repositorio. Los secretos, de ficheros (nunca de una variable con el secreto ni de los
// argumentos de un proceso), y no salen de aquí.
//
// CRAWL_BASE_URL       la dirección de mae-web que se rastrea (https://…, sin ruta)
// CRAWL_KBS            las KB, un array JSON de ids (la cuenta de lector las lee todas); cada una va
//                      a su subdirectorio del volcado
// CRAWL_USER           una cuenta de lector (solo lee la KB; nunca la de una persona)
// CRAWL_PASSWORD_FILE  un fichero con su contraseña
// CRAWL_TOTP_FILE      un fichero con su semilla TOTP (base32)
// CRAWL_STATE_DIR      un directorio propio (0700): el último paso TOTP usado
// CRAWL_DUMP           un directorio propio (0700) y vacío: lo servido, <volcado>/<kb>/ para cada KB
// CRAWL_CHECKER        la orden de las comprobaciones, un array JSON (sin shell); se le añade el
//                        directorio del volcado de cada KB como último argumento, una vez por KB. Sale con 0 limpio, 1 con
//                        problemas, 2 si no pudo.
// CRAWL_SPKI_PINS      (opcional) las huellas SPKI de la instancia (playwright.crawl.config.ts)
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { parseCommand, parseKbs } from "../../src/crawl/crawl.ts";
import { base32ToHex, type LabConfig } from "../lab/lab-env.ts";

/** La de la sesión (LabConfig) sin su KB: aquí son varias, `kbs`. */
export interface CrawlConfig extends Omit<LabConfig, "kb"> {
  kbs: string[];
  /** La semilla TOTP como está en su fichero (base32): también se busca en el volcado. */
  totpBase32: string;
  dump: string;
  checker: string[];
}

function required(name: string): string {
  const v = process.env[name];
  if (v === undefined || v.trim() === "")
    throw new Error(`falta ${name} (ver pruebas/crawl/crawl-env.ts)`);
  return v.trim();
}

/** Un secreto de un fichero: la primera línea, sin espacios a los lados. */
function secretFrom(name: string): string {
  const v = readFileSync(required(name), "utf8").split("\n")[0]?.trim() ?? "";
  if (v === "") throw new Error(`${name}: el fichero está vacío`);
  return v;
}

/** Un directorio que existe y es solo del usuario. */
function ownDir(name: string): string {
  const d = required(name);
  if (!existsSync(d) || !statSync(d).isDirectory()) throw new Error(`${name}: no es un directorio`);
  if ((statSync(d).mode & 0o077) !== 0)
    throw new Error(`${name}: tiene que ser solo del usuario (0700)`);
  return d;
}

/** Las KB de CRAWL_KBS: con la variable en el mensaje si no valen. */
function kbs(): string[] {
  try {
    return parseKbs(process.env["CRAWL_KBS"]);
  } catch (e) {
    throw new Error(`CRAWL_KBS: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
}

export function readCrawlConfig(): CrawlConfig {
  const baseUrl = required("CRAWL_BASE_URL").replace(/\/+$/, "");
  const u = new URL(baseUrl);
  if (u.protocol !== "https:" || u.pathname !== "/")
    throw new Error("CRAWL_BASE_URL: https://…, sin ruta");
  const dump = ownDir("CRAWL_DUMP");
  if (readdirSync(dump).length > 0)
    throw new Error("CRAWL_DUMP: tiene que estar vacío (lo de otra vuelta se mezclaría)");
  const totpBase32 = secretFrom("CRAWL_TOTP_FILE");
  return {
    baseUrl,
    kbs: kbs(),
    user: required("CRAWL_USER"),
    password: secretFrom("CRAWL_PASSWORD_FILE"),
    totpSecretHex: base32ToHex(totpBase32),
    totpBase32,
    stateDir: ownDir("CRAWL_STATE_DIR"),
    dump,
    checker: parseCommand(process.env["CRAWL_CHECKER"]),
  };
}
