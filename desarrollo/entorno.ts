// SPDX-License-Identifier: GPL-3.0-or-later
// Lo común de las herramientas del entorno de desarrollo: dónde viven las identidades
// desechables y cómo se abre una sesión con el demonio como uno de los editores. Todo en
// .cache/entorno/, fuera del repositorio.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ConexionDemonio } from "../src/demonio/conexion.ts";
import { huella } from "../src/demonio/identidad.ts";

export const RAIZ = fileURLToPath(new URL("..", import.meta.url));
/** Otro con MAE_WEB_DIR_ENTORNO (lo usan las pruebas de desarrollo/identidades.ts). */
export const DIR_ENTORNO = process.env["MAE_WEB_DIR_ENTORNO"] ?? join(RAIZ, ".cache", "entorno");
export const DIR_IDENTIDADES = join(DIR_ENTORNO, "identidades");
/**
 * Donde el demonio deja su clave pública. Otro con MAE_WEB_DIR_PUBLICO: el del demonio de usar y tirar
 * de las pruebas (scripts/entorno.sh pruebas), con las mismas identidades.
 */
export const DIR_PUBLICO = process.env["MAE_WEB_DIR_PUBLICO"] ?? join(DIR_ENTORNO, "publico");
/** El certificado del escucha WebSocket del demonio y su clave (desarrollo/tls-ws.ts). */
export const DIR_TLS_WS = join(DIR_ENTORNO, "tls-ws");

/**
 * Los editores del entorno: una identidad desechable por editor (ADR-0004, enmienda). editor-a es el
 * propietario de la KB de prueba, editor-b es editor y editor-c está autorizado en el demonio pero no
 * es miembro (para las pruebas de acceso).
 */
export const EDITORES = ["editor-a", "editor-b", "editor-c"] as const;
export type Editor = (typeof EDITORES)[number];

/**
 * Todas las identidades del entorno: los editores y el lector, el principal de solo lectura del
 * almacén de lectura (docs/arquitectura.org): miembro =viewer=, así una credencial suya filtrada
 * no escribe. El puente (desarrollo/puente.ts) solo admite editores.
 */
export const IDENTIDADES = [...EDITORES, "lector"] as const;
export type Identidad = (typeof IDENTIDADES)[number];

/** La KB sembrada. Otra con MAE_WEB_KB_DEMO (la usan los mutantes de la siembra). */
export const KB_DEMO = process.env["MAE_WEB_KB_DEMO"] ?? "demo";

export function puertoDemonio(): number {
  return Number(process.env["MAE_WEB_PUERTO_DEMONIO"] ?? "9473");
}

/** El puerto del puente de desarrollo. */
export function puertoPuente(): number {
  return Number(process.env["MAE_WEB_PUERTO_PUENTE"] ?? "9474");
}

/**
 * El puerto local del escucha HTTPS del demonio, el de /ws y /ws/ticket (el transporte C). No el 9474
 * de omisión de MAE, que es el del puente.
 */
export function puertoWs(): number {
  return Number(process.env["MAE_WEB_PUERTO_WS"] ?? "9475");
}

/** El puerto del servidor de Vite (el mismo que en vite.config.ts): sus páginas usan el puente. */
export function puertoVite(): number {
  return Number(process.env["MAE_WEB_PUERTO"] ?? "5179");
}

/** La huella de una línea de clave pública de MAE ("mae-ed25519 <base64 de 32 bytes> [etiqueta]"). */
export function huellaDeLinea(linea: string): string {
  const [algoritmo, clave] = linea.trim().split(/\s+/);
  if (algoritmo !== "mae-ed25519" || clave === undefined || !/^[A-Za-z0-9+/]{43}=$/.test(clave)) {
    throw new Error("no es una línea mae-ed25519 con una clave de 32 bytes");
  }
  return huella(Buffer.from(clave, "base64"));
}

/** La huella del demonio, de la clave pública que deja al arrancar (desarrollo/demonio/arrancar.sh). */
export function huellaDemonio(): string {
  return huellaDeLinea(readFileSync(join(DIR_PUBLICO, "demonio.pub"), "utf8"));
}

export function huellaEditor(identidad: Identidad): string {
  return readFileSync(join(DIR_IDENTIDADES, `${identidad}.huella`), "utf8").trim();
}

export function abrirComo(identidad: Identidad): Promise<ConexionDemonio> {
  return ConexionDemonio.abrir({
    host: "127.0.0.1",
    puerto: puertoDemonio(),
    clave: readFileSync(join(DIR_IDENTIDADES, `${identidad}.key`), "utf8"),
    certificado: readFileSync(join(DIR_IDENTIDADES, `${identidad}.crt`), "utf8"),
    huellaDemonio: huellaDemonio(),
  });
}
