// SPDX-License-Identifier: GPL-3.0-or-later
// Página de pruebas de la barra de la sesión (src/editor/sesion.ts, montarSesion): la cabecera de
// verdad de la carcasa (app.html), con sus hojas de estilo, y en lugar del SharedWorker un puerto que no
// contesta hasta que la prueba quiere. Así se mide la página antes de su primera respuesta. Con
// ?pagina=clave, la de la página de la clave (clave.html, con las suyas): allí la barra va en la
// cabecera misma, como la monta clave-pagina.ts.
import appHtml from "../../src/editor/app.html?raw";
import claveHtml from "../../src/editor/clave.html?raw";
import { ponerEstilosDe } from "./estilos-app";
import type { Estado } from "../../src/editor/oidc";
import { ClienteSesion, montarSesion, type DeSesion } from "../../src/editor/sesion";
import { textoDeConexion } from "../../src/editor/estado-conexion";

/** Lo que la prueba hace con la página montada. */
export interface PruebasSesion {
  /** Monta la cabecera de la carcasa y su barra de la sesión; el SharedWorker aún no ha contestado. */
  montar(): void;
  /** La respuesta del SharedWorker: el estado de la sesión. */
  contestar(e: Estado): void;
  /** El estado de la conexión, como lo escribe la carcasa (app.ts). */
  conexion(estado: string, detalle?: string): void;
  /** Lo que la barra dijo a la carcasa, en orden: la sesión terminó o volvió, u otra persona. */
  dicho: string[];
}

let oyentes: ((e: MessageEvent) => void)[] = [];
/** Si es la cabecera de la página de la clave (?pagina=clave) y no la de la carcasa. */
const enLaClave = new URLSearchParams(location.search).get("pagina") === "clave";

const pruebasSesion: PruebasSesion = {
  dicho: [],
  montar() {
    const cabecera = new DOMParser()
      .parseFromString(enLaClave ? claveHtml : appHtml, "text/html")
      .querySelector(enLaClave ? "header#cabecera-clave" : "header#cabecera");
    if (cabecera === null) throw new Error("la página no tiene su <header>");
    document.body.replaceChildren(document.adoptNode(cabecera));
    // Lo que la carcasa pone antes de montar la barra (app.ts).
    if (!enLaClave) (document.getElementById("ruta-kb") as HTMLElement).textContent = "demo";
    oyentes = [];
    montarSesion(
      document.getElementById(enLaClave ? "cabecera-clave" : "zona-sesion") as HTMLElement,
      new ClienteSesion({
        postMessage: () => undefined,
        addEventListener: (_tipo, f) => oyentes.push(f),
      }),
      {
        conKbs: !enLaClave,
        onEnded: (ended) => pruebasSesion.dicho.push(ended ? "terminó" : "dentro"),
        onOtherPerson: () => pruebasSesion.dicho.push("otra persona"),
      },
    );
  },
  contestar(estado) {
    const m: DeSesion = { t: "sesion/estado", estado };
    for (const f of oyentes) f(new MessageEvent("message", { data: m }));
  },
  conexion(estado, detalle) {
    const el = document.getElementById("estado") as HTMLElement;
    el.dataset["estado"] = estado;
    el.textContent = textoDeConexion(estado, detalle);
  },
};

Object.assign(globalThis, { pruebasSesion });
// Las hojas de estilo de su página, todas cargadas, antes de que la prueba mida nada.
await ponerEstilosDe(enLaClave ? claveHtml : appHtml);
document.body.dataset["listo"] = "1";
