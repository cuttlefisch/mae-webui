// SPDX-License-Identifier: GPL-3.0-or-later
// /ws a mano, por el mismo camino que la app: un ticket del servidor con la sesión de la página (POST
// /_/ws/ticket) y el WebSocket de /ws, desde la página del editor. Para mandar lo que la app no manda
// (una edición sin firma: la app firma en toda KB que se edita). El ticket no sale de la página; de
// vuelta solo llega lo que contesta el demonio. Lo usan pruebas/lab/sin-firma.spec.ts (contra una
// instancia de pruebas) y pruebas/navegador/entorno/oidc-sin-firma.spec.ts (contra el demonio del entorno).
import { createHash } from "node:crypto";
import type { Page } from "@playwright/test";
import * as Y from "yjs";
import { aBase64, deBase64 } from "../../src/comun/base64.ts";

/** Lo que el demonio dice de una edición sin firma (content_verify.rs de MAE, accept_unsigned). */
export const NEGATIVA_SIN_FIRMA =
  /^unsigned content op for KB '.+' node '.+' rejected: this daemon requires signed content ops \(ADR-036 require-signed\)$/;

export interface Respuesta {
  result?: unknown;
  error?: { code?: unknown; message?: unknown; data?: unknown };
}

/**
 * En la página: abre /ws con un ticket del servidor, se une a la KB y deja en `window` una función
 * para pedir. Nada de esto sale de la página salvo lo que devuelve cada petición, y, con `coleccion`,
 * el estado de la colección que da kb/join (para la época del miembro: idClienteKb).
 */
export async function abrirWs(page: Page, kb: string, coleccion = false): Promise<string | null> {
  return page.evaluate(
    async ([kb, coleccion]) => {
      const r = await fetch("/_/ws/ticket", {
        method: "POST",
        headers: { "X-Mae-Web": "1" },
        cache: "no-store",
        credentials: "same-origin",
        redirect: "error",
      });
      if (r.status !== 200) throw new Error(`ticket: ${String(r.status)}`);
      const { ticket } = (await r.json()) as { ticket: string };
      const u = new URL("/ws", location.href);
      u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
      const s = new WebSocket(u, ["mae.v1", `mae.ticket.${ticket}`]);
      const esperando = new Map<number, (m: unknown) => void>();
      let siguiente = 1;
      const hola = new Promise<void>((ok, mal) => {
        s.addEventListener("message", (e) => {
          const m = JSON.parse(String(e.data)) as Record<string, unknown>;
          if (m["method"] === "session/hello") ok();
          const id = m["id"];
          if (typeof id === "number" && !("method" in m)) esperando.get(id)?.(m);
        });
        s.addEventListener("close", (e) => {
          mal(new Error(`cerrado: ${String(e.code)}`));
        });
      });
      const pedir = (method: string, params: unknown) =>
        new Promise<unknown>((ok, mal) => {
          const id = siguiente++;
          const plazo = setTimeout(() => {
            mal(new Error(`${method}: sin respuesta`));
          }, 20_000);
          esperando.set(id, (m) => {
            clearTimeout(plazo);
            ok(m);
          });
          s.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
        });
      await hola;
      let despues: string | null = null;
      let estadoColeccion: string | null = null;
      for (let i = 0; i < 50; i++) {
        const m = (await pedir("kb/join", {
          kb_id: kb,
          paged: true,
          ...(despues === null ? {} : { after: despues }),
        })) as {
          result?: { next_after?: string | null; collection_state?: unknown };
          error?: unknown;
        };
        if (m.error !== undefined) throw new Error(`kb/join: ${JSON.stringify(m.error)}`);
        const c = m.result?.collection_state;
        if (typeof c === "string") estadoColeccion = c;
        despues = m.result?.next_after ?? null;
        if (despues === null) break;
      }
      (window as unknown as { __pedir: typeof pedir }).__pedir = pedir;
      return coleccion ? estadoColeccion : null;
    },
    [kb, coleccion] as const,
  );
}

/** Una petición por el /ws que abrió abrirWs. */
export const pedirWs = (page: Page, method: string, params: unknown): Promise<Respuesta> =>
  page.evaluate(
    ([method, params]) =>
      (window as unknown as { __pedir: (m: string, p: unknown) => Promise<unknown> }).__pedir(
        method,
        params,
      ) as Promise<Respuesta>,
    [method, params] as const,
  );

/** El estado del nodo en el demonio (kb/node_fetch), en base64. */
export async function estadoNodo(page: Page, kb: string, nodo: string): Promise<string> {
  const r = await pedirWs(page, "kb/node_fetch", { kb_id: kb, node_id: nodo });
  const s = (r.result as { state?: unknown } | undefined)?.state;
  if (typeof s !== "string")
    throw new Error(`kb/node_fetch sin estado: ${JSON.stringify(r.error)}`);
  return s;
}

export const hashEstado = (b64: string): string =>
  createHash("sha256").update(deBase64(b64)).digest("hex");

/** El cuerpo de un estado de nodo. */
export function cuerpoDe(b64: string): string {
  const d = new Y.Doc();
  Y.applyUpdate(d, deBase64(b64));
  const c = d.getMap("node").get("body");
  return c instanceof Y.Text ? c.toJSON() : "";
}

/**
 * Una actualización, sin firma, que añade `marca` al final del cuerpo de `estado`. Con `idCliente` (el
 * de la sesión: idClienteKb), es la que mandaría el editor salvo la firma; sin él, un id al azar, que
 * el demonio puede negar por otra razón (epoch_fenced).
 */
export function anadirAlCuerpo(estado: string, marca: string, idCliente?: number): string {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, deBase64(estado));
  // Después de aplicar el estado: si ya trae cambios de ese id (los del editor), Yjs cambia el id del
  // documento al aplicarlo («another client seems to be using it»).
  if (idCliente !== undefined) doc.clientID = idCliente;
  const vector = Y.encodeStateVector(doc);
  const c = doc.getMap("node").get("body");
  if (!(c instanceof Y.Text)) throw new Error("el nodo no tiene body");
  c.insert(c.length, `\n${marca}`);
  return aBase64(Y.encodeStateAsUpdate(doc, vector));
}
