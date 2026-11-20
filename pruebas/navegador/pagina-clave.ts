// SPDX-License-Identifier: GPL-3.0-or-later
// Página de pruebas de la página de la clave (src/editor/clave.html y clave-vista.ts): su <main> de
// verdad, con estilos.css, el WASM de mae-crypto de verdad (cargado con su huella) y, en lugar del
// SharedWorker, un vinculador que pide el reto y presenta la prueba en /__falso/identity/* (la prueba
// lo contesta con el demonio de mentira de pruebas/comun/vinculacion-falsa.ts) y dice como suyos el
// emisor y el sujeto de la sesión de la prueba. Con ?cripto-rota, forget y dispose fallan (olvidar
// tiene que decirlo igual).
import claveHtml from "../../src/editor/clave.html?raw";
import wasmUrl from "../../vendor/mae-crypto/mae_crypto_wasm.wasm?url";
import { cargarMaeCrypto } from "../../src/mae-crypto/cargar";
import { ClaveEnMemoria, type Vinculador } from "../../src/editor/clave";
import { montarClave } from "../../src/editor/clave-vista";
import { leerReto, leerVinculacion, pedirIdentidad } from "../../src/editor/sesion";
import { AUDIENCIA, SESION } from "./clave-comun";

const TOKEN = "token-de-la-pagina-de-pruebas";

const main = new DOMParser().parseFromString(claveHtml, "text/html").querySelector("main");
if (main === null) throw new Error("clave.html no tiene <main>");
document.body.replaceChildren(document.adoptNode(main));

const vinculador: Vinculador = {
  async reto(huella, senal) {
    const r = leerReto(
      await pedirIdentidad(
        new URL("/__falso/identity/challenge", location.href).href,
        TOKEN,
        { fingerprint: huella },
        undefined,
        { senal },
      ),
    );
    return { ...r, ...SESION };
  },
  async vincular(cuerpo, senal) {
    return leerVinculacion(
      await pedirIdentidad(
        new URL("/__falso/identity/bind", location.href).href,
        TOKEN,
        { ...cuerpo },
        undefined,
        { senal },
      ),
    );
  },
};

const bytes = fetch(wasmUrl).then((r) => r.arrayBuffer());
const rota = new URLSearchParams(location.search).has("cripto-rota");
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
}, AUDIENCIA);
// ?sin-sesion: la página sin sesión (la barra de la sesión diría «fuera»).
montarClave(document, clave, { vinculador }).sesion(
  !new URLSearchParams(location.search).has("sin-sesion"),
);
document.body.dataset["listo"] = "1";
