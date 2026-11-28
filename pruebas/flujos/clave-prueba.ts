// SPDX-License-Identifier: GPL-3.0-or-later
// Una clave de MAE de verdad para los flujos que firman (ADR-0021): la crea mae-crypto (el mismo módulo
// que el navegador, vendor/mae-crypto) en Node, y da su huella (para darla de alta como editora antes de
// arrancar el demonio) y su copia cifrada con una frase (el fichero que una persona guardó al crearla, y
// que abre en el editor). La clave no sale de aquí: se olvida al sellarla.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { RAIZ } from "../../desarrollo/entorno.ts";

export interface ClavePrueba {
  huella: string;
  /** La copia (sobre v1 de mae-crypto), como la descarga la página de la clave. */
  copia: string;
  /** El fichero de la copia, con el nombre que le da la página (clave-mae-<etiqueta>.json). */
  fichero: string;
  frase: string;
}

/**
 * Una clave nueva y su copia cifrada con `frase` (al menos 12 caracteres, como pide mae-crypto). El
 * cargador, el de vendor/ por su ruta: el nombre «mae-crypto» lo resuelven Vite y TypeScript (a sus
 * tipos), no Playwright.
 */
export async function clavePrueba(frase: string, etiqueta = "mae-web"): Promise<ClavePrueba> {
  const cargador = pathToFileURL(join(RAIZ, "vendor/mae-crypto/mae-crypto.mjs")).href;
  const { instantiate } = (await import(cargador)) as typeof import("mae-crypto");
  const cripto = instantiate(readFileSync(join(RAIZ, "vendor/mae-crypto/mae_crypto_wasm.wasm")));
  try {
    const info = cripto.generate();
    const copia = cripto.backupSeal({ key: info.key, passphrase: frase });
    cripto.forget(info.key);
    // En la carpeta de los resultados de las pruebas (no en /tmp): se borra con ellos.
    const base = join(RAIZ, "test-results", "claves");
    mkdirSync(base, { recursive: true });
    const dir = mkdtempSync(join(base, "clave-"));
    const fichero = join(dir, `clave-mae-${etiqueta}.json`);
    writeFileSync(fichero, copia, { mode: 0o600 });
    return { huella: info.fingerprint, copia, fichero, frase };
  } finally {
    cripto.dispose();
  }
}

/** Un fichero cualquiera en la carpeta de las claves de prueba (un .asc, otro JSON…): su ruta. */
export function ficheroPrueba(nombre: string, texto: string): string {
  const base = join(RAIZ, "test-results", "claves");
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "fichero-"));
  const ruta = join(dir, nombre);
  writeFileSync(ruta, texto, { mode: 0o600 });
  return ruta;
}
