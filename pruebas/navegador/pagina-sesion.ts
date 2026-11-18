// SPDX-License-Identifier: GPL-3.0-or-later
// Página de pruebas de la barra de la sesión (src/editor/sesion.ts, montarSesion): la cabecera de
// verdad de indice.html o de editor.html, con estilos.css, y en lugar del SharedWorker un puerto que
// no contesta hasta que la prueba quiere. Así se mide la página antes de su primera respuesta.
import indiceHtml from "../../src/editor/indice.html?raw";
import editorHtml from "../../src/editor/editor.html?raw";
import type { Estado } from "../../src/editor/oidc";
import { ClienteSesion, montarSesion, type DeSesion } from "../../src/editor/sesion";

const HTML = { indice: indiceHtml, editor: editorHtml };

/** Lo que la prueba hace con la página montada. */
export interface PruebasSesion {
  /** Monta la cabecera de `pagina` y su barra de la sesión; el SharedWorker aún no ha contestado. */
  montar(pagina: keyof typeof HTML): void;
  /** La respuesta del SharedWorker: el estado de la sesión. */
  contestar(e: Estado): void;
  /** El estado de la conexión, como lo escribe la página (indice.ts y pagina.ts). */
  conexion(estado: string, detalle?: string): void;
}

let oyentes: ((e: MessageEvent) => void)[] = [];

const pruebasSesion: PruebasSesion = {
  montar(pagina) {
    const cabecera = new DOMParser()
      .parseFromString(HTML[pagina], "text/html")
      .querySelector("header");
    if (cabecera === null) throw new Error(`${pagina}.html no tiene <header>`);
    document.body.replaceChildren(document.adoptNode(cabecera));
    // Lo que la página pone antes de montar la barra (indice.ts, pagina.ts).
    const kb = document.getElementById("kb") ?? document.getElementById("nodo");
    if (kb) kb.textContent = pagina === "indice" ? "demo (editor-a)" : "demo / n01 (editor-a)";
    oyentes = [];
    montarSesion(
      cabecera,
      new ClienteSesion({
        postMessage: () => undefined,
        addEventListener: (_tipo, f) => oyentes.push(f),
      }),
      { conKbs: pagina === "indice" },
    );
  },
  contestar(estado) {
    const m: DeSesion = { t: "sesion/estado", estado };
    for (const f of oyentes) f(new MessageEvent("message", { data: m }));
  },
  conexion(estado, detalle) {
    const el = document.getElementById("estado") as HTMLElement;
    el.dataset["estado"] = estado;
    el.textContent = detalle ? `${estado}: ${detalle}` : estado;
  },
};

Object.assign(globalThis, { pruebasSesion });
document.body.dataset["listo"] = "1";
