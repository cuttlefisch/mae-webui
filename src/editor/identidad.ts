// SPDX-License-Identifier: GPL-3.0-or-later
// De dónde saca el SharedWorker los tokens (ADR-0004, enmienda del 2026-11-15): de la configuración
// con la que se sirve o se construye la aplicación, nunca de la URL.
//
// - «oidc»: la sesión OIDC de verdad (oidc.ts), con el emisor, el client_id y la audiencia del
//   demonio. Se pone con MAE_WEB_OIDC_EMISOR, MAE_WEB_OIDC_CLIENTE y MAE_WEB_OIDC_AUDIENCIA al
//   arrancar Vite o al construir (vite.config.ts la lee con `desdeEntorno` y la deja en
//   __MAE_WEB_IDENTIDAD__).
// - «desarrollo»: los tokens del servidor de Vite de desarrollo (transporte-c.ts,
//   fuenteDeTokenDesarrollo), para las pruebas y el entorno sin authentik. Solo al servir: una
//   construcción sin «oidc» no se hace (vite.config.ts), y el código lo vuelve a mirar.

export type ConfiguracionIdentidad =
  | { tipo: "desarrollo" }
  | {
      tipo: "oidc";
      emisor: string;
      cliente: string;
      audienciaDemonio: string;
      /** La ruta de la vuelta en el origen de la página (vuelta.html). */
      vuelta: string;
    };

/** La ruta de vuelta.html, servida por Vite. */
export const RUTA_VUELTA = "/src/editor/vuelta.html";

/**
 * La configuración, de las variables de entorno: «oidc» si están las tres, «desarrollo» si no hay
 * ninguna. Con solo algunas, un error (una configuración a medias no cae en la de desarrollo).
 */
export function desdeEntorno(env: Record<string, string | undefined>): ConfiguracionIdentidad {
  const emisor = env["MAE_WEB_OIDC_EMISOR"];
  const cliente = env["MAE_WEB_OIDC_CLIENTE"];
  const audiencia = env["MAE_WEB_OIDC_AUDIENCIA"];
  const puestas = [emisor, cliente, audiencia].filter((v) => v !== undefined && v !== "");
  if (puestas.length === 0) return { tipo: "desarrollo" };
  if (!emisor || !cliente || !audiencia) {
    throw new Error(
      "OIDC a medias: hacen falta MAE_WEB_OIDC_EMISOR, MAE_WEB_OIDC_CLIENTE y MAE_WEB_OIDC_AUDIENCIA",
    );
  }
  return { tipo: "oidc", emisor, cliente, audienciaDemonio: audiencia, vuelta: RUTA_VUELTA };
}

/**
 * La configuración que llegó al código (`valor`: __MAE_WEB_IDENTIDAD__), comprobada. En una
 * construcción para producción (`produccion`), solo «oidc».
 */
export function leerIdentidad(valor: unknown, produccion: boolean): ConfiguracionIdentidad {
  const o = valor as Record<string, unknown> | null | undefined;
  let c: ConfiguracionIdentidad;
  if (o?.["tipo"] === "oidc") {
    const { emisor, cliente, audienciaDemonio, vuelta } = o;
    if (
      typeof emisor !== "string" ||
      typeof cliente !== "string" ||
      typeof audienciaDemonio !== "string" ||
      typeof vuelta !== "string" ||
      !vuelta.startsWith("/")
    ) {
      throw new Error("la configuración OIDC no está completa");
    }
    c = { tipo: "oidc", emisor, cliente, audienciaDemonio, vuelta };
  } else if (o?.["tipo"] === "desarrollo") {
    c = { tipo: "desarrollo" };
  } else {
    throw new Error("falta la configuración de la identidad (__MAE_WEB_IDENTIDAD__)");
  }
  if (produccion && c.tipo !== "oidc") {
    throw new Error("una construcción para producción solo entra con OIDC");
  }
  return c;
}

declare const __MAE_WEB_IDENTIDAD__: unknown;

/** La configuración de esta aplicación (la de vite.config.ts). */
export function identidad(): ConfiguracionIdentidad {
  return leerIdentidad(__MAE_WEB_IDENTIDAD__, import.meta.env.PROD);
}
