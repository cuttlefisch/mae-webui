// SPDX-License-Identifier: GPL-3.0-or-later
// Las rutas del editor en el servidor de Vite (ADR-0020), como en el servidor (src/servicio/bff/
// estaticos.ts, paginaDelEditor): /_/editor/<kb>/clave da la página de la clave y las demás rutas
// del editor, la carcasa. Lo que no es una ruta del editor sigue su camino.
import type { Plugin } from "vite";
import { paginaDelEditor } from "../src/servicio/bff/estaticos.ts";

export function rutasEditor(): Plugin {
  return {
    name: "mae-web-rutas-editor",
    configureServer(servidor) {
      servidor.middlewares.use((req, _res, siguiente) => {
        const url = req.url ?? "";
        const q = url.indexOf("?");
        const pagina = paginaDelEditor(q === -1 ? url : url.slice(0, q));
        if (pagina !== null) req.url = `${pagina}${q === -1 ? "" : url.slice(q)}`;
        siguiente();
      });
    },
  };
}
