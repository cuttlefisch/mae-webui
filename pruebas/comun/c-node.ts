// SPDX-License-Identifier: GPL-3.0-or-later
// El transporte C del SharedWorker (src/editor/transporte-c.ts) desde las pruebas de Node, contra el
// demonio de verdad, por la pasarela de C (desarrollo/pasarela-c.ts) como lo hace el navegador por el
// servidor de Vite: con el Origin de las páginas de Vite (el que admite el demonio), y tokens de las
// identidades del entorno. Lo que cambia respecto del navegador es solo quién pone Origin (aquí, la
// prueba) y de dónde sale el token (aquí, `mae-daemon token mint` sin pasar por Vite).
import { request } from "node:http";
import WebSocket from "ws";
import type { Editor } from "../../desarrollo/entorno.ts";
import { origenVite, token } from "../../desarrollo/ws.ts";
import {
  conexionC,
  type ConexionC,
  type FuenteDeToken,
  type PedirHttp,
  ticketsConToken,
  urlTicket,
} from "../../src/editor/transporte-c.ts";

/** Un POST con el Origin de `origen`, como lo manda el navegador (fetch de Node no deja ponerlo igual). */
export function pedirCon(origen: string): PedirHttp {
  return (url, init) =>
    new Promise((bien, mal) => {
      const r = request(
        url,
        {
          method: init.method,
          headers: { ...init.headers, Origin: origen, "Content-Length": "0" },
          agent: false,
        },
        (res) => {
          const trozos: Buffer[] = [];
          res.on("data", (t: Buffer) => trozos.push(t));
          res.on("end", () => {
            const cuerpo = Buffer.concat(trozos).toString("utf8");
            bien({ status: res.statusCode ?? 0, text: () => Promise.resolve(cuerpo) });
          });
          res.on("error", mal);
        },
      );
      r.on("error", mal);
      r.end();
    });
}

/** Una fuente de tokens del entorno para `editor` (15 min, como la de Vite). */
export function fuenteDe(editor: Editor, ttl = "15m"): FuenteDeToken {
  return { token: () => token(editor, ttl) };
}

export interface OpcionesCNode {
  /** El puerto de la pasarela. */
  puerto: number;
  fuente: FuenteDeToken;
  /** El Origin (por omisión, el de las páginas de Vite). */
  origen?: string;
  /** Cada WebSocket que se abre (para cortarlo en las pruebas). */
  alAbrir?: (ws: WebSocket) => void;
  /** La KB y el editor de la consulta (la etiqueta de los cortes de la pasarela). */
  consulta?: string;
}

/** Una conexión de C por la pasarela, como la abre el SharedWorker. */
export function conectarPorC(op: OpcionesCNode): Promise<ConexionC> {
  const origen = op.origen ?? origenVite();
  const url = `ws://127.0.0.1:${String(op.puerto)}/mae/ws${op.consulta ?? ""}`;
  return conexionC({
    url,
    // La de /ws/ticket, de la de /ws (como conector.ts): urlTicket pide la URL ws:.
    tickets: ticketsConToken(op.fuente, urlTicket(url), pedirCon(origen)),
    crearWebSocket: (url, protocolos) => {
      const ws = new WebSocket(url, protocolos, { origin: origen, perMessageDeflate: false });
      op.alAbrir?.(ws);
      return ws;
    },
  });
}
