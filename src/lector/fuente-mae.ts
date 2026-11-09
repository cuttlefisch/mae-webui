// SPDX-License-Identifier: GPL-3.0-or-later
// La fuente del almacén de lectura sobre una conexión con el demonio: =kb/query.list= y
// =kb/query.get= (MAE 0.14.139, #869). Lo que llega se comprueba antes de usarlo: el almacén no se
// fía de que un campo tenga el tipo que debería.
import type { ConexionDemonio } from "../demonio/conexion.ts";
import type { FuenteKb, NodoListado, NodoTraido, PaginaLista } from "./almacen.ts";

/** Cuántos nodos por página se piden (el demonio lo limita además a su máximo). */
export const POR_PAGINA = 200;

function objeto(v: unknown, que: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v))
    throw new Error(`${que}: no es un objeto`);
  return v as Record<string, unknown>;
}

export class FuenteMae implements FuenteKb {
  private readonly conexion: Pick<ConexionDemonio, "pedir">;
  private readonly kb: string;

  constructor(conexion: Pick<ConexionDemonio, "pedir">, kb: string) {
    this.conexion = conexion;
    this.kb = kb;
  }

  async listar(after: string | undefined): Promise<PaginaLista> {
    const r = objeto(
      await this.conexion.pedir("kb/query.list", {
        kb_id: this.kb,
        limit: POR_PAGINA,
        ...(after === undefined ? {} : { after }),
      }),
      "kb/query.list",
    );
    if (!Array.isArray(r["nodes"])) throw new Error("kb/query.list: sin nodes");
    const nodes: NodoListado[] = r["nodes"].map((n: unknown) => {
      const o = objeto(n, "kb/query.list: un nodo");
      if (typeof o["id"] !== "string") throw new Error("kb/query.list: un nodo sin id");
      const unavailable = o["unavailable"] === true;
      if (!unavailable && typeof o["version"] !== "string") {
        throw new Error(`kb/query.list: ${o["id"]} sin versión`);
      }
      return {
        id: o["id"],
        ...(typeof o["version"] === "string" ? { version: o["version"] } : {}),
        title: o["title"],
        ...(unavailable ? { unavailable } : {}),
      };
    });
    const siguiente = r["next_after"];
    if (siguiente !== null && typeof siguiente !== "string") {
      throw new Error("kb/query.list: next_after no es texto ni null");
    }
    return { nodes, next_after: siguiente };
  }

  async traer(id: string): Promise<NodoTraido> {
    const r = objeto(
      await this.conexion.pedir("kb/query.get", { kb_id: this.kb, node_id: id }),
      "kb/query.get",
    );
    if (typeof r["version"] !== "string" || typeof r["body"] !== "string") {
      throw new Error(`kb/query.get: ${id} sin versión o sin cuerpo`);
    }
    // Si no dice si está truncado, no se da por entero: no se publicaría algo cortado.
    if (typeof r["body_truncated"] !== "boolean") {
      throw new Error(`kb/query.get: ${id} sin body_truncated`);
    }
    return { version: r["version"], body: r["body"], body_truncated: r["body_truncated"] };
  }
}
