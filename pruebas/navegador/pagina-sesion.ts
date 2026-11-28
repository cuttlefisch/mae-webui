// SPDX-License-Identifier: GPL-3.0-or-later
// Página de pruebas de la barra de la sesión (src/editor/sesion.ts, montarSesion): la cabecera de
// verdad de la carcasa (app.html), con estilos.css, y en lugar del SharedWorker un puerto que no
// contesta hasta que la prueba quiere. Así se mide la página antes de su primera respuesta.
import appHtml from "../../src/editor/app.html?raw";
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
}

let oyentes: ((e: MessageEvent) => void)[] = [];

const pruebasSesion: PruebasSesion = {
  montar() {
    const cabecera = new DOMParser()
      .parseFromString(appHtml, "text/html")
      .querySelector("header#cabecera");
    if (cabecera === null) throw new Error("app.html no tiene <header id=cabecera>");
    document.body.replaceChildren(document.adoptNode(cabecera));
    // Lo que la carcasa pone antes de montar la barra (app.ts).
    (document.getElementById("ruta-kb") as HTMLElement).textContent = "demo";
    oyentes = [];
    montarSesion(
      document.getElementById("zona-sesion") as HTMLElement,
      new ClienteSesion({
        postMessage: () => undefined,
        addEventListener: (_tipo, f) => oyentes.push(f),
      }),
      { conKbs: true },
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
document.body.dataset["listo"] = "1";
