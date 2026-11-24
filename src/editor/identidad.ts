// SPDX-License-Identifier: GPL-3.0-or-later
// De dónde saca el SharedWorker los tokens (ADR-0004, enmienda del 2026-11-15): de la configuración
// con la que se sirve o se construye la aplicación, nunca de la URL.
//
// - «servidor»: la sesión del servidor (ADR-0005, enmienda del 2026-11-21): el servidor es el cliente
//   OIDC y guarda los tokens; el editor, servido por él en su mismo origen, solo lleva su cookie
//   (sesion-servidor.ts) y pide los tickets de /ws al servidor. Se pone con MAE_WEB_IDENTIDAD=servidor.
// - «desarrollo»: los tokens del servidor de Vite de desarrollo (transporte-c.ts,
//   fuenteDeTokenDesarrollo), para las pruebas y el entorno sin authentik. Solo al servir: una
//   construcción sin «servidor» no se hace (vite.config.ts), y el código lo vuelve a mirar.
//
// El editor ya no tiene un OIDC propio en el navegador: MAE_WEB_OIDC_EMISOR, MAE_WEB_OIDC_CLIENTE y
// MAE_WEB_OIDC_AUDIENCIA son un error, no una configuración que caiga en otra.

export type ConfiguracionIdentidad = { tipo: "desarrollo" } | { tipo: "servidor" };

/** Las variables del OIDC que tuvo el editor en el navegador: ya no valen. */
const VARIABLES_OIDC = ["MAE_WEB_OIDC_EMISOR", "MAE_WEB_OIDC_CLIENTE", "MAE_WEB_OIDC_AUDIENCIA"];

/**
 * La configuración, de las variables de entorno: «servidor» con MAE_WEB_IDENTIDAD=servidor,
 * «desarrollo» sin ella. Con otro valor, o con alguna de MAE_WEB_OIDC_*, un error.
 */
export function desdeEntorno(env: Record<string, string | undefined>): ConfiguracionIdentidad {
  const puestas = VARIABLES_OIDC.filter((k) => env[k] !== undefined && env[k] !== "");
  if (puestas.length > 0) {
    throw new Error(
      `el editor ya no tiene OIDC propio (${puestas.join(", ")}): usa MAE_WEB_IDENTIDAD=servidor`,
    );
  }
  const tipo = env["MAE_WEB_IDENTIDAD"];
  if (tipo === undefined || tipo === "") return { tipo: "desarrollo" };
  if (tipo !== "servidor") throw new Error(`MAE_WEB_IDENTIDAD no conocida: ${tipo}`);
  return { tipo: "servidor" };
}

/**
 * La configuración que llegó al código (`valor`: __MAE_WEB_IDENTIDAD__), comprobada. En una
 * construcción para producción (`produccion`), solo «servidor».
 */
export function leerIdentidad(valor: unknown, produccion: boolean): ConfiguracionIdentidad {
  const o = valor as Record<string, unknown> | null | undefined;
  let c: ConfiguracionIdentidad;
  if (o?.["tipo"] === "servidor") {
    c = { tipo: "servidor" };
  } else if (o?.["tipo"] === "desarrollo") {
    c = { tipo: "desarrollo" };
  } else {
    throw new Error("falta la configuración de la identidad (__MAE_WEB_IDENTIDAD__)");
  }
  // En producción, solo la sesión del servidor: nunca los tokens de desarrollo (el navegador no tiene
  // nunca un token; el servidor sirve el editor).
  if (produccion && c.tipo !== "servidor") {
    throw new Error(
      `una construcción para producción solo entra con la sesión del servidor, no con «${c.tipo}»`,
    );
  }
  return c;
}

declare const __MAE_WEB_IDENTIDAD__: unknown;

/** La configuración de esta aplicación (la de vite.config.ts). */
export function identidad(): ConfiguracionIdentidad {
  return leerIdentidad(__MAE_WEB_IDENTIDAD__, import.meta.env.PROD);
}
