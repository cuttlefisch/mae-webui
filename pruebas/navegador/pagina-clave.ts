// SPDX-License-Identifier: GPL-3.0-or-later
// Página de pruebas de la página de la clave (src/editor/clave.html y clave-vista.ts; ADR-0017, enmienda
// del 2026-12-04): su <main> de verdad, con las hojas de estilo de clave.html, el WASM de mae-crypto de verdad (cargado con
// su huella) y, en lugar del SharedWorker:
// - un vinculador que pide el reto y presenta la prueba en /__falso/identity/* (la prueba lo contesta
//   con el demonio de mentira de pruebas/comun/vinculacion-falsa.ts) y dice como suyos el emisor, el
//   sujeto y la audiencia de la sesión de la prueba (como el SharedWorker los de /_/yo);
// - un dispositivo en la memoria de esta página (window.__claves: lo que la página manda guardar, tal
//   cual: la clave envuelta), que cuenta las reconexiones pedidas (window.__reconexiones) y dice a la
//   vista las huellas guardadas, como el SharedWorker. La prueba dice el acceso a la KB
//   (window.__cuenta) y ve si se volvió (window.__volvio).
// En la consulta: ?sin-sesion (la barra de la sesión diría «fuera»); ?cripto-rota (forget y dispose
// fallan: olvidar tiene que decirlo igual); ?reto-colgado (el reto no contesta nunca, salvo al
// cancelarlo); ?guardar-falla (el dispositivo no guarda); ?sin-vincular (la sesión dice
// identity_not_bound); ?vinculada=<huella> (la sesión dice esa vinculada); ?auto (crearla sola,
// auto-key.ts), con el cerrojo de Web Locks del navegador salvo con ?sin-cerrojo, y la comprobación
// de la página que dice que sí salvo con ?auto-denegada. Con ?sustituir, «Sustituir mi clave»: la
// clave de la cuenta y quitarla, en /__falso/identity/binding y /__falso/identity/unbind (las contesta
// la prueba), como lo haría el SharedWorker.
import claveHtml from "../../src/editor/clave.html?raw";
import { ponerEstilosDe } from "./estilos-app";
import wasmUrl from "../../vendor/mae-crypto/mae_crypto_wasm.wasm?url";
import { cargarMaeCrypto } from "../../src/mae-crypto/cargar";
import { ClaveEnMemoria, type Vinculador } from "../../src/editor/clave";
import type { ClaveEnvuelta } from "../../src/editor/clave-dispositivo";
import { type EstadoDeLaCuenta, montarClave } from "../../src/editor/clave-vista";
import type { Alta } from "../../src/editor/oidc";
import {
  leerDesvinculacion,
  leerMiVinculacion,
  leerReto,
  leerVinculacion,
  pedirIdentidad,
} from "../../src/editor/sesion";
import { AUDIENCIA, SESION } from "./clave-comun";

const main = new DOMParser().parseFromString(claveHtml, "text/html").querySelector("main");
if (main === null) throw new Error("clave.html no tiene <main>");
document.body.replaceChildren(document.adoptNode(main));
const q = new URLSearchParams(location.search);

const vinculador: Vinculador = {
  async reto(huella, senal) {
    if (q.has("reto-colgado")) {
      return new Promise((_, mal) => {
        senal?.addEventListener("abort", () => {
          mal(senal.reason instanceof Error ? senal.reason : new Error("abortado"));
        });
      });
    }
    const r = leerReto(
      await pedirIdentidad(
        new URL("/__falso/identity/challenge", location.href).href,
        { fingerprint: huella },
        undefined,
        { senal },
      ),
    );
    return { ...r, ...SESION, aud: AUDIENCIA };
  },
  async vincular(cuerpo, senal) {
    return leerVinculacion(
      await pedirIdentidad(
        new URL("/__falso/identity/bind", location.href).href,
        { ...cuerpo },
        undefined,
        { senal },
      ),
    );
  },
};

const bytes = fetch(wasmUrl).then((r) => r.arrayBuffer());
const rota = q.has("cripto-rota");
const clave = new ClaveEnMemoria(async () => {
  const c = await cargarMaeCrypto(await bytes);
  if (!rota) return c;
  return new Proxy(c, {
    get(t, k) {
      if (k === "forget" || k === "dispose") {
        return () => {
          throw new Error("forget y dispose fallan en esta prueba");
        };
      }
      const v = Reflect.get(t, k) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  });
});

const claves = new Map<string, ClaveEnvuelta>();
const prueba = { __claves: claves, __reconexiones: 0, __volvio: 0 };
Object.assign(globalThis, prueba);
const contar = (k: "__reconexiones" | "__volvio") => {
  const g = globalThis as unknown as Record<string, number>;
  g[k] = (g[k] ?? 0) + 1;
};
/** Como el SharedWorker: lo que cambia en el dispositivo se dice después, por el puerto. */
const decirHuellas = () => {
  setTimeout(() => {
    vista.cuenta({ huellas: [...claves.keys()].sort() });
  }, 0);
};
const vista = montarClave(document, clave, {
  vinculador,
  kb: "kb-pruebas",
  dispositivo: {
    guardar(c) {
      if (q.has("guardar-falla")) return Promise.reject(new Error("sin espacio"));
      claves.set(c.huella, c);
      decirHuellas();
      return Promise.resolve();
    },
    leer(h) {
      const c = claves.get(h);
      return c === undefined ? Promise.reject(new Error("no está")) : Promise.resolve(c);
    },
    borrar(h) {
      claves.delete(h);
      decirHuellas();
      return Promise.resolve();
    },
    reconectar() {
      contar("__reconexiones");
    },
  },
  volver() {
    contar("__volvio");
  },
  ...(q.has("auto") ? { auto: () => Promise.resolve(!q.has("auto-denegada")) } : {}),
  cerrojo: q.has("sin-cerrojo") ? undefined : navigator.locks,
  ...(q.has("sustituir")
    ? {
        sustituidor: {
          async miVinculacion(senal?: AbortSignal) {
            return leerMiVinculacion(
              await pedirIdentidad(
                new URL("/__falso/identity/binding", location.href).href,
                {},
                undefined,
                { senal },
              ),
            );
          },
          async desvincular(huella: string, senal?: AbortSignal) {
            return leerDesvinculacion(
              await pedirIdentidad(
                new URL("/__falso/identity/unbind", location.href).href,
                { fingerprint: huella },
                undefined,
                { senal },
              ),
              huella,
            );
          },
        },
      }
    : {}),
});
const vinculada = q.get("vinculada");
vista.cuenta({
  huellas: [],
  ...(vinculada === null ? {} : { vinculada }),
  ...(q.has("sin-vincular") ? { acceso: "sin-vincular" as const } : {}),
});
Object.assign(globalThis, {
  __cuenta: (e: EstadoDeLaCuenta) => {
    vista.cuenta(e);
  },
  __alta: (a: Alta) => {
    vista.alta(a);
  },
  __reconexion: (r: "si" | "no" | "algo-abierto") => {
    vista.reconexion(r);
  },
});
vista.sesion(!q.has("sin-sesion"));
// Lo que diría /_/yo de la espera del alta (?espera=<min>&contacto=<buzón>).
const espera = q.get("espera");
const contacto = q.get("contacto");
vista.alta({
  ...(espera === null ? {} : { esperaMin: Number(espera) }),
  ...(contacto === null ? {} : { contacto }),
});
// Las hojas de estilo de clave.html, todas cargadas, antes de que la prueba mida nada.
await ponerEstilosDe(claveHtml);
document.body.dataset["listo"] = "1";
